-- ============================================================================
-- migration_v57a1_feriado_regra_dono.sql
-- Ajuste da v57a (JA APLICADA) para a regra decidida pelo dono. ESCRITA, NAO APLICADA.
-- Aplicar em UTF-8 (arquivo + --data-binary; nunca SQL pela linha de comando).
--
-- REGRA DO DONO
--  * Parcela JA PAGA nunca muda de data (nem as pagas depois de H).
--  * Contrato afetado: status='active', com parcela EM ABERTO (status<>'paid',
--    missed_at IS NULL) vencendo em H.
--  * Flags include_saturday/include_sunday DO CONTRATO valem para TODAS as
--    frequencias (diario, semanal, mensal, livre). Feriados confirmados da empresa
--    tambem sao pulados.
--  * DIARIO: as parcelas em aberto com due_date >= H, em ordem de number, recebem
--    datas sequenciais: a 1a vai para o proximo dia de cobranca > H, cada seguinte
--    para o proximo dia de cobranca apos a anterior, pulando dias OCUPADOS por
--    parcelas pagas (ou com falta registrada) do mesmo contrato.
--  * SEMANAL/MENSAL/LIVRE: so a(s) parcela(s) em aberto de H andam para o proximo dia
--    de cobranca livre (nao colide com nenhuma outra parcela do contrato). Se a data
--    nova alcancaria/ultrapassaria a parcela seguinte (por number), nao move e conta
--    em skipped_conflict (preserva a ordem por number).
--  * BULLET (calculation_mode='interest_only'): so desloca se investments.skip_holidays
--    = true; senao fica como esta e o preview lista "bullet sem pular feriado".
--    NAO-bullet com skip_holidays = false (explicito) tambem NAO desloca (preparado
--    para a v57b); NULL/true = desloca (comportamento combinado).
--  * Total do contrato, quantidade de parcelas e number nao mudam; so due_date,
--    status (late->pending se nova data >= hoje SP), late_auto e multas, com ledger.
--  * Revert, late_auto, multas e auditoria: mecanismo da v57a mantido.
--
-- skip_holidays: coluna nova, NULLABLE, SEM default e sem backfill (nenhum contrato
-- existente muda de comportamento alem do ja combinado). PROPOSTA de default para a
-- v57b (cadastro): nao-bullet = marcado (true); bullet = desmarcado (false).
--
-- Rollback: reaplicar as definicoes da v57a (context/migration_v57a_feriado_manual.sql,
-- secoes 2 e 3) e, se quiser, ALTER TABLE public.investments DROP COLUMN skip_holidays.
-- ============================================================================

ALTER TABLE public.investments ADD COLUMN IF NOT EXISTS skip_holidays boolean;
COMMENT ON COLUMN public.investments.skip_holidays IS
  'Pular feriados confirmados da empresa. NULL = nao definido (nao-bullet: pula; bullet: NAO pula). Bullet so e deslocado por feriado se true.';

-- Flags do contrato valem para toda frequencia (p_daily mantido so pela assinatura).
CREATE OR REPLACE FUNCTION public.is_collection_day(
  p_company_id uuid, p_date date, p_daily boolean, p_include_sat boolean, p_include_sun boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT NOT public.is_company_holiday(p_company_id, p_date)
     AND (EXTRACT(DOW FROM p_date) <> 6 OR COALESCE(p_include_sat, true))
     AND (EXTRACT(DOW FROM p_date) <> 0 OR COALESCE(p_include_sun, true));
$function$;

-- Plano (mudou o tipo de retorno: DROP + CREATE; ganhou r_conflict)
DROP FUNCTION IF EXISTS public._holiday_shift_plan(uuid, date, date);
CREATE FUNCTION public._holiday_shift_plan(p_company_id uuid, p_date date, p_today date)
 RETURNS TABLE (
   r_installment_id uuid, r_investment_id bigint, r_number integer, r_bucket text,
   r_old_due date, r_new_due date, r_old_status text, r_new_status text,
   r_amount_paid numeric, r_paid_at timestamptz,
   r_old_fine numeric, r_old_delay numeric,
   r_zero_fine boolean, r_late_auto_n integer, r_remove_late_auto boolean,
   r_conflict boolean)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c        record;
  i        record;
  v_occ    date[];
  v_prev   date;
  v_nd     date;
  v_next   date;
  v_pont   boolean;
BEGIN
  FOR c IN
    SELECT inv.id, inv.frequency AS fq, inv.include_saturday AS sat, inv.include_sunday AS sun
      FROM public.investments inv
     WHERE inv.company_id = p_company_id AND inv.status = 'active'
       AND CASE WHEN COALESCE(inv.calculation_mode, 'auto') = 'interest_only'
                THEN inv.skip_holidays IS TRUE
                ELSE inv.skip_holidays IS DISTINCT FROM false END
       AND EXISTS (SELECT 1 FROM public.loan_installments li
                    WHERE li.investment_id = inv.id AND li.due_date = p_date
                      AND li.missed_at IS NULL AND li.status <> 'paid')
     ORDER BY inv.id
  LOOP
    IF c.fq = 'daily' THEN
      -- ocupados: parcelas pagas ou com falta (nunca andam)
      SELECT COALESCE(array_agg(li.due_date), '{}'::date[]) INTO v_occ
        FROM public.loan_installments li
       WHERE li.investment_id = c.id AND (li.status = 'paid' OR li.missed_at IS NOT NULL);
      v_prev := p_date;
      FOR i IN SELECT li.* FROM public.loan_installments li
                WHERE li.investment_id = c.id AND li.missed_at IS NULL AND li.status <> 'paid'
                  AND li.due_date >= p_date
                ORDER BY li.number
      LOOP
        v_nd := public.next_collection_day(p_company_id, v_prev, true, c.sat, c.sun, v_occ);
        v_prev := v_nd;
        IF v_nd = i.due_date THEN CONTINUE; END IF;
        v_pont := v_nd >= p_today;
        r_installment_id := i.id; r_investment_id := c.id; r_number := i.number; r_bucket := 'daily';
        r_old_due := i.due_date; r_new_due := v_nd; r_old_status := i.status;
        r_new_status := CASE WHEN i.status = 'late' AND v_pont THEN 'pending' ELSE i.status END;
        r_amount_paid := i.amount_paid; r_paid_at := i.paid_at;
        r_old_fine := i.fine_amount; r_old_delay := i.interest_delay_amount;
        r_zero_fine := v_pont AND (COALESCE(i.fine_amount,0) > 0 OR COALESCE(i.interest_delay_amount,0) > 0)
                       AND COALESCE(i.amount_paid,0) <= COALESCE(i.amount_total,0) + 0.01;
        r_late_auto_n := (SELECT count(*)::int FROM public.payment_transactions pt
                           WHERE pt.installment_id = i.id AND pt.transaction_type = 'late_auto');
        r_remove_late_auto := v_pont AND r_late_auto_n > 0;
        r_conflict := false;
        RETURN NEXT;
      END LOOP;
    ELSE
      -- periodico/livre/bullet nao diario: so as parcelas em aberto de H; ocupado = toda parcela do contrato
      SELECT COALESCE(array_agg(li.due_date), '{}'::date[]) INTO v_occ
        FROM public.loan_installments li WHERE li.investment_id = c.id;
      FOR i IN SELECT li.* FROM public.loan_installments li
                WHERE li.investment_id = c.id AND li.missed_at IS NULL AND li.status <> 'paid'
                  AND li.due_date = p_date
                ORDER BY li.number
      LOOP
        v_nd := public.next_collection_day(p_company_id, p_date, false, c.sat, c.sun, v_occ);
        SELECT min(li.due_date) INTO v_next FROM public.loan_installments li
         WHERE li.investment_id = c.id AND li.number > i.number;
        r_installment_id := i.id; r_investment_id := c.id; r_number := i.number; r_bucket := 'periodic';
        r_old_due := i.due_date; r_old_status := i.status;
        r_amount_paid := i.amount_paid; r_paid_at := i.paid_at;
        r_old_fine := i.fine_amount; r_old_delay := i.interest_delay_amount;
        r_late_auto_n := (SELECT count(*)::int FROM public.payment_transactions pt
                           WHERE pt.installment_id = i.id AND pt.transaction_type = 'late_auto');
        IF v_next IS NOT NULL AND v_nd >= v_next THEN
          r_new_due := i.due_date; r_new_status := i.status;
          r_zero_fine := false; r_remove_late_auto := false; r_conflict := true;
        ELSE
          v_occ := v_occ || v_nd;
          v_pont := v_nd >= p_today;
          r_new_due := v_nd;
          r_new_status := CASE WHEN i.status = 'late' AND v_pont THEN 'pending' ELSE i.status END;
          r_zero_fine := v_pont AND (COALESCE(i.fine_amount,0) > 0 OR COALESCE(i.interest_delay_amount,0) > 0)
                         AND COALESCE(i.amount_paid,0) <= COALESCE(i.amount_total,0) + 0.01;
          r_remove_late_auto := v_pont AND r_late_auto_n > 0;
          r_conflict := false;
        END IF;
        RETURN NEXT;
      END LOOP;
    END IF;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public._holiday_shift_plan(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._holiday_shift_plan(uuid, date, date) TO service_role;

-- preview_holiday_shift (leitura)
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
  open_h AS (
    SELECT li.id, li.investment_id, i.calculation_mode, i.skip_holidays
      FROM public.loan_installments li JOIN public.investments i ON i.id = li.investment_id
     WHERE i.company_id = p_company_id AND i.status = 'active'
       AND li.due_date = p_date AND li.missed_at IS NULL AND li.status <> 'paid'
  ),
  bullet AS (SELECT * FROM open_h WHERE calculation_mode = 'interest_only' AND skip_holidays IS NOT TRUE),
  optout AS (SELECT * FROM open_h WHERE COALESCE(calculation_mode,'auto') <> 'interest_only' AND skip_holidays IS FALSE)
  SELECT jsonb_build_object(
    'company_id', p_company_id,
    'date', p_date,
    'today_sp', v_today,
    'already_confirmed', public.is_company_holiday(p_company_id, p_date),
    'contracts', (SELECT count(DISTINCT r_investment_id) FROM plan),
    'contracts_daily', (SELECT count(DISTINCT r_investment_id) FROM plan WHERE r_bucket = 'daily'),
    'contracts_periodic', (SELECT count(DISTINCT r_investment_id) FROM plan WHERE r_bucket = 'periodic'),
    'installments_to_move', (SELECT count(*) FROM plan WHERE NOT r_conflict),
    'installments_on_date', (SELECT count(*) FROM plan WHERE r_old_due = p_date AND NOT r_conflict),
    'skipped_conflict', (SELECT count(*) FROM plan WHERE r_conflict),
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
        'note', 'bullet sem pular feriado'),
    'optout_not_changed', jsonb_build_object(
        'contracts', (SELECT count(DISTINCT investment_id) FROM optout),
        'installments', (SELECT count(*) FROM optout),
        'note', 'contrato com skip_holidays=false'),
    'samples', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'investment_id', r_investment_id, 'number', r_number, 'bucket', r_bucket,
        'old_due', r_old_due, 'new_due', r_new_due, 'old_status', r_old_status, 'new_status', r_new_status))
        FROM (SELECT * FROM plan WHERE NOT r_conflict ORDER BY r_investment_id, r_number LIMIT 20) s), '[]'::jsonb)
  ) INTO v_res;
  RETURN v_res;
END;
$function$;

-- confirm_company_holiday (v57a + pula r_conflict e conta skipped_conflict)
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
  v_n_conf   integer := 0;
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
    IF r.r_conflict THEN
      v_n_conf := v_n_conf + 1;
      CONTINUE;
    END IF;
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
    'skipped_conflict', v_n_conf,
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

-- Verificacao ------------------------------------------------------------------
DO $v57a1_verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='public' AND table_name='investments' AND column_name='skip_holidays') THEN
    RAISE EXCEPTION 'v57a1: coluna skip_holidays ausente';
  END IF;
  IF has_function_privilege('authenticated', 'public._holiday_shift_plan(uuid,date,date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.preview_holiday_shift(uuid,date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.confirm_company_holiday(uuid,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'v57a1: grants indevidos';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.confirm_company_holiday(uuid,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'v57a1: authenticated sem EXECUTE em confirm';
  END IF;
END
$v57a1_verify$;
