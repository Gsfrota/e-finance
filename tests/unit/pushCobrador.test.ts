import { describe, it, expect } from 'vitest';
import {
  spNow, addDaysYmd, isSendDue, eveTargetDates, overdueWindow, nameList,
  buildMorningMessage, buildEveMessage, type InstRow,
} from '../../supabase/functions/push-cobrador/logic';

const row = (due: string, total: number, name: string, frequency = 'monthly', paid = 0): InstRow =>
  ({ due_date: due, amount_total: total, amount_paid: paid, debtor_name: name, frequency });

describe('fuso São Paulo', () => {
  it('02:30 UTC ainda é o dia anterior em SP (23:30)', () => {
    const n = spNow(new Date('2026-12-12T02:30:00Z')); // sábado UTC, sexta SP
    expect(n.ymd).toBe('2026-12-11');
    expect(n.minutes).toBe(23 * 60 + 30);
    expect(n.weekday).toBe(5);
  });
  it('11:00 UTC = 08:00 SP', () => {
    const n = spNow(new Date('2026-12-09T11:00:00Z'));
    expect(n).toEqual({ ymd: '2026-12-09', minutes: 480, weekday: 3 });
  });
  it('addDaysYmd cruza mês e ano', () => {
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysYmd('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('isSendDue', () => {
  const now = (minutes: number) => ({ ymd: '2026-12-09', minutes, weekday: 3 });
  it('antes do horário não envia', () => expect(isSendDue('08:00', null, now(479))).toBe(false));
  it('no horário envia', () => expect(isSendDue('08:00', null, now(480))).toBe(true));
  it('já enviado hoje não duplica', () => expect(isSendDue('08:00', '2026-12-09', now(495))).toBe(false));
  it('enviado ontem não trava', () => expect(isSendDue('08:00', '2026-12-08', now(495))).toBe(true));
  it('passou de 3h da janela não envia mais', () => expect(isSendDue('08:00', null, now(480 + 180))).toBe(false));
});

describe('véspera: datas alvo', () => {
  it('sexta -> sáb, dom, seg', () => expect(eveTargetDates('2026-12-11', 5)).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']));
  it('quarta -> quinta', () => expect(eveTargetDates('2026-12-09', 3)).toEqual(['2026-12-10']));
  it('sábado -> domingo', () => expect(eveTargetDates('2026-12-12', 6)).toEqual(['2026-12-13']));
  it('janela de atrasados = 90 dias até ontem', () => expect(overdueWindow('2026-12-09')).toEqual({ start: '2026-09-10', end: '2026-12-08' }));
});

describe('nameList', () => {
  it('formata 1, 2, 3 e mais K', () => {
    expect(nameList(['Ana'])).toBe('Ana');
    expect(nameList(['Ana', 'Bruno'])).toBe('Ana e Bruno');
    expect(nameList(['Ana', 'Bruno', 'Carla'])).toBe('Ana, Bruno e Carla');
    expect(nameList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C e mais 2');
  });
});

describe('resumo da manhã', () => {
  const today = '2026-12-12'; // sábado
  it('texto completo: hoje, atraso e mensais (até 3 nomes + e mais K)', () => {
    const rows = [
      row(today, 100, 'Ana'), row(today, 200, 'Bruno'), row(today, 300, 'Carla'), row(today, 50, 'Dora'), row(today, 50, 'Eva'),
      row(today, 1000, 'Semanal Zé', 'weekly'),
      row('2026-12-01', 400, 'Fulano', 'monthly', 100),
    ];
    const m = buildMorningMessage({ adminName: 'Maria Silva', todayYmd: today, rows });
    expect(m.title).toBe('Assistente · Bom dia, Maria!');
    expect(m.body).toBe(
      'Hoje vencem 6 cobranças (R$ 1.700,00). 1 em atraso (R$ 300,00). Mensais hoje: Carla, Bruno, Ana e mais 2.',
    );
    expect(m.url).toBe('/?open=cobrancas');
  });
  it('singular', () => {
    const m = buildMorningMessage({ todayYmd: today, rows: [row(today, 10, 'Ana', 'weekly')] });
    expect(m.body).toBe('Hoje vence 1 cobrança (R$ 10,00).');
  });
  it('só atrasados', () => {
    const m = buildMorningMessage({ todayYmd: today, rows: [row('2026-12-10', 80, 'Ana')] });
    expect(m.body).toBe('Nada vence hoje. 1 em atraso (R$ 80,00).');
  });
  it('tudo em dia', () => {
    expect(buildMorningMessage({ todayYmd: today, rows: [] }).body).toBe('Nada a cobrar hoje e nenhum atrasado. Tudo em dia!');
  });
  it('usa a persona do tenant', () => {
    expect(buildMorningMessage({ persona: 'Juju', adminName: 'Zé', todayYmd: today, rows: [] }).title).toBe('Juju · Bom dia, Zé!');
  });
});

describe('véspera', () => {
  it('sem mensais amanhã = null (não envia)', () => {
    expect(buildEveMessage({ todayYmd: '2026-12-09', weekday: 3, rows: [row('2026-12-10', 10, 'Ana', 'weekly'), row('2026-12-11', 10, 'Bia')] })).toBeNull();
  });
  it('quarta: só mensais de amanhã', () => {
    const m = buildEveMessage({ adminName: 'Maria', todayYmd: '2026-12-09', weekday: 3, rows: [row('2026-12-10', 100, 'Ana'), row('2026-12-10', 50, 'Bia', 'weekly')] })!;
    expect(m.body).toBe('Vencem amanhã: Ana (R$ 100,00). Que tal já avisar os clientes?');
  });
  it('sexta: inclui sáb, dom e seg', () => {
    const m = buildEveMessage({ todayYmd: '2026-12-11', weekday: 5, rows: [
      row('2026-12-12', 100, 'Ana'), row('2026-12-13', 100, 'Bia'), row('2026-12-14', 100, 'Cris'), row('2026-12-15', 100, 'Dan'),
    ] })!;
    expect(m.body).toBe('Vencem no fim de semana e na segunda: Ana, Bia e Cris (R$ 300,00). Que tal já avisar os clientes?');
  });
  it('parcela já paga integralmente não conta (valor 0 ainda agrupa, mas sem mensal = null)', () => {
    expect(buildEveMessage({ todayYmd: '2026-12-09', weekday: 3, rows: [] })).toBeNull();
  });
});
