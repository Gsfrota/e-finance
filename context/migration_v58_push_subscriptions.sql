-- ============================================================================
-- Migration v58 — avisos por notificação push (cobrador no celular)
-- ============================================================================
-- STATUS: ESCRITA, NÃO APLICADA. Aguarda aprovação do dono (gate de banco).
-- ADITIVA: só cria tabelas/funções novas; não altera nada existente.
--
-- Destinatários: ADMINS (decisão só-admin da v55). Cada aparelho do admin gera
-- uma push_subscriptions; as preferências (horários, liga/desliga) são do admin,
-- não do aparelho, e ficam em push_preferences.
--
-- Preferências em tabela PRÓPRIA (não em bot_tenant_config): aquela é por tenant
-- e do bot de WhatsApp; aqui cada admin escolhe o seu horário.
-- Pré-requisito: helpers da v55 (assert_admin_or_service) e da v28
-- (get_tenant_id_safe / get_profile_id_safe).
-- ============================================================================

-- A. Tabelas -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  endpoint        text NOT NULL UNIQUE,
  p256dh          text NOT NULL,
  auth            text NOT NULL,
  user_agent      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  failed_count    integer NOT NULL DEFAULT 0,
  enabled         boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS push_subscriptions_profile_idx ON public.push_subscriptions (profile_id) WHERE enabled;

CREATE TABLE IF NOT EXISTS public.push_preferences (
  profile_id          uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enabled             boolean NOT NULL DEFAULT true,
  morning_time        time NOT NULL DEFAULT '08:00',  -- resumo do dia (horário de São Paulo)
  eve_time            time NOT NULL DEFAULT '18:00',  -- véspera dos clientes MENSAIS
  last_morning_sent_on date,                           -- trava "já enviado hoje"
  last_eve_sent_on     date,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- B. RLS: o dono só vê/insere/apaga as próprias; ninguém altera direto (só RPC)
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_preferences   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_select_own ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_insert_own ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_select_own ON public.push_subscriptions FOR SELECT TO authenticated
  USING (profile_id = public.get_profile_id_safe() AND tenant_id = public.get_tenant_id_safe()
         AND public.get_profile_role_safe() = 'admin');
CREATE POLICY push_subscriptions_insert_own ON public.push_subscriptions FOR INSERT TO authenticated
  WITH CHECK (profile_id = public.get_profile_id_safe() AND tenant_id = public.get_tenant_id_safe()
         AND public.get_profile_role_safe() = 'admin');
CREATE POLICY push_subscriptions_delete_own ON public.push_subscriptions FOR DELETE TO authenticated
  USING (profile_id = public.get_profile_id_safe() AND tenant_id = public.get_tenant_id_safe()
         AND public.get_profile_role_safe() = 'admin');

DROP POLICY IF EXISTS push_preferences_select_own ON public.push_preferences;
CREATE POLICY push_preferences_select_own ON public.push_preferences FOR SELECT TO authenticated
  USING (profile_id = public.get_profile_id_safe() AND tenant_id = public.get_tenant_id_safe()
         AND public.get_profile_role_safe() = 'admin');

-- Grants: anon sem nada; authenticated só o necessário (TRUNCATE ignora RLS)
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.push_preferences   FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.push_subscriptions TO authenticated;   -- INSERT/UPDATE só pela RPC
GRANT SELECT          ON public.push_preferences   TO authenticated;   -- escrita só pela RPC
GRANT ALL ON public.push_subscriptions TO service_role;
GRANT ALL ON public.push_preferences   TO service_role;

-- C. RPCs (SECURITY DEFINER, guard v55, REVOKE anon) --------------------------
CREATE OR REPLACE FUNCTION public.upsert_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text DEFAULT NULL
) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_profile uuid := public.get_profile_id_safe();
  v_tenant  uuid := public.get_tenant_id_safe();
  v_id uuid;
BEGIN
  PERFORM public.assert_admin_or_service();
  IF v_profile IS NULL OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'Sessão de usuário necessária.' USING ERRCODE = '42501';
  END IF;
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR coalesce(p_p256dh,'') = '' OR coalesce(p_auth,'') = '' THEN
    RAISE EXCEPTION 'Assinatura de push inválida.' USING ERRCODE = '22023';
  END IF;

  -- O endpoint é único por aparelho/navegador. Se outro usuário usou o mesmo
  -- aparelho, a inscrição passa para quem está logado agora.
  INSERT INTO public.push_subscriptions (profile_id, tenant_id, endpoint, p256dh, auth, user_agent)
  VALUES (v_profile, v_tenant, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  ON CONFLICT (endpoint) DO UPDATE
    SET profile_id = EXCLUDED.profile_id, tenant_id = EXCLUDED.tenant_id,
        p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent,
        enabled = true, failed_count = 0
  RETURNING id INTO v_id;

  INSERT INTO public.push_preferences (profile_id, tenant_id)
  VALUES (v_profile, v_tenant) ON CONFLICT (profile_id) DO NOTHING;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_push_subscription(p_endpoint text)
 RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_service();
  DELETE FROM public.push_subscriptions
   WHERE endpoint = p_endpoint AND profile_id = public.get_profile_id_safe();
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_push_preferences()
 RETURNS TABLE (enabled boolean, morning_time text, eve_time text)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'auth'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_service();
  RETURN QUERY
    SELECT p.enabled, to_char(p.morning_time, 'HH24:MI'), to_char(p.eve_time, 'HH24:MI')
      FROM public.push_preferences p WHERE p.profile_id = public.get_profile_id_safe();
  IF NOT FOUND THEN
    RETURN QUERY SELECT true, '08:00'::text, '18:00'::text;  -- padrões
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_push_preferences(
  p_enabled boolean, p_morning_time text DEFAULT '08:00', p_eve_time text DEFAULT '18:00'
) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_profile uuid := public.get_profile_id_safe();
  v_tenant  uuid := public.get_tenant_id_safe();
BEGIN
  PERFORM public.assert_admin_or_service();
  IF v_profile IS NULL OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'Sessão de usuário necessária.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.push_preferences (profile_id, tenant_id, enabled, morning_time, eve_time)
  VALUES (v_profile, v_tenant, p_enabled, p_morning_time::time, p_eve_time::time)
  ON CONFLICT (profile_id) DO UPDATE
    SET enabled = EXCLUDED.enabled, morning_time = EXCLUDED.morning_time,
        eve_time = EXCLUDED.eve_time, updated_at = now();
END;
$function$;

REVOKE ALL ON FUNCTION public.upsert_push_subscription(text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_push_subscription(text)                   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_push_preferences()                           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_push_preferences(boolean, text, text)        FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_push_subscription(text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_push_subscription(text)                   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_push_preferences()                           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_push_preferences(boolean, text, text)        TO authenticated, service_role;

-- ============================================================================
-- D. AGENDAMENTO — SEÇÃO SEPARADA, TODA COMENTADA. NÃO APLICAR sem aprovação.
-- ============================================================================
-- A Edge Function push-cobrador deve estar PUBLICADA com --no-verify-jwt (ela
-- valida sozinha: segredo do cron OU JWT de admin). Passos manuais do dono:
--   1) gerar chaves VAPID (npx web-push generate-vapid-keys) e configurar os
--      secrets da função: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT,
--      CRON_SECRET (supabase secrets set ...);
--   2) guardar a MESMA URL/segredo no Vault (abaixo);
--   3) descomentar e aplicar este bloco.
--
-- create extension if not exists pg_cron;
-- create extension if not exists pg_net;
--
-- select vault.create_secret('https://<PROJECT_REF>.supabase.co/functions/v1/push-cobrador', 'push_cobrador_url');
-- select vault.create_secret('<MESMO VALOR DE CRON_SECRET>', 'push_cobrador_cron_secret');
--
-- -- A cada 15 minutos (a função decide quem está na hora e trava duplicidade).
-- select cron.schedule(
--   'push-cobrador-15min',
--   '*/15 * * * *',
--   $cron$
--   select net.http_post(
--     url     := (select decrypted_secret from vault.decrypted_secrets where name = 'push_cobrador_url'),
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_cobrador_cron_secret')
--     ),
--     body    := '{"mode":"cron"}'::jsonb,
--     timeout_milliseconds := 20000
--   );
--   $cron$
-- );
--
-- -- Desligar: select cron.unschedule('push-cobrador-15min');
