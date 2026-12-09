-- ============================================================================
-- Migration v56 — create_legacy_investment: correções do QA do "Empréstimo em andamento"
-- ============================================================================
-- ESCRITA, NÃO APLICADA (aguarda aprovação explícita do dono — gate de banco).
--
--  D1  Mensal com dia 29/30/31: vencimento = primeira_data + (i-1) meses via
--      aritmética de date do Postgres (clamp ao último dia do mês, dia âncora
--      preservado: 31/08 -> 30/09 -> 31/10 -> 30/11). Antes: DATE_TRUNC + dias.
--  D2  Contrato legado nascendo 100% pago -> status 'completed'
--      (recalculate_investment_status, que respeita o guard v55).
--  D3/D8 Validações: principal > 0; taxa >= 0; paid_count >= 0; parcelas 1..360 e
--      paid_count <= total (bullet: ciclos pagos 0..600); valor total > 0;
--      pagador pertence ao tenant e role='debtor'; frequência livre exige datas.
--      Mensagens PT-BR, ERRCODE 22023.
--  D7  paid_at = vencimento às 12:00 America/Sao_Paulo, nunca > now(); rejeita
--      parcela/ciclo marcado como pago com vencimento futuro (hoje em São Paulo).
--
-- Preservados exatamente como estão: assinatura, SECURITY DEFINER, search_path,
-- ACL (postgres/authenticated/service_role; sem anon/PUBLIC) e os guards v55
-- (assert_admin_or_service / assert_profiles_in_tenant) + validação de tenant.
-- Sem alteração de dados. Rollback: reaplicar o corpo anterior (md5 abaixo),
-- lido via pg_get_functiondef em 2026-12-09.
-- ============================================================================

-- 0. Anti-drift
DO $v56_drift$
DECLARE
  v_oid oid;
  v_md5 text;
  v_def text;
BEGIN
  SELECT p.oid INTO v_oid FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_legacy_investment';
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'v56 abortada: public.create_legacy_investment não existe.';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  v_md5 := md5(v_def);
  IF v_md5 <> '3873812885729513dcf94626c686b8bb' AND position('-- v56' IN v_def) = 0 THEN
    RAISE EXCEPTION 'v56 abortada: corpo de public.create_legacy_investment mudou desde a leitura (md5 %). Reavaliar a migration.', v_md5;
  END IF;
END
$v56_drift$;

CREATE OR REPLACE FUNCTION public.create_legacy_investment(p_tenant_id uuid, p_user_id uuid, p_payer_id uuid, p_asset_name text, p_amount_invested numeric, p_source_capital numeric DEFAULT 0, p_source_profit numeric DEFAULT 0, p_current_value numeric DEFAULT 0, p_interest_rate numeric DEFAULT 0, p_installment_value numeric DEFAULT 0, p_total_installments integer DEFAULT 1, p_frequency text DEFAULT 'monthly'::text, p_first_due_date date DEFAULT CURRENT_DATE, p_paid_count integer DEFAULT 0, p_calculation_mode text DEFAULT 'manual'::text, p_original_code text DEFAULT NULL::text, p_company_id uuid DEFAULT NULL::uuid, p_skip_saturday boolean DEFAULT false, p_skip_sunday boolean DEFAULT false, p_weekday integer DEFAULT NULL::integer, p_custom_dates date[] DEFAULT NULL::date[], p_bullet_principal_mode text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_investment_id BIGINT;
  v_amount_principal NUMERIC;
  v_amount_interest NUMERIC;
  v_installment_value_rounded NUMERIC;
  v_due_date DATE;
  v_target_company_id UUID;
  v_is_bullet BOOLEAN;
  v_interest_per_period NUMERIC;
  v_bd_count INTEGER;
  v_candidate DATE;
  v_rows INTEGER;
  i INTEGER;
  v_total_base NUMERIC; v_p NUMERIC; v_t NUMERIC;
  v_today_sp DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::DATE;  -- v56
  v_paid_at TIMESTAMPTZ;
  v_is_paid BOOLEAN;
BEGIN
  -- v55: guard de admin
  PERFORM public.assert_admin_or_service(); PERFORM public.assert_profiles_in_tenant(p_tenant_id, p_user_id, p_payer_id);
  -- Tenant validation
  IF auth.uid() IS NOT NULL
     AND public.get_tenant_id_safe() IS NOT NULL
     AND p_tenant_id <> public.get_tenant_id_safe() THEN
    RAISE EXCEPTION 'Tenant invalido para o usuario autenticado.';
  END IF;

  -- v56: validações server-side (D3/D8)
  IF p_amount_invested IS NULL OR p_amount_invested <= 0 THEN
    RAISE EXCEPTION 'O valor emprestado deve ser maior que zero.' USING ERRCODE = '22023';
  END IF;
  IF p_interest_rate IS NULL OR p_interest_rate < 0 THEN
    RAISE EXCEPTION 'A taxa de juros não pode ser negativa.' USING ERRCODE = '22023';
  END IF;
  IF p_paid_count IS NULL OR p_paid_count < 0 THEN
    RAISE EXCEPTION 'A quantidade de parcelas já pagas não pode ser negativa.' USING ERRCODE = '22023';
  END IF;
  IF p_first_due_date IS NULL THEN
    RAISE EXCEPTION 'Informe a data da 1ª parcela.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_payer_id AND tenant_id = p_tenant_id AND role = 'debtor'
  ) THEN
    RAISE EXCEPTION 'O devedor informado não existe nesta empresa ou não é um cliente devedor.' USING ERRCODE = '22023';
  END IF;
  IF p_calculation_mode <> 'interest_only' THEN
    IF p_total_installments IS NULL OR p_total_installments < 1 OR p_total_installments > 360 THEN
      RAISE EXCEPTION 'O número de parcelas deve estar entre 1 e 360 (recebido: %).', p_total_installments USING ERRCODE = '22023';
    END IF;
    IF p_paid_count > p_total_installments THEN
      RAISE EXCEPTION 'Parcelas já pagas (%) não pode ser maior que o total de parcelas (%).', p_paid_count, p_total_installments USING ERRCODE = '22023';
    END IF;
    IF p_current_value IS NULL OR p_current_value <= 0 THEN
      RAISE EXCEPTION 'O valor total a receber deve ser maior que zero.' USING ERRCODE = '22023';
    END IF;
  ELSIF p_paid_count > 600 THEN
    RAISE EXCEPTION 'Ciclos de juros já pagos deve estar entre 0 e 600 (recebido: %).', p_paid_count USING ERRCODE = '22023';
  END IF;

  v_target_company_id := public.resolve_company_id_for_tenant(
    p_tenant_id,
    p_company_id,
    p_user_id,
    p_payer_id
  );

  v_is_bullet := (p_calculation_mode = 'interest_only');
  v_installment_value_rounded := ROUND(p_installment_value::numeric, 2);

  -- v54: bullet não tem prazo — p_total_installments e p_bullet_principal_mode
  -- são ignorados; grava os ciclos de juros já pagos + 1 ciclo aberto.
  IF v_is_bullet THEN
    IF COALESCE(p_paid_count, 0) < 0 THEN
      RAISE EXCEPTION 'Ciclos de juros já pagos não pode ser negativo (recebido: %).', p_paid_count;
    END IF;
    v_interest_per_period := ROUND(p_amount_invested * (p_interest_rate / 100), 2);
    v_installment_value_rounded := v_interest_per_period;
    v_rows := COALESCE(p_paid_count, 0) + 1;
    IF p_frequency = 'freelancer' AND COALESCE(array_length(p_custom_dates, 1), 0) < v_rows THEN
      RAISE EXCEPTION 'Frequência freelancer exige % data(s) de vencimento (recebidas: %).',
        v_rows, COALESCE(array_length(p_custom_dates, 1), 0);
    END IF;
  ELSE
    v_rows := p_total_installments;
    IF p_frequency = 'freelancer' AND COALESCE(array_length(p_custom_dates, 1), 0) < v_rows THEN
      RAISE EXCEPTION 'Frequência livre exige % data(s) de vencimento (recebidas: %).',
        v_rows, COALESCE(array_length(p_custom_dates, 1), 0) USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.investments (
    tenant_id,
    company_id,
    user_id,
    payer_id,
    asset_name,
    amount_invested,
    current_value,
    interest_rate,
    installment_value,
    total_installments,
    frequency,
    due_day,
    weekday,
    start_date,
    calculation_mode,
    source_capital,
    source_profit,
    original_contract_code,
    bullet_principal_mode,
    remaining_balance
  )
  VALUES (
    p_tenant_id,
    v_target_company_id,
    p_user_id,
    p_payer_id,
    p_asset_name,
    p_amount_invested,
    CASE WHEN v_is_bullet THEN p_amount_invested ELSE p_current_value END,
    p_interest_rate,
    v_installment_value_rounded,
    CASE WHEN v_is_bullet THEN NULL ELSE p_total_installments END,
    p_frequency,
    CASE
      WHEN p_frequency = 'monthly' THEN EXTRACT(DAY FROM p_first_due_date)::INTEGER
      ELSE NULL
    END,
    p_weekday,
    p_first_due_date,
    p_calculation_mode,
    p_source_capital,
    p_source_profit,
    p_original_code,
    CASE WHEN v_is_bullet THEN NULL ELSE p_bullet_principal_mode END,
    CASE WHEN v_is_bullet THEN p_amount_invested ELSE NULL END
  )
  RETURNING id INTO v_investment_id;

  -- Calculate per-installment amounts for standard mode
  IF NOT v_is_bullet THEN
    v_amount_principal := ROUND(p_amount_invested / NULLIF(p_total_installments, 0), 2);
    -- v48: distribui PRINCIPAL e TOTAL; o juros e derivado (total - principal).
    v_total_base := ROUND(p_current_value / NULLIF(p_total_installments, 0), 2);
  END IF;

  -- Generate installments (bullet: ciclos)
  FOR i IN 1..v_rows LOOP
    -- Calculate due date based on frequency
    IF p_frequency = 'monthly' THEN
      -- v56 (D1): date + n meses já faz clamp ao último dia do mês e mantém o dia
      -- âncora a partir da 1ª data (31/08 → 30/09 → 31/10 → 30/11 ...).
      v_due_date := (p_first_due_date + make_interval(months => i - 1))::DATE;

    ELSIF p_frequency = 'weekly' THEN
      v_due_date := (p_first_due_date + ((i - 1) * 7 || ' days')::INTERVAL)::DATE;

    ELSIF p_frequency = 'freelancer'
       AND p_custom_dates IS NOT NULL
       AND array_length(p_custom_dates, 1) >= i THEN
      v_due_date := p_custom_dates[i];

    ELSE
      -- Daily frequency
      IF p_skip_saturday OR p_skip_sunday THEN
        v_candidate := p_first_due_date;
        -- Advance past initial weekend days
        WHILE (p_skip_sunday AND EXTRACT(DOW FROM v_candidate) = 0)
           OR (p_skip_saturday AND EXTRACT(DOW FROM v_candidate) = 6) LOOP
          v_candidate := v_candidate + INTERVAL '1 day';
        END LOOP;

        v_bd_count := i - 1;
        WHILE v_bd_count > 0 LOOP
          v_candidate := v_candidate + INTERVAL '1 day';
          IF NOT (
            (p_skip_sunday AND EXTRACT(DOW FROM v_candidate) = 0)
            OR (p_skip_saturday AND EXTRACT(DOW FROM v_candidate) = 6)
          ) THEN
            v_bd_count := v_bd_count - 1;
          END IF;
        END LOOP;

        v_due_date := v_candidate;
      ELSE
        v_due_date := (p_first_due_date + (i - 1) * INTERVAL '1 day')::DATE;
      END IF;
    END IF;

    -- v56 (D7): parcela marcada como paga nunca pode vencer depois de hoje (São Paulo)
    -- e o paid_at é o vencimento às 12:00 de São Paulo, limitado a now().
    v_is_paid := CASE WHEN v_is_bullet THEN i < v_rows ELSE i <= p_paid_count END;
    IF v_is_paid THEN
      IF v_due_date > v_today_sp THEN
        RAISE EXCEPTION 'A parcela % vence em %, que ainda não chegou: só dá para marcar como paga parcela já vencida.',
          i, to_char(v_due_date, 'DD/MM/YYYY') USING ERRCODE = '22023';
      END IF;
      v_paid_at := LEAST(((v_due_date::TIMESTAMP + INTERVAL '12 hours') AT TIME ZONE 'America/Sao_Paulo'), now());
    ELSE
      v_paid_at := NULL;
    END IF;

    IF v_is_bullet THEN
      -- Ciclo = principal + juros exigível (BR-CNT-004). Ciclo pago = só juros
      -- recebidos, principal rolado — mesmo formato de pay_bullet_interest_only.
      INSERT INTO public.loan_installments (
        investment_id, tenant_id, company_id, number, due_date,
        amount_principal, amount_interest, amount_total,
        amount_paid, status, paid_at
      ) VALUES (
        v_investment_id, p_tenant_id, v_target_company_id, i, v_due_date,
        p_amount_invested, v_interest_per_period,
        ROUND(p_amount_invested + v_interest_per_period, 2),
        CASE WHEN i < v_rows THEN v_interest_per_period ELSE 0 END,
        CASE WHEN i < v_rows THEN 'paid' ELSE 'pending' END,
        v_paid_at
      );
    ELSE
      -- Standard mode
      -- v48: residuo na ULTIMA parcela. Tambem corrige a linha que nao fechava:
      -- amount_total vinha de v_installment_value_rounded, nao de principal+juros.
      IF i < p_total_installments THEN
        v_p := v_amount_principal; v_t := v_total_base;
      ELSE
        v_p := ROUND(p_amount_invested - v_amount_principal * (p_total_installments - 1), 2);
        v_t := ROUND(p_current_value   - v_total_base       * (p_total_installments - 1), 2);
      END IF;
      v_amount_interest := ROUND(v_t - v_p, 2);

      INSERT INTO public.loan_installments (
        investment_id, tenant_id, company_id, number, due_date,
        amount_principal, amount_interest, amount_total,
        amount_paid, status, paid_at
      ) VALUES (
        v_investment_id, p_tenant_id, v_target_company_id, i, v_due_date,
        v_p, v_amount_interest, v_t,
        CASE WHEN i <= p_paid_count THEN v_t ELSE 0 END,
        CASE WHEN i <= p_paid_count THEN 'paid' ELSE 'pending' END,
        v_paid_at
      );
    END IF;
  END LOOP;

  -- v56 (D2): contrato legado já nascendo 100% quitado vira 'completed'
  IF NOT v_is_bullet AND p_paid_count >= p_total_installments THEN
    PERFORM public.recalculate_investment_status(v_investment_id);
  END IF;

  IF v_is_bullet THEN
    PERFORM public.log_audit_event(
      p_tenant_id, 'bullet_contract_created', 'rpc', auth.uid(), v_target_company_id, v_investment_id, NULL, NULL,
      gen_random_uuid(), NULL, NULL,
      jsonb_build_object('source', 'create_legacy_investment', 'amount_invested', p_amount_invested,
                         'interest_rate', p_interest_rate, 'paid_cycles', v_rows - 1),
      jsonb_build_object('amount_invested', p_amount_invested), NULL, NULL
    );
  END IF;

  RETURN v_investment_id;
END;
$function$;

-- ACL: idêntica à vigente (CREATE OR REPLACE já preserva; reafirmado de forma idempotente).
REVOKE ALL ON FUNCTION public.create_legacy_investment(uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, integer, text, date, integer, text, text, uuid, boolean, boolean, integer, date[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_legacy_investment(uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, integer, text, date, integer, text, text, uuid, boolean, boolean, integer, date[], text) TO authenticated, service_role;

-- Verificação
DO $v56_verify$
DECLARE
  v_def text;
  v_acl text;
  v_secdef boolean;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.proacl::text, p.prosecdef INTO v_def, v_acl, v_secdef
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_legacy_investment';
  IF position('-- v56' IN v_def) = 0 THEN RAISE EXCEPTION 'v56 verificação: corpo não contém marcador v56'; END IF;
  IF position('assert_admin_or_service' IN v_def) = 0 OR position('assert_profiles_in_tenant' IN v_def) = 0 THEN
    RAISE EXCEPTION 'v56 verificação: guards v55 ausentes';
  END IF;
  IF NOT v_secdef THEN RAISE EXCEPTION 'v56 verificação: função deixou de ser SECURITY DEFINER'; END IF;
  IF position('search_path' IN v_def) = 0 THEN RAISE EXCEPTION 'v56 verificação: search_path ausente'; END IF;
  IF v_acl LIKE '%anon=%' OR v_acl LIKE '{=%' OR v_acl LIKE '%,=%' THEN RAISE EXCEPTION 'v56 verificação: anon/PUBLIC com EXECUTE'; END IF;
  IF position('DATE_TRUNC(''month'', p_first_due_date' IN v_def) > 0 THEN RAISE EXCEPTION 'v56 verificação: cálculo antigo de datas ainda presente'; END IF;
  RAISE NOTICE 'v56 OK';
END
$v56_verify$;
