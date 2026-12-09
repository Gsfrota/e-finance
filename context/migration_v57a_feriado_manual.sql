-- ============================================================================
-- migration_v57a_feriado_manual.sql
-- Feriado MANUAL por empresa: confirmar um dia sem cobranca, deslocando a agenda
-- sem registrar falta, com ledger reversivel. (Parte URGENTE da feature de
-- feriados; calendario oficial por cidade, UI e RPCs de criacao ficam na v57b.)
--
-- STATUS: ESCRITA, NAO APLICADA. Aplicar exige acordo explicito do Guilherme
-- (gate de banco). Base: docs/architecture/feriados-plano.md + correcoes do
-- critico ("deslocamento integral").
--
--  0. Fix de create_legacy_investment (grava include_saturday/include_sunday = NOT skip)
--     + correcao de DADOS idempotente das flags de contratos diarios legados (audit
--     'weekend_flags_fixed'). Roda ANTES de qualquer confirm de feriado.
--  1. Tabelas  company_holidays (decisao por empresa; 1 linha = 1 rodada, LIFO
--              por seq) e holiday_shift_items (ledger por parcela).
--              RLS ligada, ZERO policies, REVOKE ALL de anon/authenticated:
--              acesso so via RPC (SECURITY DEFINER).
--  2. Helpers  is_company_holiday / is_collection_day / next_collection_day
--              (so service_role; chamados de dentro das RPCs DEFINER).
--  3. RPCs     preview_holiday_shift(company, date)            -> jsonb (leitura)
--              confirm_company_holiday(company, date, name)    -> jsonb
--              revert_company_holiday(holiday_id)              -> jsonb
--              Guards v55: assert_admin_or_service() + tenant da empresa = do
--              chamador (service_role livre). Lock advisory por empresa;
--              locks de linha ORDER BY investment_id, number.
--
-- SEMANTICA (deslocamento integral)
--  * H = dia do feriado. "Hoje" = (now() AT TIME ZONE 'America/Sao_Paulo')::date.
--  * "Nao paga ate H": status <> 'paid' OU paid_at (data SP) > H.
--  * Contrato DIARIO afetado: active, da empresa, nao-bullet, com parcela em H
--    (missed_at IS NULL) nao paga ate H. TODA parcela dele com due_date >= H e
--    missed_at IS NULL (paga ou nao) vai para o proximo dia de cobranca a partir
--    da PROPRIA data (+1 dia, pulando sab/dom conforme include_* e feriados
--    confirmados da empresa). number/due_date seguem monotonicos.
--  * Semanal/mensal/livre: so a parcela com due_date = H nao paga ate H vai para
--    o proximo dia (pula so domingo e feriados confirmados).
--  * Bullet (calculation_mode = 'interest_only'): NAO desloca nesta versao;
--    o preview lista como "nao alterado - decisao pendente".
--  * Parcelas com missed_at nunca sao tocadas.
--  * Parcela pontual apos o shift = paga com paid_at(SP) <= nova data OU aberta
--    com nova data >= hoje. Nela: late_auto removidos (guardados no ledger),
--    fine_amount/interest_delay_amount zerados (se > 0 e amount_paid <=
--    amount_total, i.e. a multa nao foi paga).
--  * status 'late' com nova data >= hoje volta a 'pending'.
--  * Revert: restaura due_date/status/late_auto/multas so onde o estado atual
--    ainda e o que o shift gravou; itens alterados depois (pagos/editados) sao
--    pulados e listados. Bloqueia se um feriado posterior (seq maior) confirmado
--    da mesma empresa mexeu nas mesmas parcelas (LIFO).
--  * Auditoria: audit_events holiday_confirmed / holiday_reverted.
--
-- Idempotente (IF NOT EXISTS / CREATE OR REPLACE). Rollback: secao final.
-- ============================================================================

-- 0a. Anti-drift + fix de create_legacy_investment ------------------------------
-- Corpo vigente em producao (md5 abaixo) = v56 aplicada. ATENCAO: o corpo em
-- producao tem os acentos das mensagens/comentarios corrompidos (U+FFFD: "valida??es",
-- "n?o pode ser negativa"...), porque a v56 foi aplicada por um canal que nao era
-- UTF-8. Esta migration recria a funcao com os acentos corretos: APLICAR EM UTF-8
-- (ex.: arquivo via CLI/psql com client_encoding=UTF8), senao corrompe de novo.
DO $v57a_drift$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p
   WHERE p.proname = 'create_legacy_investment' AND p.pronamespace = 'public'::regnamespace AND p.pronargs = 22;
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'v57a abortada: public.create_legacy_investment (22 args) nao existe.';
  END IF;
  IF md5(v_def) <> '9576db529a4838e1b8ffa30dbbf221c6' AND position('-- v57a' IN v_def) = 0 THEN
    RAISE EXCEPTION 'v57a abortada: corpo de create_legacy_investment mudou desde a leitura (md5 %). Reavaliar a migration.', md5(v_def);
  END IF;
END
$v57a_drift$;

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

  -- v57a: grava include_saturday/include_sunday (include = NOT skip); antes ficavam sempre true/true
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
    remaining_balance,
    include_saturday,
    include_sunday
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
    CASE WHEN v_is_bullet THEN p_amount_invested ELSE NULL END,
    NOT COALESCE(p_skip_saturday, false),
    NOT COALESCE(p_skip_sunday, false)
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

REVOKE ALL ON FUNCTION public.create_legacy_investment(uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, integer, text, date, integer, text, text, uuid, boolean, boolean, integer, date[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_legacy_investment(uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, integer, text, date, integer, text, text, uuid, boolean, boolean, integer, date[], text) TO authenticated, service_role;

-- 0b. Correcao de DADOS: flags de fim de semana de contratos diarios legados ----
-- Problema: create_legacy_investment nunca gravou include_saturday/include_sunday,
-- entao contratos legados diarios "sem sabado/domingo" ficaram true/true, e o
-- deslocamento de feriado (que usa as flags) empurraria parcelas para o fim de semana.
-- Criterio (todos ao mesmo tempo):
--   * frequency='daily' AND status='active' AND calculation_mode='manual'
--     (modo gravado pelo legado; create_investment_validated grava 'auto'/'interest_only')
--   * sem audit_events 'contract_created' (create_investment_validated sempre audita;
--     create_legacy_investment so audita bullet)
--   * >= 6 parcelas e a flag atual = true
--   * a janela de datas (min..max due_date) contem pelo menos um sabado (domingo) e
--     NENHUMA parcela cai em sabado (domingo) -> flag correspondente = false.
-- Limiar (>= 6 parcelas + janela contendo o dia): uma agenda diaria sem skip e
-- continua, entao qualquer janela com 7+ dias corridos tem sabado e domingo; exigir
-- que o dia exista DENTRO da janela torna a ausencia uma prova, nao probabilidade.
-- Idempotente: so toca flag ainda true; auditoria 'weekend_flags_fixed' (antes/depois).
-- DEVE rodar antes de qualquer confirm_company_holiday (ordem do arquivo).
DO $v57a_flags$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    WITH s AS (
      SELECT li.investment_id, count(*) AS n, min(li.due_date) AS dmin, max(li.due_date) AS dmax,
             count(*) FILTER (WHERE EXTRACT(DOW FROM li.due_date) = 6) AS nsat,
             count(*) FILTER (WHERE EXTRACT(DOW FROM li.due_date) = 0) AS nsun
        FROM public.loan_installments li GROUP BY li.investment_id
    )
    SELECT i.id, i.tenant_id, i.company_id, i.include_saturday AS sat, i.include_sunday AS sun,
           s.n, s.dmin, s.dmax, s.nsat, s.nsun,
           (i.include_saturday AND s.nsat = 0 AND EXISTS (
              SELECT 1 FROM generate_series(s.dmin, s.dmax, interval '1 day') g WHERE EXTRACT(DOW FROM g) = 6)) AS fix_sat,
           (i.include_sunday AND s.nsun = 0 AND EXISTS (
              SELECT 1 FROM generate_series(s.dmin, s.dmax, interval '1 day') g WHERE EXTRACT(DOW FROM g) = 0)) AS fix_sun
      FROM public.investments i JOIN s ON s.investment_id = i.id
     WHERE i.frequency = 'daily' AND i.status = 'active' AND i.calculation_mode = 'manual'
       AND s.n >= 6
       AND NOT EXISTS (SELECT 1 FROM public.audit_events a
                        WHERE a.investment_id = i.id AND a.event_type = 'contract_created')
     ORDER BY i.id
  LOOP
    IF NOT (r.fix_sat OR r.fix_sun) THEN CONTINUE; END IF;
    UPDATE public.investments
       SET include_saturday = CASE WHEN r.fix_sat THEN false ELSE include_saturday END,
           include_sunday   = CASE WHEN r.fix_sun THEN false ELSE include_sunday END
     WHERE id = r.id;
    PERFORM public.log_audit_event(
      r.tenant_id, 'weekend_flags_fixed', 'migration', NULL, r.company_id, r.id, NULL, NULL,
      gen_random_uuid(), 'weekend_flags_fixed:' || r.id::text,
      jsonb_build_object('include_saturday', r.sat, 'include_sunday', r.sun),
      jsonb_build_object('include_saturday', CASE WHEN r.fix_sat THEN false ELSE r.sat END,
                         'include_sunday',   CASE WHEN r.fix_sun THEN false ELSE r.sun END),
      jsonb_build_object('installments', r.n, 'first_due', r.dmin, 'last_due', r.dmax,
                         'saturdays_in_schedule', r.nsat, 'sundays_in_schedule', r.nsun,
                         'criterion', 'daily+active+manual+no contract_created+>=6 parcelas+dia ausente dentro da janela'),
      NULL, NULL);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'v57a: flags de fim de semana corrigidas em % contrato(s)', v_n;
END
$v57a_flags$;

-- 1. Tabelas ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_holidays (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigserial NOT NULL,
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  holiday_date   date NOT NULL,
  name           text NOT NULL,
  status         text NOT NULL CHECK (status IN ('confirmed','reverted','dismissed')),
  decided_by     uuid,
  decided_at     timestamptz NOT NULL DEFAULT now(),
  reverted_by    uuid,
  reverted_at    timestamptz,
  shift_summary  jsonb,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_company_holidays_confirmed
  ON public.company_holidays (company_id, holiday_date) WHERE status = 'confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS uq_company_holidays_seq
  ON public.company_holidays (seq);
CREATE INDEX IF NOT EXISTS idx_company_holidays_company
  ON public.company_holidays (company_id, holiday_date);

CREATE TABLE IF NOT EXISTS public.holiday_shift_items (
  id                         bigserial PRIMARY KEY,
  holiday_id                 uuid NOT NULL REFERENCES public.company_holidays(id) ON DELETE CASCADE,
  tenant_id                  uuid NOT NULL,
  investment_id              bigint NOT NULL REFERENCES public.investments(id) ON DELETE CASCADE,
  installment_id             uuid NOT NULL REFERENCES public.loan_installments(id) ON DELETE CASCADE,
  installment_number         integer NOT NULL,
  old_due_date               date NOT NULL,
  new_due_date               date NOT NULL,
  old_status                 text NOT NULL,
  new_status                 text NOT NULL,
  shifted_amount_paid        numeric,
  shifted_paid_at            timestamptz,
  old_fine_amount            numeric,
  new_fine_amount            numeric,
  old_interest_delay_amount  numeric,
  new_interest_delay_amount  numeric,
  removed_late_auto          jsonb NOT NULL DEFAULT '[]'::jsonb,
  reverted_at                timestamptz,
  revert_outcome             text CHECK (revert_outcome IN ('restored','skipped_modified'))
);
CREATE INDEX IF NOT EXISTS idx_hsi_holiday      ON public.holiday_shift_items (holiday_id);
CREATE INDEX IF NOT EXISTS idx_hsi_installment  ON public.holiday_shift_items (installment_id);

ALTER TABLE public.company_holidays    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.holiday_shift_items ENABLE ROW LEVEL SECURITY;
-- Sem policies: leitura pela UI (se precisar) fica para a v57b.
REVOKE ALL ON TABLE public.company_holidays    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.holiday_shift_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.company_holidays_seq_seq      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.holiday_shift_items_id_seq    FROM PUBLIC, anon, authenticated;

-- 2. Helpers de calendario ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_company_holiday(p_company_id uuid, p_date date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.company_holidays
    WHERE company_id = p_company_id AND holiday_date = p_date AND status = 'confirmed'
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_collection_day(
  p_company_id uuid, p_date date, p_daily boolean, p_include_sat boolean, p_include_sun boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT NOT public.is_company_holiday(p_company_id, p_date)
     AND CASE WHEN COALESCE(p_daily, false)
              THEN (EXTRACT(DOW FROM p_date) <> 6 OR COALESCE(p_include_sat, true))
               AND (EXTRACT(DOW FROM p_date) <> 0 OR COALESCE(p_include_sun, true))
              ELSE EXTRACT(DOW FROM p_date) <> 0
         END;
$function$;

CREATE OR REPLACE FUNCTION public.next_collection_day(
  p_company_id uuid, p_after date, p_daily boolean, p_include_sat boolean, p_include_sun boolean,
  p_occupied date[] DEFAULT '{}')
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_d date := p_after;
  i integer;
BEGIN
  FOR i IN 1..400 LOOP
    v_d := v_d + 1;
    IF public.is_collection_day(p_company_id, v_d, p_daily, p_include_sat, p_include_sun)
       AND NOT (v_d = ANY (COALESCE(p_occupied, '{}'::date[]))) THEN
      RETURN v_d;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'next_collection_day: nenhum dia de cobranca em 400 dias apos %', p_after USING ERRCODE = '22023';
END;
$function$;

-- Guard comum das RPCs: admin/service + empresa do proprio tenant (escrita e
-- leitura; o dono da plataforma NAO atravessa tenant aqui). Devolve o tenant.
CREATE OR REPLACE FUNCTION public._holiday_guard_company(p_company_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE v_tenant uuid;
BEGIN
  PERFORM public.assert_admin_or_service();
  SELECT tenant_id INTO v_tenant FROM public.companies WHERE id = p_company_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Empresa nao encontrada.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.assert_tenant_is_mine(v_tenant);
  IF NOT public.is_trusted_backend_caller() AND v_tenant IS DISTINCT FROM public.get_tenant_id_safe() THEN
    RAISE EXCEPTION 'Empresa nao pertence ao seu tenant.' USING ERRCODE = '42501';
  END IF;
  RETURN v_tenant;
END;
$function$;

-- Plano do deslocamento (so leitura; usado por preview e confirm).
CREATE OR REPLACE FUNCTION public._holiday_shift_plan(p_company_id uuid, p_date date, p_today date)
 RETURNS TABLE (
   r_installment_id uuid, r_investment_id bigint, r_number integer, r_bucket text,
   r_old_due date, r_new_due date, r_old_status text, r_new_status text,
   r_amount_paid numeric, r_paid_at timestamptz,
   r_old_fine numeric, r_old_delay numeric,
   r_zero_fine boolean, r_late_auto_n integer, r_remove_late_auto boolean)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  WITH inv AS (
    SELECT i.id, i.frequency AS fq, i.include_saturday AS sat, i.include_sunday AS sun
    FROM public.investments i
    WHERE i.company_id = p_company_id AND i.status = 'active'
      AND COALESCE(i.calculation_mode, 'auto') <> 'interest_only'
  ),
  unpaid_h AS (
    SELECT li.id, li.investment_id
    FROM public.loan_installments li JOIN inv ON inv.id = li.investment_id
    WHERE li.due_date = p_date AND li.missed_at IS NULL
      AND (li.status <> 'paid'
           OR (li.paid_at IS NOT NULL AND (li.paid_at AT TIME ZONE 'America/Sao_Paulo')::date > p_date))
  ),
  cand AS (
    SELECT li.id, li.investment_id, li.number, li.due_date, li.status, li.amount_paid, li.amount_total,
           li.paid_at, li.fine_amount, li.interest_delay_amount, inv.fq, inv.sat, inv.sun
    FROM public.loan_installments li JOIN inv ON inv.id = li.investment_id
    WHERE li.missed_at IS NULL
      AND ( (inv.fq = 'daily' AND li.due_date >= p_date
             AND EXISTS (SELECT 1 FROM unpaid_h u WHERE u.investment_id = inv.id))
         OR (inv.fq <> 'daily' AND li.id IN (SELECT u.id FROM unpaid_h u)) )
  ),
  calc AS (
    SELECT c.*, public.next_collection_day(p_company_id, c.due_date, c.fq = 'daily', c.sat, c.sun) AS nd,
           (SELECT count(*)::int FROM public.payment_transactions pt
             WHERE pt.installment_id = c.id AND pt.transaction_type = 'late_auto') AS la_n
    FROM cand c
  ),
  calc2 AS (
    SELECT c.*,
           ( (c.status = 'paid' AND c.paid_at IS NOT NULL
              AND (c.paid_at AT TIME ZONE 'America/Sao_Paulo')::date <= c.nd)
          OR (c.status <> 'paid' AND c.nd >= p_today) ) AS pontual
    FROM calc c
  )
  SELECT c.id, c.investment_id, c.number,
         CASE WHEN c.fq = 'daily' THEN 'daily' ELSE 'periodic' END,
         c.due_date, c.nd, c.status,
         CASE WHEN c.status = 'late' AND c.nd >= p_today THEN 'pending' ELSE c.status END,
         c.amount_paid, c.paid_at, c.fine_amount, c.interest_delay_amount,
         (c.pontual AND (COALESCE(c.fine_amount,0) > 0 OR COALESCE(c.interest_delay_amount,0) > 0)
            AND COALESCE(c.amount_paid,0) <= COALESCE(c.amount_total,0) + 0.01),
         c.la_n,
         (c.pontual AND c.la_n > 0)
  FROM calc2 c
  ORDER BY c.investment_id, c.number;
END;
$function$;

-- 3a. preview_holiday_shift (leitura) -----------------------------------------
CREATE OR REPLACE FUNCTION public.preview_holiday_shift(p_company_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_tenant uuid;
  v_today  date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_res    jsonb;
BEGIN
  v_tenant := public._holiday_guard_company(p_company_id);
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Data do feriado obrigatoria.' USING ERRCODE = '22023';
  END IF;

  WITH plan AS (SELECT * FROM public._holiday_shift_plan(p_company_id, p_date, v_today)),
  bullet AS (
    SELECT li.investment_id, li.id
    FROM public.loan_installments li JOIN public.investments i ON i.id = li.investment_id
    WHERE i.company_id = p_company_id AND i.status = 'active' AND i.calculation_mode = 'interest_only'
      AND li.due_date = p_date AND li.missed_at IS NULL
      AND (li.status <> 'paid'
           OR (li.paid_at IS NOT NULL AND (li.paid_at AT TIME ZONE 'America/Sao_Paulo')::date > p_date))
  )
  SELECT jsonb_build_object(
    'company_id', p_company_id,
    'date', p_date,
    'today_sp', v_today,
    'already_confirmed', public.is_company_holiday(p_company_id, p_date),
    'contracts', (SELECT count(DISTINCT r_investment_id) FROM plan),
    'contracts_daily', (SELECT count(DISTINCT r_investment_id) FROM plan WHERE r_bucket = 'daily'),
    'contracts_periodic', (SELECT count(DISTINCT r_investment_id) FROM plan WHERE r_bucket = 'periodic'),
    'installments_to_move', (SELECT count(*) FROM plan),
    'installments_moved_paid', (SELECT count(*) FROM plan WHERE r_old_status = 'paid'),
    'status_late_to_pending', (SELECT count(*) FROM plan WHERE r_old_status = 'late' AND r_new_status = 'pending'),
    'late_auto_to_remove', (SELECT COALESCE(sum(r_late_auto_n),0) FROM plan WHERE r_remove_late_auto),
    'installments_late_auto_cleared', (SELECT count(*) FROM plan WHERE r_remove_late_auto),
    'fines_zeroed', (SELECT count(*) FROM plan WHERE r_zero_fine AND COALESCE(r_old_fine,0) > 0),
    'fines_zeroed_total', (SELECT COALESCE(sum(r_old_fine),0) FROM plan WHERE r_zero_fine AND COALESCE(r_old_fine,0) > 0),
    'delay_interest_zeroed', (SELECT count(*) FROM plan WHERE r_zero_fine AND COALESCE(r_old_delay,0) > 0),
    'missed_untouched_in_affected', (SELECT count(*) FROM public.loan_installments li
        WHERE li.investment_id IN (SELECT r_investment_id FROM plan)
          AND li.missed_at IS NOT NULL AND li.due_date >= p_date),
    'bullet_not_changed', jsonb_build_object(
        'contracts', (SELECT count(DISTINCT investment_id) FROM bullet),
        'installments', (SELECT count(*) FROM bullet),
        'note', 'nao alterado - decisao pendente'),
    'samples', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'investment_id', r_investment_id, 'number', r_number, 'bucket', r_bucket,
        'old_due', r_old_due, 'new_due', r_new_due, 'old_status', r_old_status, 'new_status', r_new_status))
        FROM (SELECT * FROM plan ORDER BY r_investment_id, r_number LIMIT 20) s), '[]'::jsonb)
  ) INTO v_res;
  RETURN v_res;
END;
$function$;

-- 3b. confirm_company_holiday -------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_company_holiday(
  p_company_id uuid, p_date date, p_name text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_tenant   uuid;
  v_today    date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_existing public.company_holidays%ROWTYPE;
  v_hid      uuid;
  v_corr     uuid;
  v_decider  uuid;
  r          record;
  v_removed  jsonb;
  v_upd      integer;
  v_n_moved  integer := 0;
  v_n_skip   integer := 0;
  v_la_rows  integer := 0;
  v_la_inst  integer := 0;
  v_fines    integer := 0;
  v_fines_v  numeric := 0;
  v_delays   integer := 0;
  v_l2p      integer := 0;
  v_summary  jsonb;
  v_contracts_d integer;
  v_contracts_p integer;
BEGIN
  v_tenant := public._holiday_guard_company(p_company_id);
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Data do feriado obrigatoria.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('company_holiday:' || p_company_id::text, 0));

  SELECT * INTO v_existing FROM public.company_holidays
   WHERE company_id = p_company_id AND holiday_date = p_date AND status = 'confirmed';
  IF FOUND THEN
    RETURN jsonb_build_object('holiday_id', v_existing.id, 'already_confirmed', true,
                              'summary', v_existing.shift_summary);
  END IF;

  -- Locks de linha na mesma ordem das RPCs de pagamento (parcela; nunca investments).
  PERFORM 1
    FROM public.loan_installments li JOIN public.investments i ON i.id = li.investment_id
   WHERE i.company_id = p_company_id AND i.status = 'active' AND li.due_date >= p_date
   ORDER BY li.investment_id, li.number
     FOR UPDATE OF li;

  SELECT id INTO v_decider FROM public.profiles
   WHERE auth_user_id = auth.uid() OR id = auth.uid() LIMIT 1;

  INSERT INTO public.company_holidays (tenant_id, company_id, holiday_date, name, status, decided_by)
  VALUES (v_tenant, p_company_id, p_date,
          COALESCE(NULLIF(btrim(p_name), ''), 'Feriado (' || to_char(p_date, 'DD/MM/YYYY') || ')'),
          'confirmed', v_decider)
  RETURNING id, correlation_id INTO v_hid, v_corr;

  -- Ordem decrescente de number: a data nova de uma parcela nunca colide com a
  -- antiga da seguinte em transicao (e e a ordem segura p/ qualquer indice futuro).
  FOR r IN SELECT * FROM public._holiday_shift_plan(p_company_id, p_date, v_today)
            ORDER BY r_investment_id, r_number DESC
  LOOP
    UPDATE public.loan_installments
       SET due_date = r.r_new_due,
           status = r.r_new_status,
           fine_amount = CASE WHEN r.r_zero_fine THEN 0 ELSE fine_amount END,
           interest_delay_amount = CASE WHEN r.r_zero_fine THEN 0 ELSE interest_delay_amount END
     WHERE id = r.r_installment_id
       AND due_date = r.r_old_due AND status = r.r_old_status AND missed_at IS NULL;
    GET DIAGNOSTICS v_upd = ROW_COUNT;
    IF v_upd = 0 THEN
      v_n_skip := v_n_skip + 1;
      CONTINUE;
    END IF;

    v_removed := '[]'::jsonb;
    IF r.r_remove_late_auto THEN
      WITH d AS (
        DELETE FROM public.payment_transactions
         WHERE installment_id = r.r_installment_id AND transaction_type = 'late_auto'
        RETURNING *)
      SELECT COALESCE(jsonb_agg(to_jsonb(d)), '[]'::jsonb) INTO v_removed FROM d;
      v_la_rows := v_la_rows + jsonb_array_length(v_removed);
      v_la_inst := v_la_inst + 1;
    END IF;

    INSERT INTO public.holiday_shift_items (
      holiday_id, tenant_id, investment_id, installment_id, installment_number,
      old_due_date, new_due_date, old_status, new_status, shifted_amount_paid, shifted_paid_at,
      old_fine_amount, new_fine_amount, old_interest_delay_amount, new_interest_delay_amount,
      removed_late_auto)
    VALUES (
      v_hid, v_tenant, r.r_investment_id, r.r_installment_id, r.r_number,
      r.r_old_due, r.r_new_due, r.r_old_status, r.r_new_status, r.r_amount_paid, r.r_paid_at,
      r.r_old_fine, CASE WHEN r.r_zero_fine THEN 0 ELSE r.r_old_fine END,
      r.r_old_delay, CASE WHEN r.r_zero_fine THEN 0 ELSE r.r_old_delay END,
      v_removed);

    v_n_moved := v_n_moved + 1;
    IF r.r_old_status = 'late' AND r.r_new_status = 'pending' THEN v_l2p := v_l2p + 1; END IF;
    IF r.r_zero_fine AND COALESCE(r.r_old_fine,0) > 0 THEN
      v_fines := v_fines + 1; v_fines_v := v_fines_v + r.r_old_fine;
    END IF;
    IF r.r_zero_fine AND COALESCE(r.r_old_delay,0) > 0 THEN v_delays := v_delays + 1; END IF;
  END LOOP;

  SELECT count(DISTINCT s.investment_id) FILTER (WHERE i.frequency = 'daily'),
         count(DISTINCT s.investment_id) FILTER (WHERE i.frequency <> 'daily')
    INTO v_contracts_d, v_contracts_p
    FROM public.holiday_shift_items s JOIN public.investments i ON i.id = s.investment_id
   WHERE s.holiday_id = v_hid;

  v_summary := jsonb_build_object(
    'installments_moved', v_n_moved,
    'skipped_concurrent', v_n_skip,
    'contracts_daily', COALESCE(v_contracts_d, 0),
    'contracts_periodic', COALESCE(v_contracts_p, 0),
    'status_late_to_pending', v_l2p,
    'late_auto_removed', v_la_rows,
    'installments_late_auto_cleared', v_la_inst,
    'fines_zeroed', v_fines,
    'fines_zeroed_total', v_fines_v,
    'delay_interest_zeroed', v_delays,
    'today_sp', v_today);

  UPDATE public.company_holidays SET shift_summary = v_summary WHERE id = v_hid;

  PERFORM public.log_audit_event(
    v_tenant, 'holiday_confirmed', 'rpc', auth.uid(), p_company_id, NULL, NULL, NULL,
    v_corr, 'holiday_confirmed:' || v_hid::text, NULL,
    jsonb_build_object('holiday_id', v_hid, 'date', p_date), v_summary, NULL, NULL);

  RETURN jsonb_build_object('holiday_id', v_hid, 'already_confirmed', false, 'summary', v_summary);
END;
$function$;

-- 3c. revert_company_holiday --------------------------------------------------
CREATE OR REPLACE FUNCTION public.revert_company_holiday(p_holiday_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_h        public.company_holidays%ROWTYPE;
  v_decider  uuid;
  v_blocker  record;
  r          record;
  v_upd      integer;
  v_restored integer := 0;
  v_la_back  integer := 0;
  v_skipped  jsonb := '[]'::jsonb;
  v_summary  jsonb;
BEGIN
  SELECT * INTO v_h FROM public.company_holidays WHERE id = p_holiday_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Feriado nao encontrado.' USING ERRCODE = '22023';
  END IF;
  PERFORM public._holiday_guard_company(v_h.company_id);

  PERFORM pg_advisory_xact_lock(hashtextextended('company_holiday:' || v_h.company_id::text, 0));

  SELECT * INTO v_h FROM public.company_holidays WHERE id = p_holiday_id FOR UPDATE;
  IF v_h.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Feriado % nao esta confirmado (status %).', to_char(v_h.holiday_date, 'DD/MM/YYYY'), v_h.status
      USING ERRCODE = '22023';
  END IF;

  -- LIFO: feriado posterior ainda confirmado que mexeu nas mesmas parcelas.
  SELECT h2.holiday_date INTO v_blocker
    FROM public.company_holidays h2
    JOIN public.holiday_shift_items s2 ON s2.holiday_id = h2.id
   WHERE h2.company_id = v_h.company_id AND h2.status = 'confirmed' AND h2.seq > v_h.seq
     AND s2.installment_id IN (SELECT installment_id FROM public.holiday_shift_items WHERE holiday_id = v_h.id)
   ORDER BY h2.seq DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Desfaca antes o feriado de %.', to_char(v_blocker.holiday_date, 'DD/MM/YYYY')
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.loan_installments li
   WHERE li.id IN (SELECT installment_id FROM public.holiday_shift_items WHERE holiday_id = v_h.id)
   ORDER BY li.investment_id, li.number
     FOR UPDATE;

  FOR r IN SELECT * FROM public.holiday_shift_items
            WHERE holiday_id = v_h.id AND reverted_at IS NULL
            ORDER BY investment_id, installment_number
  LOOP
    UPDATE public.loan_installments li
       SET due_date = r.old_due_date,
           status = r.old_status,
           fine_amount = CASE WHEN li.fine_amount = r.new_fine_amount THEN r.old_fine_amount ELSE li.fine_amount END,
           interest_delay_amount = CASE WHEN li.interest_delay_amount = r.new_interest_delay_amount
                                        THEN r.old_interest_delay_amount ELSE li.interest_delay_amount END
     WHERE li.id = r.installment_id
       AND li.due_date = r.new_due_date AND li.status = r.new_status AND li.missed_at IS NULL
       AND li.amount_paid IS NOT DISTINCT FROM r.shifted_amount_paid
       AND li.paid_at IS NOT DISTINCT FROM r.shifted_paid_at;
    GET DIAGNOSTICS v_upd = ROW_COUNT;

    IF v_upd = 0 THEN
      UPDATE public.holiday_shift_items SET reverted_at = now(), revert_outcome = 'skipped_modified' WHERE id = r.id;
      v_skipped := v_skipped || jsonb_build_object(
        'installment_id', r.installment_id, 'investment_id', r.investment_id,
        'number', r.installment_number, 'kept_due_date', (SELECT due_date FROM public.loan_installments WHERE id = r.installment_id),
        'reason', 'alterada depois do feriado (paga/editada/falta)');
      CONTINUE;
    END IF;

    IF jsonb_array_length(r.removed_late_auto) > 0 THEN
      INSERT INTO public.payment_transactions
      SELECT rec.*
        FROM jsonb_populate_recordset(NULL::public.payment_transactions, r.removed_late_auto) rec
       WHERE NOT EXISTS (SELECT 1 FROM public.payment_transactions p WHERE p.id = rec.id)
         AND NOT EXISTS (SELECT 1 FROM public.payment_transactions p
                          WHERE p.installment_id = r.installment_id AND p.transaction_type = 'late_auto');
      GET DIAGNOSTICS v_upd = ROW_COUNT;
      v_la_back := v_la_back + v_upd;
    END IF;

    UPDATE public.holiday_shift_items SET reverted_at = now(), revert_outcome = 'restored' WHERE id = r.id;
    v_restored := v_restored + 1;
  END LOOP;

  SELECT id INTO v_decider FROM public.profiles
   WHERE auth_user_id = auth.uid() OR id = auth.uid() LIMIT 1;

  v_summary := jsonb_build_object(
    'restored', v_restored,
    'skipped_modified', jsonb_array_length(v_skipped),
    'skipped_items', v_skipped,
    'late_auto_restored', v_la_back);

  UPDATE public.company_holidays
     SET status = 'reverted', reverted_by = v_decider, reverted_at = now()
   WHERE id = v_h.id;

  PERFORM public.log_audit_event(
    v_h.tenant_id, 'holiday_reverted', 'rpc', auth.uid(), v_h.company_id, NULL, NULL, NULL,
    v_h.correlation_id, 'holiday_reverted:' || v_h.id::text, v_h.shift_summary,
    jsonb_build_object('holiday_id', v_h.id, 'date', v_h.holiday_date), v_summary, NULL, NULL);

  RETURN jsonb_build_object('holiday_id', v_h.id, 'date', v_h.holiday_date, 'summary', v_summary);
END;
$function$;

-- 4. Grants -------------------------------------------------------------------
-- RPCs publicas (authenticated + service_role); helpers/plano so service_role.
REVOKE ALL ON FUNCTION public.preview_holiday_shift(uuid, date)              FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_company_holiday(uuid, date, text)      FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revert_company_holiday(uuid)                   FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_holiday_shift(uuid, date)           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_company_holiday(uuid, date, text)   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revert_company_holiday(uuid)                TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_company_holiday(uuid, date)                                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_collection_day(uuid, date, boolean, boolean, boolean)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.next_collection_day(uuid, date, boolean, boolean, boolean, date[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._holiday_guard_company(uuid)                                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._holiday_shift_plan(uuid, date, date)                            FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_company_holiday(uuid, date)                                   TO service_role;
GRANT EXECUTE ON FUNCTION public.is_collection_day(uuid, date, boolean, boolean, boolean)          TO service_role;
GRANT EXECUTE ON FUNCTION public.next_collection_day(uuid, date, boolean, boolean, boolean, date[]) TO service_role;
GRANT EXECUTE ON FUNCTION public._holiday_guard_company(uuid)                                     TO service_role;
GRANT EXECUTE ON FUNCTION public._holiday_shift_plan(uuid, date, date)                            TO service_role;

-- 5. Verificacao --------------------------------------------------------------
DO $v57a_verify$
DECLARE v_bad text;
BEGIN
  IF to_regclass('public.company_holidays') IS NULL OR to_regclass('public.holiday_shift_items') IS NULL THEN
    RAISE EXCEPTION 'v57a: tabelas ausentes';
  END IF;
  SELECT string_agg(c.relname, ', ') INTO v_bad FROM pg_class c
   WHERE c.oid IN ('public.company_holidays'::regclass, 'public.holiday_shift_items'::regclass) AND NOT c.relrowsecurity;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'v57a: RLS desligada em %', v_bad; END IF;
  IF position('-- v57a' IN pg_get_functiondef('public.create_legacy_investment(uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, integer, text, date, integer, text, text, uuid, boolean, boolean, integer, date[], text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'v57a: create_legacy_investment sem marcador v57a';
  END IF;
  IF has_table_privilege('anon', 'public.company_holidays', 'SELECT')
     OR has_table_privilege('authenticated', 'public.company_holidays', 'SELECT')
     OR has_table_privilege('authenticated', 'public.holiday_shift_items', 'INSERT') THEN
    RAISE EXCEPTION 'v57a: tabelas acessiveis a anon/authenticated';
  END IF;
  IF has_function_privilege('anon', 'public.confirm_company_holiday(uuid,date,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.revert_company_holiday(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.preview_holiday_shift(uuid,date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._holiday_shift_plan(uuid,date,date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'v57a: grants indevidos';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.confirm_company_holiday(uuid,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'v57a: authenticated sem EXECUTE nas RPCs';
  END IF;
END
$v57a_verify$;

-- ROLLBACK (manual; apaga TODO o historico de feriados e o ledger -- as datas ja
-- deslocadas NAO voltam sozinhas: reverta os feriados via revert_company_holiday antes):
-- DROP FUNCTION IF EXISTS public.revert_company_holiday(uuid);
-- DROP FUNCTION IF EXISTS public.confirm_company_holiday(uuid, date, text);
-- DROP FUNCTION IF EXISTS public.preview_holiday_shift(uuid, date);
-- DROP FUNCTION IF EXISTS public._holiday_shift_plan(uuid, date, date);
-- DROP FUNCTION IF EXISTS public._holiday_guard_company(uuid);
-- DROP FUNCTION IF EXISTS public.next_collection_day(uuid, date, boolean, boolean, boolean, date[]);
-- DROP FUNCTION IF EXISTS public.is_collection_day(uuid, date, boolean, boolean, boolean);
-- DROP FUNCTION IF EXISTS public.is_company_holiday(uuid, date);
-- DROP TABLE IF EXISTS public.holiday_shift_items;
-- DROP TABLE IF EXISTS public.company_holidays;
