import { describe, it, expect } from 'vitest';
import {
  defaultSkipHolidays, effectiveSkipHolidays, formatYmd, previewLines, normalizeUf, saveSkipHolidays, scopeLabel,
} from '../../utils/holidays';
import { buildHolidayEveMessage, type HolidayItem } from '../../supabase/functions/push-cobrador/logic';

describe('Pular feriado: padrão por tipo de contrato', () => {
  it('não-bullet marcado, bullet desmarcado', () => {
    expect(defaultSkipHolidays(false)).toBe(true);
    expect(defaultSkipHolidays(true)).toBe(false);
  });
  it('escolha explícita vence o padrão, inclusive false em não-bullet e true em bullet', () => {
    expect(effectiveSkipHolidays(null, false)).toBe(true);
    expect(effectiveSkipHolidays(null, true)).toBe(false);
    expect(effectiveSkipHolidays(false, false)).toBe(false);
    expect(effectiveSkipHolidays(true, true)).toBe(true);
  });
});

describe('saveSkipHolidays', () => {
  it('chama a RPC com o id numérico', async () => {
    const calls: any[] = [];
    const sb = { rpc: async (fn: string, args: any) => { calls.push([fn, args]); return { error: null }; } };
    expect(await saveSkipHolidays(sb, '42', false)).toBe(true);
    expect(calls).toEqual([['set_investment_skip_holidays', { p_investment_id: 42, p_skip: false }]]);
  });
  it('erro da RPC ou id inválido vira false, sem lançar', async () => {
    expect(await saveSkipHolidays({ rpc: async () => ({ error: { message: 'x' } }) }, 1, true)).toBe(false);
    expect(await saveSkipHolidays({ rpc: async () => { throw new Error('rede'); } }, 1, true)).toBe(false);
    expect(await saveSkipHolidays({ rpc: async () => ({ error: null }) }, undefined, true)).toBe(false);
    expect(await saveSkipHolidays(null, 1, true)).toBe(false);
  });
});

describe('textos', () => {
  it('formata datas e UF', () => {
    expect(formatYmd('2026-12-08')).toBe('08/12/2026');
    expect(normalizeUf('r1n2x')).toBe('RN');
    expect(scopeLabel('city')).toBe('Municipal');
  });
  it('preview com parcelas, bullet e conflito', () => {
    const l = previewLines({ contracts: 17, installments_to_move: 169, bullet_not_changed: { contracts: 1, installments: 2 }, skipped_conflict: 1 });
    expect(l[0]).toBe('169 parcelas em 17 contratos vão para o próximo dia de cobrança.');
    expect(l.some((x) => x.includes('2 parcelas de contratos bullet não mudam'))).toBe(true);
    expect(l.some((x) => x.includes('1 parcela fica como está'))).toBe(true);
    expect(l[l.length - 1]).toContain('Nenhuma falta é registrada');
  });
  it('preview singular e vazio', () => {
    expect(previewLines({ contracts: 1, installments_to_move: 1 })[0]).toBe('1 parcela em 1 contrato vai para o próximo dia de cobrança.');
    expect(previewLines({ contracts: 0, installments_to_move: 0 })[0]).toContain('Nenhuma parcela em aberto');
  });
});

describe('push: véspera de feriado não confirmado', () => {
  const h = (date: string, name: string, status = 'suggested', kind = 'holiday'): HolidayItem => ({ date, name, status, kind });
  it('amanhã é feriado sugerido: avisa e abre a aba Feriados', () => {
    const m = buildHolidayEveMessage({ adminName: 'Ana Souza', persona: 'Lia', todayYmd: '2026-12-07', weekday: 1, items: [h('2026-12-08', 'Nossa Senhora da Conceição')] });
    expect(m).not.toBeNull();
    expect(m!.body).toBe('Amanhã é feriado (Nossa Senhora da Conceição). Quer pular as cobranças? Toque para confirmar');
    expect(m!.url).toBe('/?open=feriados');
    expect(m!.tag).toBe('cobrador-feriado');
    expect(m!.title).toContain('Ana');
  });
  it('já confirmado, facultativo ou fora da véspera: não avisa', () => {
    const base = { todayYmd: '2026-12-07', weekday: 1 };
    expect(buildHolidayEveMessage({ ...base, items: [h('2026-12-08', 'X', 'confirmed')] })).toBeNull();
    expect(buildHolidayEveMessage({ ...base, items: [h('2026-12-08', 'Carnaval', 'suggested', 'optional')] })).toBeNull();
    expect(buildHolidayEveMessage({ ...base, items: [h('2026-12-09', 'X')] })).toBeNull();
    expect(buildHolidayEveMessage({ ...base, items: [] })).toBeNull();
  });
  it('multi-empresa: uma confirmou, outra não -> ainda avisa; todas confirmaram -> não avisa', () => {
    const base = { todayYmd: '2026-12-07', weekday: 1 };
    expect(buildHolidayEveMessage({ ...base, items: [h('2026-12-08', 'X', 'confirmed'), h('2026-12-08', 'X', 'suggested')] })).not.toBeNull();
    expect(buildHolidayEveMessage({ ...base, items: [h('2026-12-08', 'X', 'confirmed'), h('2026-12-08', 'X', 'confirmed')] })).toBeNull();
  });
  it('sexta cobre a segunda e nomeia o dia', () => {
    const m = buildHolidayEveMessage({ todayYmd: '2026-12-11', weekday: 5, items: [h('2026-12-14', 'Feriado Y')] });
    expect(m!.body).toBe('segunda (14/12) é feriado (Feriado Y). Quer pular as cobranças? Toque para confirmar');
  });
  it('vários e duplicados (empresas diferentes) saem uma vez', () => {
    const m = buildHolidayEveMessage({ todayYmd: '2026-12-11', weekday: 5, items: [h('2026-12-12', 'A'), h('2026-12-12', 'A'), h('2026-12-14', 'B')] });
    expect(m!.body).toBe('Feriados chegando: A (12/12), B (14/12). Quer pular as cobranças? Toque para confirmar');
  });
});
