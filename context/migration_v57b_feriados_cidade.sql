-- ============================================================================
-- migration_v57b_feriados_cidade.sql
-- Feriados por cidade da empresa: sugestoes do calendario + confirmacao pelo admin.
-- STATUS: ESCRITA, NAO APLICADA. Aplicar exige acordo explicito do Guilherme
-- (gate de banco) e deve ser em UTF-8 (os literais acentuados usam U&'...' com
-- escapes, entao o arquivo e seguro mesmo por canal nao-UTF-8).
-- Pre-requisitos ja em producao: v55 (assert_admin_or_service, assert_tenant_is_mine),
-- v57a/v57a1 (company_holidays, _holiday_guard_company, skip_holidays).
--
-- DESVIO DO CARTAO (item 2): ver a secao 'DECISAO sobre p_skip_holidays' abaixo (RPC auxiliar
-- em vez de parametro nativo). O gerente decide se quer o parametro nativo.
--
--  1. companies.city / companies.state (UF)         (colunas novas, NULL = sem cidade)
--  2. holiday_calendar                               (sugestoes; RLS ligada, ZERO policies)
--     Seed: nacionais 2026-2027 (Carnaval e Corpus Christi como 'optional'),
--     RN estadual (03/10), Pau dos Ferros (08/12 e 04/09). NADA vira feriado
--     confirmado sozinho: o admin confirma via confirm_company_holiday (v57a).
--  3. RPCs  upcoming_company_holidays(company, days) -> jsonb  (sugestoes + status)
--           list_company_holidays(company)           -> jsonb  (confirmados, p/ "Desfazer")
--           set_investment_skip_holidays(inv, bool)  -> void   (grava investments.skip_holidays)
--     Guards v55 + tenant da empresa; REVOKE de PUBLIC/anon.
--
-- DECISAO sobre p_skip_holidays nas RPCs de criacao (item 2 do cartao):
--  NAO alterei create_investment_validated / create_legacy_investment. O corpo
--  vigente de create_investment_validated em producao = v49 + injecao textual de
--  guard da v55 (nao ha migration com a definicao final, e nao tenho acesso de
--  leitura ao banco). Copiar e reescrever o corpo as cegas arrisca regredir regra
--  de dinheiro. Em vez disso, o front chama set_investment_skip_holidays logo apos
--  criar o contrato (id devolvido pela RPC). Se essa chamada falhar o contrato fica
--  com skip_holidays NULL = padrao (nao-bullet pula, bullet nao pula), seguro.
--  Se o gerente preferir parametro nativo, ver secao "OPCIONAL" no fim.
--
-- Idempotente. Rollback: secao final.
-- ============================================================================

-- 1. Cidade / UF da empresa ----------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS city  text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS state char(2);
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_state_chk;
ALTER TABLE public.companies ADD CONSTRAINT companies_state_chk
  CHECK (state IS NULL OR state ~ '^[A-Z]{2}$');
COMMENT ON COLUMN public.companies.city  IS 'Cidade da empresa (texto livre, comparado sem acento/caixa) - chave do calendario municipal de feriados.';
COMMENT ON COLUMN public.companies.state IS 'UF da empresa (2 letras maiusculas) - chave do calendario estadual de feriados.';

-- 2. Calendario de sugestoes ---------------------------------------------------
CREATE OR REPLACE FUNCTION public._norm_text(t text)
 RETURNS text LANGUAGE sql IMMUTABLE
AS $fn$
  SELECT lower(btrim(regexp_replace(
    translate(COALESCE(t, ''), U&'\00C1\00C0\00C2\00C3\00C4\00C9\00C8\00CA\00CB\00CD\00CC\00CE\00CF\00D3\00D2\00D4\00D5\00D6\00DA\00D9\00DB\00DC\00C7\00E1\00E0\00E2\00E3\00E4\00E9\00E8\00EA\00EB\00ED\00EC\00EE\00EF\00F3\00F2\00F4\00F5\00F6\00FA\00F9\00FB\00FC\00E7', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'),
    '\s+', ' ', 'g')));
$fn$;

CREATE TABLE IF NOT EXISTS public.holiday_calendar (
  id           bigserial PRIMARY KEY,
  scope        text NOT NULL CHECK (scope IN ('national', 'state', 'city')),
  uf           char(2),
  city         text,
  holiday_date date NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'holiday' CHECK (kind IN ('holiday', 'optional')),
  source       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'national' AND uf IS NULL AND city IS NULL)
      OR (scope = 'state'    AND uf IS NOT NULL AND city IS NULL)
      OR (scope = 'city'     AND uf IS NOT NULL AND city IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_holiday_calendar
  ON public.holiday_calendar (scope, COALESCE(uf, ''), COALESCE(city, ''), holiday_date, name);
CREATE INDEX IF NOT EXISTS idx_holiday_calendar_date ON public.holiday_calendar (holiday_date);

ALTER TABLE public.holiday_calendar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.holiday_calendar FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.holiday_calendar_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.holiday_calendar TO service_role;
GRANT ALL ON SEQUENCE public.holiday_calendar_id_seq TO service_role;

-- Seed 2026-2027. kind 'optional' = aparece na lista como sugestao, nunca e
-- tratado como feriado de verdade sem confirmacao do admin (Carnaval, Corpus Christi).
INSERT INTO public.holiday_calendar (scope, uf, city, holiday_date, name, kind, source) VALUES
  ('national', NULL, NULL, DATE '2026-01-01', U&'Confraterniza\00E7\00E3o Universal', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2026-02-16', 'Carnaval (segunda)', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('national', NULL, NULL, DATE '2026-02-17', U&'Carnaval (ter\00E7a)', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('national', NULL, NULL, DATE '2026-04-03', U&'Sexta-feira da Paix\00E3o', 'holiday', 'Lei 9.093/1995 art. 2 (Sexta-feira da Paixao) e Lei Mun. Pau dos Ferros 864/2001'),
  ('national', NULL, NULL, DATE '2026-04-21', 'Tiradentes', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2026-05-01', 'Dia do Trabalho', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2026-06-04', 'Corpus Christi', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('city', 'RN', 'Pau dos Ferros', DATE '2026-09-04', U&'Anivers\00E1rio de Pau dos Ferros', 'holiday', 'Lei Municipal Pau dos Ferros 1.317/2012, ementa oficial (camarapaudosferros.rn.gov.br/leis/419). Pode ser transferido por decreto: conferir com a prefeitura'),
  ('national', NULL, NULL, DATE '2026-09-07', U&'Independ\00EAncia do Brasil', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('state', 'RN', NULL, DATE '2026-10-03', U&'M\00E1rtires de Cunha\00FA e Urua\00E7u', 'holiday', 'Lei Estadual RN 8.913/2006 (03/10 feriado estadual); Decreto RN 35.209/2025'),
  ('national', NULL, NULL, DATE '2026-10-12', 'Nossa Senhora Aparecida', 'holiday', 'Lei 6.802/1980 - planalto.gov.br/ccivil_03/leis/l6802.htm'),
  ('national', NULL, NULL, DATE '2026-11-02', 'Finados', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2026-11-15', U&'Proclama\00E7\00E3o da Rep\00FAblica', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2026-11-20', U&'Consci\00EAncia Negra', 'holiday', 'Lei 14.759/2023 - planalto.gov.br/ccivil_03/_ato2023-2026/2023/lei/l14759.htm'),
  ('city', 'RN', 'Pau dos Ferros', DATE '2026-12-08', U&'Nossa Senhora da Concei\00E7\00E3o', 'holiday', 'Lei Municipal Pau dos Ferros 864/2001 (camarapaudosferros.rn.gov.br/leis/654)'),
  ('national', NULL, NULL, DATE '2026-12-25', 'Natal', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-01-01', U&'Confraterniza\00E7\00E3o Universal', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-02-08', 'Carnaval (segunda)', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('national', NULL, NULL, DATE '2027-02-09', U&'Carnaval (ter\00E7a)', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('national', NULL, NULL, DATE '2027-03-26', U&'Sexta-feira da Paix\00E3o', 'holiday', 'Lei 9.093/1995 art. 2 (Sexta-feira da Paixao) e Lei Mun. Pau dos Ferros 864/2001'),
  ('national', NULL, NULL, DATE '2027-04-21', 'Tiradentes', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-05-01', 'Dia do Trabalho', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-05-27', 'Corpus Christi', 'optional', 'Ponto facultativo federal (portaria anual do MGI). Data de Pascoa calculada. Conferir portaria do ano'),
  ('city', 'RN', 'Pau dos Ferros', DATE '2027-09-04', U&'Anivers\00E1rio de Pau dos Ferros', 'holiday', 'Lei Municipal Pau dos Ferros 1.317/2012, ementa oficial (camarapaudosferros.rn.gov.br/leis/419). Pode ser transferido por decreto: conferir com a prefeitura'),
  ('national', NULL, NULL, DATE '2027-09-07', U&'Independ\00EAncia do Brasil', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('state', 'RN', NULL, DATE '2027-10-03', U&'M\00E1rtires de Cunha\00FA e Urua\00E7u', 'holiday', 'Lei Estadual RN 8.913/2006 (03/10 feriado estadual); Decreto RN 35.209/2025'),
  ('national', NULL, NULL, DATE '2027-10-12', 'Nossa Senhora Aparecida', 'holiday', 'Lei 6.802/1980 - planalto.gov.br/ccivil_03/leis/l6802.htm'),
  ('national', NULL, NULL, DATE '2027-11-02', 'Finados', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-11-15', U&'Proclama\00E7\00E3o da Rep\00FAblica', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm'),
  ('national', NULL, NULL, DATE '2027-11-20', U&'Consci\00EAncia Negra', 'holiday', 'Lei 14.759/2023 - planalto.gov.br/ccivil_03/_ato2023-2026/2023/lei/l14759.htm'),
  ('city', 'RN', 'Pau dos Ferros', DATE '2027-12-08', U&'Nossa Senhora da Concei\00E7\00E3o', 'holiday', 'Lei Municipal Pau dos Ferros 864/2001 (camarapaudosferros.rn.gov.br/leis/654)'),
  ('national', NULL, NULL, DATE '2027-12-25', 'Natal', 'holiday', 'Lei 662/1949 (red. Lei 10.607/2002) - planalto.gov.br/ccivil_03/leis/2002/l10607.htm')
ON CONFLICT DO NOTHING;

-- 3a. upcoming_company_holidays -------------------------------------------------
CREATE OR REPLACE FUNCTION public.upcoming_company_holidays(p_company_id uuid, p_days integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_tenant uuid;
  v_today  date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_end    date;
  v_city   text;
  v_uf     text;
  v_items  jsonb;
BEGIN
  v_tenant := public._holiday_guard_company(p_company_id);
  p_days := LEAST(GREATEST(COALESCE(p_days, 60), 1), 400);
  v_end := v_today + p_days;

  SELECT NULLIF(btrim(c.city), ''), upper(NULLIF(btrim(c.state), ''))
    INTO v_city, v_uf
    FROM public.companies c WHERE c.id = p_company_id;

  WITH cal AS (
    SELECT hc.holiday_date, hc.name, hc.kind, hc.scope, hc.source
      FROM public.holiday_calendar hc
     WHERE hc.holiday_date BETWEEN v_today AND v_end
       AND (hc.scope = 'national'
         OR (hc.scope = 'state' AND v_uf IS NOT NULL AND hc.uf = v_uf)
         OR (hc.scope = 'city'  AND v_uf IS NOT NULL AND v_city IS NOT NULL
             AND hc.uf = v_uf AND public._norm_text(hc.city) = public._norm_text(v_city)))
  ),
  conf AS (
    SELECT ch.id, ch.holiday_date, ch.name
      FROM public.company_holidays ch
     WHERE ch.company_id = p_company_id AND ch.status = 'confirmed'
       AND ch.holiday_date BETWEEN v_today AND v_end
  ),
  allr AS (
    SELECT cal.holiday_date, cal.name, cal.kind, cal.scope, cal.source FROM cal
    UNION ALL
    SELECT c.holiday_date, c.name, 'holiday'::text, 'manual'::text, NULL::text
      FROM conf c WHERE NOT EXISTS (SELECT 1 FROM cal WHERE cal.holiday_date = c.holiday_date)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'date', a.holiday_date,
           'weekday', EXTRACT(DOW FROM a.holiday_date)::int,
           'name', a.name,
           'kind', a.kind,
           'scope', a.scope,
           'source', a.source,
           'status', CASE WHEN c.id IS NULL THEN 'suggested' ELSE 'confirmed' END,
           'holiday_id', c.id
         ) ORDER BY a.holiday_date, a.name), '[]'::jsonb)
    INTO v_items
    FROM allr a LEFT JOIN conf c ON c.holiday_date = a.holiday_date;

  RETURN jsonb_build_object(
    'company_id', p_company_id,
    'city', v_city,
    'state', v_uf,
    'today_sp', v_today,
    'items', v_items);
END;
$function$;

-- 3b. list_company_holidays (confirmados, para "Desfazer") -----------------------
CREATE OR REPLACE FUNCTION public.list_company_holidays(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM public._holiday_guard_company(p_company_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', x.id, 'date', x.holiday_date, 'name', x.name,
           'decided_at', x.decided_at, 'summary', x.shift_summary
         ) ORDER BY x.holiday_date DESC), '[]'::jsonb)
    INTO v_res
    FROM (SELECT ch.id, ch.holiday_date, ch.name, ch.decided_at, ch.shift_summary
            FROM public.company_holidays ch
           WHERE ch.company_id = p_company_id AND ch.status = 'confirmed'
           ORDER BY ch.holiday_date DESC LIMIT 100) x;
  RETURN v_res;
END;
$function$;

-- 3c. set_investment_skip_holidays ---------------------------------------------
CREATE OR REPLACE FUNCTION public.set_investment_skip_holidays(p_investment_id bigint, p_skip boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  PERFORM public.assert_admin_or_service();
  SELECT i.tenant_id INTO v_tenant FROM public.investments i WHERE i.id = p_investment_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Contrato nao encontrado.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.assert_tenant_is_mine(v_tenant);
  IF NOT public.is_trusted_backend_caller() AND v_tenant IS DISTINCT FROM public.get_tenant_id_safe() THEN
    RAISE EXCEPTION 'Contrato nao pertence ao seu tenant.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.investments SET skip_holidays = p_skip WHERE id = p_investment_id;
END;
$function$;

-- 4. Grants ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.upcoming_company_holidays(uuid, integer)  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_company_holidays(uuid)               FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_investment_skip_holidays(bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upcoming_company_holidays(uuid, integer)  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_company_holidays(uuid)               TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_investment_skip_holidays(bigint, boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public._norm_text(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._norm_text(text) TO authenticated, service_role;

-- 5. Verificacao ----------------------------------------------------------------
DO $v57b_check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='public' AND table_name='companies' AND column_name IN ('city')) THEN
    RAISE EXCEPTION 'v57b: companies.city ausente';
  END IF;
  IF (SELECT count(*) FROM public.holiday_calendar) < 30 THEN
    RAISE EXCEPTION 'v57b: seed do calendario incompleto';
  END IF;
  IF has_function_privilege('anon', 'public.upcoming_company_holidays(uuid, integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_company_holidays(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_investment_skip_holidays(bigint, boolean)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.holiday_calendar', 'SELECT') THEN
    RAISE EXCEPTION 'v57b: anon nao deveria ter acesso';
  END IF;
END
$v57b_check$;

-- OPCIONAL (nao incluido): parametro nativo p_skip_holidays boolean DEFAULT NULL em
-- create_investment_validated / create_legacy_investment exige DROP+CREATE com a
-- assinatura nova (senao vira overload - licao da v37), regravar o corpo vigente e
-- refazer REVOKE/GRANT. Fazer so depois de ler pg_get_functiondef de producao.

-- ROLLBACK (manual):
-- DROP FUNCTION IF EXISTS public.set_investment_skip_holidays(bigint, boolean);
-- DROP FUNCTION IF EXISTS public.list_company_holidays(uuid);
-- DROP FUNCTION IF EXISTS public.upcoming_company_holidays(uuid, integer);
-- DROP TABLE IF EXISTS public.holiday_calendar;
-- DROP FUNCTION IF EXISTS public._norm_text(text);
-- ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_state_chk;
-- ALTER TABLE public.companies DROP COLUMN IF EXISTS state, DROP COLUMN IF EXISTS city;
