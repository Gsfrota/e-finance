-- ============================================================================
-- v57b_dryrun_tests.sql  -  PARA O GERENTE rodar em dry-run (Management API / psql).
-- Uso: enviar, em UMA unica requisicao, o conteudo de
--   context/migration_v57b_feriados_cidade.sql  seguido deste arquivo.
-- Tudo roda numa transacao implicita e termina em RAISE EXCEPTION, entao NADA persiste
-- (a requisicao devolve erro com o relatorio 'V57B_DRYRUN_OK ...'). Se aparecer outro
-- erro, e falha real. Roda como service/postgres (guards v55 deixam passar backend de confianca).
-- Usa a 1a empresa existente: altera city/state e faz confirm + revert de um feriado de teste
-- (confirm_company_holiday DESLOCA parcelas de verdade dentro da transacao; tudo some no rollback).
-- ============================================================================
DO $dry$
DECLARE
  v_company uuid;
  r jsonb; n_total int; n_city int; n_optional int; v_hid uuid; r2 jsonb; r3 jsonb; rep text := '';
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  SELECT id INTO v_company FROM public.companies ORDER BY created_at LIMIT 1;
  IF v_company IS NULL THEN RAISE EXCEPTION 'sem empresa para testar'; END IF;

  -- T1 seed
  SELECT count(*), count(*) FILTER (WHERE scope='city'), count(*) FILTER (WHERE kind='optional')
    INTO n_total, n_city, n_optional FROM public.holiday_calendar;
  IF n_total <> 32 OR n_city <> 4 OR n_optional <> 6 THEN
    RAISE EXCEPTION 'T1 seed inesperado: total %, city %, optional %', n_total, n_city, n_optional;
  END IF;
  rep := rep || format('T1 ok (total %s, municipais %s, optional %s); ', n_total, n_city, n_optional);

  -- T2 idempotencia: reexecutar o seed nao duplica
  INSERT INTO public.holiday_calendar (scope, uf, city, holiday_date, name, kind, source)
    SELECT scope, uf, city, holiday_date, name, kind, source FROM public.holiday_calendar ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.holiday_calendar) <> 32 THEN RAISE EXCEPTION 'T2 duplicou seed'; END IF;
  rep := rep || 'T2 ok; ';

  -- T3 normalizacao
  IF public._norm_text('  PAU dos  FERROS ') <> 'pau dos ferros' OR public._norm_text(U&'S\00E3o Gon\00E7alo') <> 'sao goncalo' THEN
    RAISE EXCEPTION 'T3 _norm_text falhou: %', public._norm_text(U&'S\00E3o Gon\00E7alo');
  END IF;
  rep := rep || 'T3 ok; ';

  -- T4 empresa SEM cidade: so nacionais (nada estadual/municipal)
  UPDATE public.companies SET city = NULL, state = NULL WHERE id = v_company;
  r := public.upcoming_company_holidays(v_company, 400);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e WHERE e->>'scope' IN ('state','city')) THEN
    RAISE EXCEPTION 'T4 vazou calendario estadual/municipal para empresa sem cidade';
  END IF;
  rep := rep || format('T4 ok (%s itens so nacionais); ', jsonb_array_length(r->'items'));

  -- T5 Pau dos Ferros/RN (com variacao de caixa/acento): ve 03/10 (estadual) e 08/12 (municipal)
  UPDATE public.companies SET city = 'PAU DOS FERROS', state = 'RN' WHERE id = v_company;
  r := public.upcoming_company_holidays(v_company, 400);
  IF v_today <= DATE '2027-10-03' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e WHERE e->>'scope'='state' AND e->>'date'='2027-10-03') THEN
    RAISE EXCEPTION 'T5 faltou estadual 2027-10-03';
  END IF;
  IF v_today <= DATE '2027-12-08' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e WHERE e->>'scope'='city' AND e->>'date'='2027-12-08') THEN
    RAISE EXCEPTION 'T5 faltou municipal 2027-12-08';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(r->'items') e WHERE e->>'status' = 'confirmed')
     <> (SELECT count(*) FROM public.company_holidays ch WHERE ch.company_id = v_company AND ch.status = 'confirmed' AND ch.holiday_date BETWEEN v_today AND v_today + 400) THEN
    RAISE EXCEPTION 'T5 status confirmed nao bate com company_holidays';
  END IF;
  rep := rep || format('T5 ok (%s itens, confirmed bate com company_holidays); ', jsonb_array_length(r->'items'));

  -- T6 outra cidade do RN nao ve o municipal de Pau dos Ferros
  UPDATE public.companies SET city = 'Mossoro', state = 'RN' WHERE id = v_company;
  r := public.upcoming_company_holidays(v_company, 400);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e WHERE e->>'scope'='city') THEN
    RAISE EXCEPTION 'T6 municipal de outra cidade apareceu';
  END IF;
  rep := rep || 'T6 ok; ';

  -- T7 confirmar um dia (feriado manual futuro) muda o status para 'confirmed' e aparece em list_company_holidays
  UPDATE public.companies SET city = 'Pau dos Ferros', state = 'RN' WHERE id = v_company;
  r2 := public.confirm_company_holiday(v_company, v_today + 3, 'Teste dry-run');
  v_hid := (r2->>'holiday_id')::uuid;
  r := public.upcoming_company_holidays(v_company, 10);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') e WHERE e->>'date' = (v_today + 3)::text AND e->>'status' = 'confirmed' AND e->>'holiday_id' = v_hid::text) THEN
    RAISE EXCEPTION 'T7 confirmado nao apareceu como confirmed: %', r;
  END IF;
  r3 := public.list_company_holidays(v_company);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r3) e WHERE e->>'id' = v_hid::text) THEN
    RAISE EXCEPTION 'T7 list_company_holidays nao trouxe o confirmado';
  END IF;
  PERFORM public.revert_company_holiday(v_hid);
  IF jsonb_array_length(public.list_company_holidays(v_company)) <> 0
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.list_company_holidays(v_company)) e WHERE e->>'id' = v_hid::text) THEN
    RAISE EXCEPTION 'T7 revertido ainda listado';
  END IF;
  rep := rep || 'T7 ok; ';

  -- T8 set_investment_skip_holidays
  PERFORM public.set_investment_skip_holidays(i.id, true) FROM (SELECT id FROM public.investments LIMIT 1) i;
  IF EXISTS (SELECT 1 FROM public.investments WHERE skip_holidays IS TRUE) = false AND EXISTS (SELECT 1 FROM public.investments) THEN
    RAISE EXCEPTION 'T8 skip_holidays nao gravado';
  END IF;
  BEGIN
    PERFORM public.set_investment_skip_holidays(-1, true);
    RAISE EXCEPTION 'T8 aceitou contrato inexistente';
  EXCEPTION WHEN SQLSTATE '22023' THEN rep := rep || 'T8 ok; ';
  END;

  -- T9 empresa inexistente
  BEGIN
    PERFORM public.upcoming_company_holidays('00000000-0000-0000-0000-000000000000', 10);
    RAISE EXCEPTION 'T9 aceitou empresa inexistente';
  EXCEPTION WHEN SQLSTATE '22023' THEN rep := rep || 'T9 ok; ';
  END;

  -- T10 anon sem acesso
  IF has_function_privilege('anon', 'public.upcoming_company_holidays(uuid, integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_company_holidays(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_investment_skip_holidays(bigint, boolean)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.holiday_calendar', 'SELECT')
     OR has_table_privilege('authenticated', 'public.holiday_calendar', 'SELECT') THEN
    RAISE EXCEPTION 'T10 privilegio indevido';
  END IF;
  rep := rep || 'T10 ok';

  RAISE EXCEPTION 'V57B_DRYRUN_OK (rollback proposital): %', rep;
END
$dry$;
