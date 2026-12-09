-- ============================================================================
-- Migration v55 — sistema SÓ PARA ADMINS (hardening de segurança)
-- ============================================================================
-- Decisão do dono (2026-12-08): só admins têm login. Perfis investor/debtor
-- continuam como CADASTROS (clientes/credores dos contratos), sem acesso.
-- Todos os logins não-admin já foram removidos de auth.users.
--
-- O que muda:
--  A. Helpers: assert_admin_or_service / assert_tenant_is_mine /
--     assert_profiles_in_tenant. Passam: role efetivo service_role/postgres (bot,
--     cron; claims do JWT não contam) e admin do tenant (get_admin_metrics etc.
--     também liberam o dono da plataforma). Bloqueiam authenticated
--     não-admin e anon.
--  B. Guard de admin injetado como 1a instrução das RPCs de dinheiro/contrato.
--     (a injeção parte do corpo VIGENTE no banco: não reverte mudança alheia)
--  C. get_admin_metrics / get_available_profit_balance / log_audit_event:
--     tenant do parâmetro tem de ser o do chamador (service_role livre).
--  D. create_investment_validated / create_legacy_investment: user_id e
--     payer_id têm de ser perfis do p_tenant_id (chamador não-service).
--  E. Convites só para role admin (generate_invite_code, complete_oauth_onboarding,
--     handle_new_user; a CHECK invites_role_check fica como está).
--     recover_account_setup não confia mais em user_metadata.
--  F. REVOKE EXECUTE: anon/PUBLIC nas SECURITY DEFINER sem uso anônimo; anon/
--     authenticated/PUBLIC nas funções internas ou de outro produto.
--  G. protect_billing_fields passa a proteger trial_ends_at
--     (owner_email já é coberto por protect_owner_email).
--  H. payment_transactions e tenant_events: escrita só para admin do tenant.
--  I. Storage profile-photos: DELETE só do dono do objeto; limite 15 MB e MIME
--     de imagem (png/jpeg/webp/heic/heif/gif).
--
-- Rollback manual: restaurar os corpos anteriores (git: context/*.sql) e refazer
-- os GRANTs. Não há alteração de dados.
-- ============================================================================

-- 0. Anti-drift: as 4 funções reescritas por inteiro precisam estar no corpo
--    que foi lido ao escrever esta migration (ou já na v55).
DO $v55_drift$
DECLARE
  r record;
  v_expected text;
BEGIN
  FOR r IN
    SELECT p.proname, md5(pg_get_functiondef(p.oid)) AS m, pg_get_functiondef(p.oid) AS d
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('complete_oauth_onboarding','handle_new_user','recover_account_setup','protect_billing_fields')
  LOOP
    v_expected := CASE r.proname
      WHEN 'complete_oauth_onboarding' THEN 'b59f22723bb93d2eaaef8aedf3cf2569'
      WHEN 'handle_new_user'           THEN 'e2585087c7607deab0edb93f6bb39d93'
      WHEN 'recover_account_setup'     THEN '7f99a7985e26777e05b440a5baab7619'
      WHEN 'protect_billing_fields'    THEN 'fe5a0d113146acbf45ed95e56f74146e'
    END;
    IF r.m <> v_expected AND position('v55' IN r.d) = 0 THEN
      RAISE EXCEPTION 'v55 abortada: corpo de public.% mudou desde a leitura (md5 %). Reavaliar a migration.', r.proname, r.m;
    END IF;
  END LOOP;
END
$v55_drift$;

-- A. Helpers ------------------------------------------------------------------

-- Backend confiável = qualquer sessão cujo role efetivo NÃO seja authenticated/anon
-- (service_role, postgres, cron). Claims do JWT não são consultados.
CREATE OR REPLACE FUNCTION public.is_trusted_backend_caller()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  IF coalesce(current_setting('role', true), 'none') NOT IN ('authenticated', 'anon') THEN
    RETURN true;
  END IF;
  -- Não confiar em request.jwt.claims: só o papel efetivo da sessão (SET ROLE do
  -- PostgREST) conta. authenticated/anon nunca são backend confiável.
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assert_admin_or_service()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  IF public.is_trusted_backend_caller() THEN
    RETURN;
  END IF;
  IF public.get_profile_role_safe() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Acesso restrito a administradores.' USING ERRCODE = '42501';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assert_tenant_is_mine(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  IF public.is_trusted_backend_caller() THEN
    RETURN;
  END IF;
  -- Dono da plataforma enxerga métricas de outros tenants (PlatformOwnerPanel).
  IF public.is_platform_owner() THEN
    RETURN;
  END IF;
  IF p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM public.get_tenant_id_safe() THEN
    RAISE EXCEPTION 'Tenant não pertence ao usuário autenticado.' USING ERRCODE = '42501';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assert_profiles_in_tenant(p_tenant_id uuid, p_user_id uuid, p_payer_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF public.is_trusted_backend_caller() THEN
    RETURN;
  END IF;
  FOREACH v_id IN ARRAY ARRAY[p_user_id, p_payer_id] LOOP
    IF v_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.profiles WHERE id = v_id AND tenant_id = p_tenant_id
    ) THEN
      RAISE EXCEPTION 'Cliente/credor % não pertence ao seu tenant.', v_id USING ERRCODE = '42501';
    END IF;
  END LOOP;
END;
$function$;

-- Funções novas nascem com GRANT para anon/authenticated (default privileges do
-- Supabase). Só o owner (SECURITY DEFINER chamando) e service_role precisam delas.
REVOKE ALL ON FUNCTION public.is_trusted_backend_caller()                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_admin_or_service()                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_tenant_is_mine(uuid)                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_profiles_in_tenant(uuid, uuid, uuid)     FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_trusted_backend_caller()                  TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_admin_or_service()                    TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_tenant_is_mine(uuid)                  TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_profiles_in_tenant(uuid, uuid, uuid)  TO service_role;

-- B/C/D/E(generate_invite_code). Injeção do guard na 1a instrução -------------
-- Parte do corpo vigente (pg_get_functiondef) e insere o guard logo após o
-- BEGIN de nível superior. Idempotente (marcador "-- v55:"). Falha ruidosamente
-- se a função não existir ou não tiver o padrão esperado.
DO $v55_inject$
DECLARE
  g record;
  f record;
  v_def text;
  v_new text;
  v_hits integer;
BEGIN
  FOR g IN SELECT * FROM (VALUES
    ('pay_installment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('pay_avulso', $g$PERFORM public.assert_admin_or_service();$g$),
    ('pay_interest_only', $g$PERFORM public.assert_admin_or_service();$g$),
    ('pay_bullet_interest_only', $g$PERFORM public.assert_admin_or_service();$g$),
    ('process_bullet_payment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('apply_installment_payment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('admin_update_installment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('mark_installment_late', $g$PERFORM public.assert_admin_or_service();$g$),
    ('mark_installment_missed', $g$PERFORM public.assert_admin_or_service();$g$),
    ('revert_installment_missed', $g$PERFORM public.assert_admin_or_service();$g$),
    ('revert_installment_payment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('refinance_installment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('apply_remainder_action', $g$PERFORM public.assert_admin_or_service();$g$),
    ('apply_surplus_action', $g$PERFORM public.assert_admin_or_service();$g$),
    ('defer_remaining_to_last', $g$PERFORM public.assert_admin_or_service();$g$),
    ('collect_overdue_interest', $g$PERFORM public.assert_admin_or_service();$g$),
    ('generate_next_bullet_installment', $g$PERFORM public.assert_admin_or_service();$g$),
    ('recalculate_investment_status', $g$PERFORM public.assert_admin_or_service();$g$),
    ('get_admin_dashboard_stats', $g$PERFORM public.assert_admin_or_service();$g$),
    ('get_admin_metrics', $g$PERFORM public.assert_admin_or_service(); PERFORM public.assert_tenant_is_mine(p_tenant_id);$g$),
    ('get_available_profit_balance', $g$PERFORM public.assert_admin_or_service(); PERFORM public.assert_tenant_is_mine(p_tenant_id);$g$),
    ('log_audit_event', $g$PERFORM public.assert_admin_or_service(); PERFORM public.assert_tenant_is_mine(p_tenant_id);$g$),
    ('create_investment_validated', $g$PERFORM public.assert_admin_or_service(); PERFORM public.assert_profiles_in_tenant(p_tenant_id, p_user_id, p_payer_id);$g$),
    ('create_legacy_investment', $g$PERFORM public.assert_admin_or_service(); PERFORM public.assert_profiles_in_tenant(p_tenant_id, p_user_id, p_payer_id);$g$),
    ('generate_invite_code', $g$PERFORM public.assert_admin_or_service(); IF p_role IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'Convites só podem ser gerados para administradores. Clientes e credores são apenas cadastros, sem login.' USING ERRCODE = '22023'; END IF;$g$)
  ) AS t(fname, guard)
  LOOP
    v_hits := 0;
    FOR f IN
      SELECT p.oid FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = g.fname AND p.prokind = 'f'
    LOOP
      v_hits := v_hits + 1;
      v_def := pg_get_functiondef(f.oid);
      CONTINUE WHEN position('-- v55:' IN v_def) > 0;
      v_new := regexp_replace(v_def, '(\n\s*begin\s*\n)', E'\\1  -- v55: guard de admin\n  ' || g.guard || E'\n', 'i');
      IF v_new = v_def THEN
        RAISE EXCEPTION 'v55: BEGIN de nível superior não encontrado em public.%', g.fname;
      END IF;
      EXECUTE v_new;
    END LOOP;
    IF v_hits = 0 THEN
      RAISE EXCEPTION 'v55: função public.% não existe', g.fname;
    END IF;
  END LOOP;
END
$v55_inject$;

-- E. Só admin: onboarding, signup e recuperação ---------------------------------
CREATE OR REPLACE FUNCTION public.complete_oauth_onboarding(p_full_name text, p_mode text, p_company_name text DEFAULT NULL::text, p_invite_code text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  new_tenant_id UUID;
  invite_record RECORD;
  generated_slug TEXT;
  target_company_id UUID;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE auth_user_id = auth.uid()
       OR id = auth.uid()
  ) THEN
    RETURN;
  END IF;

  IF p_mode = 'invite' THEN
    SELECT *
      INTO invite_record
    FROM public.invites
    WHERE code = p_invite_code
      AND status = 'pending'
      AND expires_at > NOW();

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Código inválido ou expirado';
    END IF;

    -- v55: sistema exclusivo para administradores. Convite de investor/debtor
    -- (legado) não cria perfil com login.
    IF invite_record.role IS DISTINCT FROM 'admin' THEN
      RAISE EXCEPTION 'Convite inválido: o acesso ao sistema é exclusivo para administradores. Clientes e credores são apenas cadastros, sem login.'
        USING ERRCODE = '42501';
    END IF;

    target_company_id := COALESCE(
      invite_record.company_id,
      public.ensure_primary_company(invite_record.tenant_id)
    );

    INSERT INTO public.profiles (
      id,
      email,
      full_name,
      role,
      tenant_id,
      company_id,
      auth_user_id
    )
    VALUES (
      auth.uid(),
      auth.email(),
      p_full_name,
      invite_record.role,
      invite_record.tenant_id,
      target_company_id,
      auth.uid()
    );

    UPDATE public.invites
       SET status = 'accepted',
           accepted_by = auth.uid(),
           updated_at = NOW()
     WHERE id = invite_record.id;

    UPDATE auth.users
       SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('tenant_id', invite_record.tenant_id)
     WHERE id = auth.uid();
  ELSIF p_mode = 'company' THEN
    IF p_company_name IS NULL OR trim(p_company_name) = '' THEN
      RAISE EXCEPTION 'Nome da organização é obrigatório';
    END IF;

    generated_slug := lower(regexp_replace(p_company_name, E'[^\w]+', '-', 'g'))
      || '-'
      || floor(random() * 10000)::text;

    INSERT INTO public.tenants (
      name,
      slug,
      owner_name,
      owner_email,
      trial_ends_at
    )
    VALUES (
      p_company_name,
      generated_slug,
      p_full_name,
      auth.email(),
      NOW() + INTERVAL '15 days'
    )
    RETURNING id INTO new_tenant_id;

    target_company_id := public.ensure_primary_company(new_tenant_id);

    INSERT INTO public.profiles (
      id,
      email,
      full_name,
      role,
      tenant_id,
      company_id,
      auth_user_id
    )
    VALUES (
      auth.uid(),
      auth.email(),
      p_full_name,
      'admin',
      new_tenant_id,
      target_company_id,
      auth.uid()
    );

    UPDATE auth.users
       SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('tenant_id', new_tenant_id)
     WHERE id = auth.uid();
  ELSE
    RAISE EXCEPTION 'Modo inválido. Use "company" ou "invite"';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    new_tenant_id UUID;
    invite_record RECORD;
    generated_slug TEXT;
BEGIN
    IF (new.raw_user_meta_data->>'invite_code') IS NOT NULL THEN
        SELECT * INTO invite_record FROM public.invites
            WHERE code = (new.raw_user_meta_data->>'invite_code')
            AND status = 'pending' AND expires_at > now();
        IF NOT FOUND THEN RAISE EXCEPTION 'Código de convite inválido, expirado ou já utilizado.'; END IF;
        -- v55: sistema exclusivo para administradores (investor/debtor não têm login).
        IF invite_record.role IS DISTINCT FROM 'admin' THEN
            RAISE EXCEPTION 'Convite inválido: o acesso ao sistema é exclusivo para administradores.' USING ERRCODE = '42501';
        END IF;
        INSERT INTO public.profiles (id, email, full_name, role, tenant_id, auth_user_id)
        VALUES (new.id, new.email, COALESCE(new.raw_user_meta_data->>'full_name', invite_record.full_name), invite_record.role, invite_record.tenant_id, new.id);
        UPDATE public.invites SET status = 'accepted', accepted_by = new.id, updated_at = now() WHERE id = invite_record.id;
        UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('tenant_id', invite_record.tenant_id) WHERE id = new.id;
    ELSIF (new.raw_user_meta_data->>'company_name') IS NOT NULL THEN
        generated_slug := lower(regexp_replace(new.raw_user_meta_data->>'company_name', E'[^\\w]+', '-', 'g')) || '-' || floor(random()*10000)::text;
        INSERT INTO public.tenants (name, slug, owner_name, owner_email, trial_ends_at)
        VALUES (new.raw_user_meta_data->>'company_name', generated_slug, new.raw_user_meta_data->>'full_name', new.email, NOW() + INTERVAL '15 days')
        RETURNING id INTO new_tenant_id;
        INSERT INTO public.profiles (id, email, full_name, role, tenant_id, auth_user_id)
        VALUES (new.id, new.email, new.raw_user_meta_data->>'full_name', 'admin', new_tenant_id, new.id);
        UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('tenant_id', new_tenant_id) WHERE id = new.id;
    ELSIF new.raw_app_meta_data->>'provider' IS NOT NULL
        AND new.raw_app_meta_data->>'provider' != 'email' THEN
        RETURN new;
    ELSE
        RAISE EXCEPTION 'Cadastro não permitido. Use um código de convite ou registre uma nova empresa.';
    END IF;
    RETURN new;
END;
$function$;

CREATE OR REPLACE FUNCTION public.recover_account_setup()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'extensions'
AS $function$
declare
  v_user_id uuid;
  v_email text;
  v_meta jsonb;
  v_company_name text;
  v_tenant_id uuid;
  v_clean_slug text;
  v_role text;
begin
  v_user_id := auth.uid();

  if exists (
    select 1
    from public.profiles
    where id = v_user_id or auth_user_id = v_user_id
  ) then
    return;
  end if;

  select email, raw_user_meta_data into v_email, v_meta
  from auth.users
  where id = v_user_id;

  v_company_name := coalesce(v_meta->>'company_name', 'Minha Organização Recuperada');

  -- v55: user_metadata é editável pelo próprio usuário — nunca confiar em
  -- tenant_id/role vindos de lá. Com tenant_id no metadata não faz nada; sem ele,
  -- só cria uma organização NOVA com o usuário como admin.
  if (v_meta->>'tenant_id') is not null then
    return;
  end if;

  v_clean_slug := 'recuperado-' || floor(random() * 100000)::text;

  insert into public.tenants (name, slug)
  values (v_company_name, v_clean_slug)
  returning id into v_tenant_id;

  v_role := 'admin';

  insert into public.profiles (id, auth_user_id, tenant_id, email, full_name, role)
  values (
    v_user_id,
    v_user_id,
    v_tenant_id,
    v_email,
    coalesce(v_meta->>'full_name', 'Usuário Recuperado'),
    v_role
  );
end;
$function$;

-- G. Billing: trial_ends_at passa a ser protegido ------------------------------
CREATE OR REPLACE FUNCTION public.protect_billing_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  IF
    COALESCE(current_setting('app.allow_billing_update', true), 'off') <> 'on'
    AND current_setting('role') <> 'service_role'
  THEN
    IF (
      NEW.plan IS DISTINCT FROM OLD.plan OR
      NEW.plan_status IS DISTINCT FROM OLD.plan_status OR
      NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id OR
      NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id OR
      NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at   -- v55
    ) THEN
      RAISE EXCEPTION 'Alteração de campos de billing não permitida';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- (invites_role_check NÃO é alterada: segue investor/debtor. Convites não-admin são
--  barrados pelas funções acima; o convite debtor pendente fica irresgatável.)

-- F. REVOKE ---------------------------------------------------------------------
-- (a) anon/PUBLIC: nada disso é usado antes do login. authenticated e service_role
--     mantêm EXECUTE (policies RLS e RPCs do app chamam como authenticated).
--     Funções de trigger não checam EXECUTE ao disparar.
DO $v55_revoke$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
       AND p.proname IN ('check_is_admin', 'company_belongs_to_my_tenant', 'company_belongs_to_tenant', 'complete_oauth_onboarding', 'get_auth_tenant', 'get_auth_tenant_id', 'get_company_id_safe', 'get_my_tenant_id', 'get_profile_id_safe', 'get_profile_role_safe', 'get_tenant_id_safe', 'get_user_role_safe', 'handle_new_user', 'is_admin', 'is_platform_owner', 'platform_get_stats', 'platform_list_tenants', 'platform_update_tenant_plan', 'platform_view_tenant_contract_detail', 'platform_view_tenant_contracts', 'platform_view_tenant_data', 'protect_billing_fields', 'protect_owner_email', 'recover_account_setup', 'set_investment_created_by', 'sync_tenant_to_jwt')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f.sig);
  END LOOP;

  -- (b) internas / sem uso no app e no bot / de outro produto: só postgres e
  --     service_role (o cron roda como postgres; o CI chama update_overdue com
  --     service_role; ensure_primary_company e resolve_company_id_for_tenant são
  --     chamadas só por funções SECURITY DEFINER, que rodam como owner).
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
       AND p.proname IN ('apply_fine', 'ensure_primary_company', 'resolve_company_id_for_tenant', 'import_products_batch', 'recalculate_order_total', 'generate_installments_automatically', 'update_overdue_installments')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END
$v55_revoke$;

-- H. payment_transactions / tenant_events: escrita só admin do tenant -----------
-- Leitura segue como estava (membros do tenant). RLS já está ativa nas duas.
DROP POLICY IF EXISTS payment_transactions_tenant_access ON public.payment_transactions;
DROP POLICY IF EXISTS payment_transactions_tenant_select ON public.payment_transactions;
CREATE POLICY payment_transactions_tenant_select ON public.payment_transactions
  FOR SELECT
  USING (tenant_id IN (SELECT profiles.tenant_id FROM public.profiles WHERE profiles.id = auth.uid()));
DROP POLICY IF EXISTS payment_transactions_admin_insert ON public.payment_transactions;
CREATE POLICY payment_transactions_admin_insert ON public.payment_transactions
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');
DROP POLICY IF EXISTS payment_transactions_admin_update ON public.payment_transactions;
CREATE POLICY payment_transactions_admin_update ON public.payment_transactions
  FOR UPDATE TO authenticated
  USING (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin')
  WITH CHECK (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');
DROP POLICY IF EXISTS payment_transactions_admin_delete ON public.payment_transactions;
CREATE POLICY payment_transactions_admin_delete ON public.payment_transactions
  FOR DELETE TO authenticated
  USING (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');

DROP POLICY IF EXISTS tenant_events_tenant_isolation ON public.tenant_events;
DROP POLICY IF EXISTS tenant_events_tenant_select ON public.tenant_events;
CREATE POLICY tenant_events_tenant_select ON public.tenant_events
  FOR SELECT
  USING (tenant_id = public.get_tenant_id_safe());
DROP POLICY IF EXISTS tenant_events_admin_insert ON public.tenant_events;
CREATE POLICY tenant_events_admin_insert ON public.tenant_events
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');
DROP POLICY IF EXISTS tenant_events_admin_update ON public.tenant_events;
CREATE POLICY tenant_events_admin_update ON public.tenant_events
  FOR UPDATE TO authenticated
  USING (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin')
  WITH CHECK (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');
DROP POLICY IF EXISTS tenant_events_admin_delete ON public.tenant_events;
CREATE POLICY tenant_events_admin_delete ON public.tenant_events
  FOR DELETE TO authenticated
  USING (tenant_id = public.get_tenant_id_safe() AND public.get_profile_role_safe() = 'admin');

-- I. Storage profile-photos -----------------------------------------------------
-- Hoje: qualquer authenticated apaga qualquer foto do bucket. O app só faz
-- upload (paths aleatórios, sem upsert real) — não há UPDATE policy e nenhuma é criada.
DROP POLICY IF EXISTS "Authenticated delete profile photos" ON storage.objects;
CREATE POLICY "Authenticated delete profile photos" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'profile-photos' AND owner_id = (SELECT auth.uid())::text);

-- Maior objeto atual: ~2,9 MB (jpeg/png). 15 MB = 15728640 bytes.
UPDATE storage.buckets
   SET file_size_limit = 15728640,
       allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/gif']
 WHERE id = 'profile-photos';

-- Verificação final (aborta a migration se algo ficou para trás) ----------------
DO $v55_verify$
DECLARE
  v_name text;
  v_def text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['pay_installment', 'pay_avulso', 'pay_interest_only', 'pay_bullet_interest_only', 'process_bullet_payment', 'apply_installment_payment', 'admin_update_installment', 'mark_installment_late', 'mark_installment_missed', 'revert_installment_missed', 'revert_installment_payment', 'refinance_installment', 'apply_remainder_action', 'apply_surplus_action', 'defer_remaining_to_last', 'collect_overdue_interest', 'generate_next_bullet_installment', 'recalculate_investment_status', 'get_admin_dashboard_stats', 'get_admin_metrics', 'get_available_profit_balance', 'log_audit_event', 'create_investment_validated', 'create_legacy_investment', 'generate_invite_code'] LOOP
    FOR v_def IN SELECT pg_get_functiondef(p.oid) FROM pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name
    LOOP
      IF position('-- v55:' IN v_def) = 0 OR position('assert_admin_or_service' IN v_def) = 0 THEN
        RAISE EXCEPTION 'v55: guard ausente em public.%', v_name;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH v_name IN ARRAY ARRAY['check_is_admin', 'company_belongs_to_my_tenant', 'company_belongs_to_tenant', 'complete_oauth_onboarding', 'get_auth_tenant', 'get_auth_tenant_id', 'get_company_id_safe', 'get_my_tenant_id', 'get_profile_id_safe', 'get_profile_role_safe', 'get_tenant_id_safe', 'get_user_role_safe', 'handle_new_user', 'is_admin', 'is_platform_owner', 'platform_get_stats', 'platform_list_tenants', 'platform_update_tenant_plan', 'platform_view_tenant_contract_detail', 'platform_view_tenant_contracts', 'platform_view_tenant_data', 'protect_billing_fields', 'protect_owner_email', 'recover_account_setup', 'set_investment_created_by', 'sync_tenant_to_jwt', 'apply_fine', 'ensure_primary_company', 'resolve_company_id_for_tenant', 'import_products_batch', 'recalculate_order_total', 'generate_installments_automatically', 'update_overdue_installments'] LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name
                 AND has_function_privilege('anon', p.oid, 'execute')) THEN
      RAISE EXCEPTION 'v55: public.% continua executável por anon', v_name;
    END IF;
  END LOOP;

  FOREACH v_name IN ARRAY ARRAY['apply_fine', 'ensure_primary_company', 'resolve_company_id_for_tenant', 'import_products_batch', 'recalculate_order_total', 'generate_installments_automatically', 'update_overdue_installments'] LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name
                 AND has_function_privilege('authenticated', p.oid, 'execute')) THEN
      RAISE EXCEPTION 'v55: public.% continua executável por authenticated', v_name;
    END IF;
  END LOOP;
END
$v55_verify$;
