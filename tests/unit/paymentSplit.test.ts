/**
 * services/paymentSplit.ts — "Dividir pagamento" (rateio do ledger por forma).
 *
 * Cada caso afirma números exatos e passa as linhas GERADAS pela função pura
 * pelo aggregateCashDay (o Caixa do dia real), para provar que o que o operador
 * vê por forma (Dinheiro / PIX) fecha com o que foi digitado.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  allocateWaterfall, buildSplitLedgerRows, makeLedgerRow, splitLabel, summarizeSplitReceipt, surplusCashLines,
  toCents, fromCents, validateSplit, resolvePaidReceiptInfo, buildReceiptAmountRows, surplusDestText,
  type LedgerRowSpec, type PaymentPart,
} from '@/services/paymentSplit';
import { aggregateCashDay, type CashTxRow } from '@/services/cashDay';
import { calcBreakdown } from '@/services/paymentAudit';
import type { LoanInstallment } from '@/types';

const DAY = '2026-12-10';
const AT = '2026-12-10T15:00:00.000Z';
const base = { tenant_id: 't1', investment_id: 7, installment_id: 'inst-1' };
let seq = 0;
const newId = () => 'id-' + (++seq);

const D = (reais: number): PaymentPart => ({ method: 'Dinheiro', cents: toCents(reais) });
const P = (reais: number): PaymentPart => ({ method: 'PIX', cents: toCents(reais) });

const inst = (over: Partial<LoanInstallment> = {}): LoanInstallment => ({
  id: 'inst-1', investment_id: 7, tenant_id: 't1', number: 3, due_date: '2026-12-10',
  amount_principal: 80, amount_interest: 20, amount_total: 100, amount_paid: 0,
  fine_amount: 0, interest_delay_amount: 0, status: 'pending', ...over,
} as LoanInstallment);

const toCash = (rows: LedgerRowSpec[]): CashTxRow[] =>
  rows.map(r => ({ ...r, created_at: AT, receipt_id: null }));
const caixa = (rows: LedgerRowSpec[]) => aggregateCashDay(toCash(rows), DAY);
const sumBy = (rows: LedgerRowSpec[], type: string) =>
  toCents(rows.filter(r => r.transaction_type === type).reduce((s, r) => s + r.amount, 0));

const surplusNext = (amt: number) => 'Pago com excedente de R$ ' + amt.toFixed(2) + ' → descontado da parcela #4';
const lateNotes = (amt: number) => 'Excedente R$ ' + amt.toFixed(2) + ' → parcelas atrasadas #1, #2';

describe('toCents / splitLabel / validateSplit', () => {
  it('toCents arredonda sem perder centavo de float', () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(100.01)).toBe(10001);
    expect(toCents(33.33)).toBe(3333);
    expect(toCents(NaN)).toBe(0);
  });
  it('rótulo composto tem ordem fixa, independente da ordem da tela', () => {
    expect(splitLabel(['PIX', 'Dinheiro'])).toBe('Dinheiro + PIX');
    expect(splitLabel(['Dinheiro', 'PIX'])).toBe('Dinheiro + PIX');
    expect(splitLabel(['Cartão', 'PIX'])).toBe('PIX + Cartão');
    expect(splitLabel(['PIX'])).toBe('PIX');
  });
  it('caso 9: validações com mensagem em PT-BR', () => {
    expect(validateSplit([D(75), P(75)], 15000)).toBeNull();
    expect(validateSplit([D(75), D(75)], 15000)).toMatch(/formas diferentes/);
    expect(validateSplit([D(0), P(150)], 15000)).toMatch(/pelo menos R\$ 0,01/);
    expect(validateSplit([D(150), P(0)], 15000)).toBe('A primeira parte deve ser menor que o total (R$ 150,00).');
    expect(validateSplit([D(200), P(-50)], 15000)).toMatch(/primeira parte deve ser menor que o total/);
    expect(validateSplit([D(70), P(70)], 15000)).toMatch(/soma das partes/);
    expect(validateSplit([D(100), P(50), D(1)], 15000)).toMatch(/exatamente 2/);
    expect(validateSplit([D(75), P(75)], 0)).toMatch(/maior que zero/);
    expect(validateSplit([{ method: '', cents: 100 }, P(1)], 101)).toMatch(/Escolha a forma/);
  });
});

describe('allocateWaterfall', () => {
  it('cascata: no máximo um balde atravessado pelas duas formas', () => {
    const a = allocateWaterfall([D(75), P(75)], [{ key: 'payment', cents: 10000 }, { key: 'surplus', cents: 5000 }]);
    expect(a.payment).toEqual([D(75), P(25)]);
    expect(a.surplus).toEqual([P(50)]);
  });
  it('partes que sobram (falha no meio) não geram linha', () => {
    const a = allocateWaterfall([D(75), P(75)], [{ key: 'payment', cents: 10000 }, { key: 'surplus', cents: 1000 }]);
    expect(a.surplus).toEqual([P(10)]);
  });
});

describe('buildSplitLedgerRows + Caixa do dia', () => {
  it('caso 1 — exato O=100, Dinheiro 60 + PIX 40', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(60), P(40)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
    });
    expect(r.rows.map(x => [x.transaction_type, x.payment_method, x.amount])).toEqual([
      ['payment', 'Dinheiro', 60], ['payment', 'PIX', 40],
    ]);
    expect(r.label).toBe('Dinheiro + PIX');
    const c = caixa(r.rows);
    expect(c.byMethod.dinheiro.total).toBe(60);
    expect(c.byMethod.pix.total).toBe(40);
    expect(c.total).toBe(100);
    expect(c.count).toBe(2);
  });

  it('caso 2 — parcial O=100, Dinheiro 30 + PIX 20: deferred sem forma, não conta', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(30), P(20)], newId,
      payment: { cents: 5000, breakdown: calcBreakdown(inst(), 50), notes: 'Pagamento parcial R$ 50,00 de R$ 100,00 (parcela #3)' },
      deferred: { amount: 50, notes: 'Saldo R$ 50,00 diferido → parcela #4' },
    });
    expect(r.rows.map(x => [x.transaction_type, x.payment_method, x.amount])).toEqual([
      ['payment', 'Dinheiro', 30], ['payment', 'PIX', 20], ['deferred', null, 50],
    ]);
    const c = caixa(r.rows);
    expect(c.byMethod.dinheiro.total).toBe(30);
    expect(c.byMethod.pix.total).toBe(20);
    expect(c.total).toBe(50);
  });

  it('caso 3 / exemplo-alvo — O=100, recebe 150 = Dinheiro 75 + PIX 75 (excedente next)', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(75), P(75)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 5000, notes: surplusNext },
    });
    expect(r.rows.map(x => [x.transaction_type, x.payment_method, x.amount])).toEqual([
      ['payment', 'Dinheiro', 75], ['payment', 'PIX', 25], ['surplus_applied', 'PIX', 50],
    ]);
    expect(r.rows[2].notes).toMatch(/^Pago com excedente de R\$ 50\.00/);
    const c = caixa(r.rows);
    expect(c.byMethod.dinheiro.total).toBe(75);
    expect(c.byMethod.pix.total).toBe(75);
    expect(c.total).toBe(150);
    // dinheiro aplicado às parcelas idêntico a uma baixa única de 150: soma por tipo
    expect(sumBy(r.rows, 'payment')).toBe(10000);
    expect(sumBy(r.rows, 'surplus_applied')).toBe(5000);
    // nenhuma linha contada com rótulo composto, nenhum receipt_id
    expect(r.rows.every(x => !(x.payment_method ?? '').includes('+'))).toBe(true);
    expect(r.rows.every(x => !('receipt_id' in x))).toBe(true);
  });

  it('caso 4 — sobra atravessa formas: O=100, PIX 120 + Dinheiro 30', () => {
    const r = buildSplitLedgerRows({
      base, parts: [P(120), D(30)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 5000, notes: surplusNext },
    });
    expect(r.rows.map(x => [x.transaction_type, x.payment_method, x.amount])).toEqual([
      ['payment', 'PIX', 100], ['surplus_applied', 'PIX', 20], ['surplus_applied', 'Dinheiro', 30],
    ]);
    expect(r.rows[1].notes).toMatch(/^Pago com excedente de R\$ 20\.00.* · parte PIX$/);
    expect(r.rows[2].notes).toMatch(/^Pago com excedente de R\$ 30\.00.* · parte Dinheiro$/);
    const c = caixa(r.rows);
    expect(c.byMethod.pix.total).toBe(120);
    expect(c.byMethod.dinheiro.total).toBe(30);
    expect(c.total).toBe(150);
  });

  it('caso 5 — pay_late sem sobra: Excedente P50; surplus_received 30 e 20 com rótulo PIX, fora do Caixa', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(75), P(75)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 5000, notes: lateNotes },
    });
    expect(r.surplusLabel).toBe('PIX');
    const late = [30, 20].map((v, i) => makeLedgerRow({ ...base, installment_id: 'late-' + i }, newId(), {
      transaction_type: 'surplus_received', amount: v, payment_method: r.surplusLabel,
      related_installment_id: base.installment_id, related_installment_number: 3, notes: 'Quitada com excedente da parcela #3',
    }));
    const all = [...r.rows, ...late];
    const c = caixa(all);
    expect(c.total).toBe(150);
    expect(c.byMethod.dinheiro.total).toBe(75);
    expect(c.byMethod.pix.total).toBe(75);
    expect(sumBy(all, 'surplus_applied')).toBe(5000);
    expect(sumBy(all, 'surplus_received')).toBe(5000);
  });

  it('caso 5b — pay_late com sobra misturando formas: surplus_received leva rótulo composto (não contado)', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(110), P(40)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 5000, notes: lateNotes },
    });
    // payment D100; Excedente D10 + P40
    expect(r.rows.map(x => [x.transaction_type, x.payment_method, x.amount])).toEqual([
      ['payment', 'Dinheiro', 100], ['surplus_applied', 'Dinheiro', 10], ['surplus_applied', 'PIX', 40],
    ]);
    expect(r.surplusLabel).toBe('Dinheiro + PIX');
    const c = caixa(r.rows);
    expect(c.byMethod.dinheiro.total).toBe(110);
    expect(c.byMethod.pix.total).toBe(40);
  });

  it('caso 6 — pay_late com sobra residual: "Sobra de" não é contada; Caixa = recebido', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(90), P(90)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 8000, notes: lateNotes }, // excedente 80 (atrasada 50 + sobra 30)
    });
    const sobra = makeLedgerRow(base, newId(), {
      transaction_type: 'surplus_applied', amount: 30, payment_method: r.surplusLabel,
      notes: 'Sobra de R$ 30,00 após quitar atrasadas → próxima parcela',
    });
    const c = caixa([...r.rows, sobra]);
    expect(c.total).toBe(180);
    expect(c.byMethod.dinheiro.total).toBe(90);
    expect(c.byMethod.pix.total).toBe(90);
  });

  it('caso 7 — centavos: 100,01 = Dinheiro 33,33 + PIX 66,68, sem 0,005 perdido', () => {
    const i = inst({ amount_principal: 66.67, amount_interest: 33.34, amount_total: 100.01 });
    const r = buildSplitLedgerRows({
      base, parts: [D(33.33), P(66.68)], newId,
      payment: { cents: 10001, breakdown: calcBreakdown(i, 100.01), notes: 'x' },
    });
    expect(r.rows.map(x => x.amount)).toEqual([33.33, 66.68]);
    expect(sumBy(r.rows, 'payment')).toBe(10001);
    for (const x of r.rows) {
      expect(toCents(x.principal_portion) + toCents(x.interest_portion) + toCents(x.extras_portion)).toBe(toCents(x.amount));
    }
    const totalI = calcBreakdown(i, 100.01).interest_portion;
    expect(r.rows.reduce((s, x) => s + toCents(x.interest_portion), 0)).toBe(toCents(totalI));
    expect(caixa(r.rows).total).toBe(100.01);
  });

  it('caso 7b — com multa e mora: extras rateados somam o total', () => {
    const i = inst({ fine_amount: 2, interest_delay_amount: 1.5, amount_total: 100 });
    const total = 123.5;
    const r = buildSplitLedgerRows({
      base, parts: [P(60.01), D(63.49)], newId,
      payment: { cents: toCents(total), breakdown: calcBreakdown(i, total), notes: 'x' },
    });
    const bd = calcBreakdown(i, total);
    expect(r.rows.reduce((s, x) => s + toCents(x.extras_portion), 0)).toBe(toCents(bd.extras_portion));
    expect(r.rows.reduce((s, x) => s + toCents(x.interest_portion), 0)).toBe(toCents(bd.interest_portion));
    expect(sumBy(r.rows, 'payment')).toBe(toCents(total));
  });

  it('caso 8 — I2: soma por tipo igual à linha única equivalente, em todos os cenários', () => {
    const cenarios: Array<{ parts: PaymentPart[]; pay: number; sur: number }> = [
      { parts: [D(60), P(40)], pay: 100, sur: 0 },
      { parts: [D(30), P(20)], pay: 50, sur: 0 },
      { parts: [D(75), P(75)], pay: 100, sur: 50 },
      { parts: [P(120), D(30)], pay: 100, sur: 50 },
      { parts: [D(99.99), P(0.02)], pay: 100, sur: 0.01 },
    ];
    for (const c of cenarios) {
      const single = buildSplitLedgerRows({
        base, parts: [{ method: 'PIX', cents: c.parts[0].cents + c.parts[1].cents }], newId,
        payment: { cents: toCents(c.pay), breakdown: calcBreakdown(inst(), c.pay), notes: 'n' },
        surplus: c.sur ? { cents: toCents(c.sur), notes: surplusNext } : undefined,
      });
      const split = buildSplitLedgerRows({
        base, parts: c.parts, newId,
        payment: { cents: toCents(c.pay), breakdown: calcBreakdown(inst(), c.pay), notes: 'n' },
        surplus: c.sur ? { cents: toCents(c.sur), notes: surplusNext } : undefined,
      });
      for (const t of ['payment', 'surplus_applied']) expect(sumBy(split.rows, t)).toBe(sumBy(single.rows, t));
      // I1: por forma, o Caixa fecha com a parte digitada
      const cx = caixa(split.rows);
      expect(toCents(cx.byMethod.dinheiro.total)).toBe(c.parts.find(p => p.method === 'Dinheiro')!.cents);
      expect(toCents(cx.byMethod.pix.total)).toBe(c.parts.find(p => p.method === 'PIX')!.cents);
      // I5: nenhuma linha contada com forma composta
      expect(split.rows.every(x => !(x.payment_method ?? '').includes('+'))).toBe(true);
    }
  });

  it('caso 10 — o helper com 1 forma gera o mesmo conteúdo da linha única (o caminho antigo do componente não passa por ele)', () => {
    const i = inst();
    const r = buildSplitLedgerRows({
      base, parts: [{ method: 'PIX', cents: 15000 }], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(i, 100), notes: 'Pagamento integral R$ 100,00 (parcela #3)' },
      surplus: { cents: 5000, notes: surplusNext },
    });
    expect(r.rows).toHaveLength(2);
    const legacy = calcBreakdown(i, 100);
    expect(r.rows[0]).toMatchObject({
      transaction_type: 'payment', amount: 100, payment_method: 'PIX',
      notes: 'Pagamento integral R$ 100,00 (parcela #3)',
    });
    expect(r.rows[0].principal_portion).toBeCloseTo(legacy.principal_portion, 2);
    expect(r.rows[0].interest_portion).toBeCloseTo(legacy.interest_portion, 2);
    expect(r.rows[1]).toMatchObject({ transaction_type: 'surplus_applied', amount: 50, payment_method: 'PIX', notes: surplusNext(50) });
  });

  it('todas as linhas do lote têm o mesmo conjunto de chaves (insert em lote com defaultToNull:false)', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(75), P(75)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'n' },
      surplus: { cents: 5000, notes: surplusNext },
      deferred: { amount: 1, notes: 'd' },
    });
    const keys = r.rows.map(x => Object.keys(x).sort().join(','));
    expect(new Set(keys).size).toBe(1);
  });
});

describe('summarizeSplitReceipt (histórico)', () => {
  it('baixa dividida com excedente: total e partes fecham com o recebido (150 = D75 + P75)', () => {
    const r = buildSplitLedgerRows({
      base, parts: [D(75), P(75)], newId,
      payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'n' },
      surplus: { cents: 5000, notes: surplusNext },
    });
    const s = summarizeSplitReceipt(r.rows)!;
    expect(s.totalCents).toBe(15000);
    expect(s.parts).toEqual([D(75), P(75)]);
  });
  it('baixa antiga de uma forma só devolve null (nada muda)', () => {
    expect(summarizeSplitReceipt([
      { installment_id: 'a', transaction_type: 'payment', amount: 100, payment_method: 'PIX' },
      { installment_id: 'a', transaction_type: 'surplus_applied', amount: 50, payment_method: 'PIX', notes: 'Pago com excedente de R$ 50,00 → x' },
    ])).toBeNull();
  });
  it('baixas de parcelas diferentes no mesmo minuto não viram "dividida"', () => {
    expect(summarizeSplitReceipt([
      { installment_id: 'a', transaction_type: 'payment', amount: 100, payment_method: 'PIX' },
      { installment_id: 'b', transaction_type: 'payment', amount: 100, payment_method: 'Dinheiro' },
    ])).toBeNull();
  });
});

describe('logPaymentTransactions (lote idempotente)', () => {
  const rows = buildSplitLedgerRows({
    base, parts: [D(75), P(75)], newId,
    payment: { cents: 10000, breakdown: calcBreakdown(inst(), 100), notes: 'n' },
    surplus: { cents: 5000, notes: surplusNext },
  }).rows;

  const load = async (insert: any) => {
    vi.resetModules();
    vi.doMock('@/services/supabase', () => ({ getSupabase: () => ({ from: () => ({ insert }) }) }));
    vi.doMock('../../services/supabase', () => ({ getSupabase: () => ({ from: () => ({ insert }) }) }));
    return (await import('@/services/paymentAudit')).logPaymentTransactions;
  };

  it('1 insert com todas as linhas e defaultToNull:false', async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const log = await load(insert);
    expect(await log(rows)).toEqual({ error: null });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(rows, { defaultToNull: false });
  });
  it('23505 na PK em retentativa = já gravado (sem erro, sem duplicar)', async () => {
    const insert = vi.fn()
      .mockResolvedValueOnce({ error: { message: 'timeout' } })
      .mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate key value violates unique constraint "payment_transactions_pkey"' } });
    const log = await load(insert);
    expect(await log(rows)).toEqual({ error: null });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[1][0]).toBe(rows); // mesmos ids na retentativa
  });
  it('23505 de outra constraint NÃO é sucesso: devolve o erro, nada silenciado', async () => {
    const insert = vi.fn().mockResolvedValue({ error: { code: '23505', message: 'violates unique constraint "outra"' } });
    const log = await load(insert);
    const res = await log(rows);
    expect(res.error).toMatch(/outra/);
    expect(insert).toHaveBeenCalledTimes(2);
  });
  it('caso 10b — logPaymentTransaction (caminho SEM divisão) grava o payload exato de hoje', async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    vi.resetModules();
    vi.doMock('@/services/supabase', () => ({ getSupabase: () => ({ from: (t: string) => { expect(t).toBe('payment_transactions'); return { insert }; } }) }));
    vi.doMock('../../services/supabase', () => ({ getSupabase: () => ({ from: () => ({ insert }) }) }));
    const { logPaymentTransaction } = await import('@/services/paymentAudit');
    await logPaymentTransaction({
      tenant_id: 't1', investment_id: 7, installment_id: 'inst-1', transaction_type: 'payment',
      amount: 100, principal_portion: 80, interest_portion: 20, payment_method: 'PIX', notes: 'Pagamento integral R$ 100,00 (parcela #3)',
    });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith({
      tenant_id: 't1', investment_id: 7, installment_id: 'inst-1', transaction_type: 'payment',
      amount: 100, principal_portion: 80, interest_portion: 20, extras_portion: 0,
      payment_method: 'PIX', notes: 'Pagamento integral R$ 100,00 (parcela #3)',
    });
  });

  it('exceção de rede vira erro devolvido', async () => {
    const insert = vi.fn().mockRejectedValue(new Error('Failed to fetch'));
    const log = await load(insert);
    expect((await log(rows)).error).toBe('Failed to fetch');
  });
});

describe('surplusCashLines (histórico expandido)', () => {
  const base = { investment_id: 1, installment_id: 'i1', created_at: '2026-01-01T12:00:00Z' };
  const txs = [
    { ...base, id: 'a', transaction_type: 'payment', amount: 75, payment_method: 'Dinheiro', receipt_id: null, notes: null },
    { ...base, id: 'b', transaction_type: 'payment', amount: 25, payment_method: 'PIX', receipt_id: null, notes: null },
    { ...base, id: 'c', transaction_type: 'surplus_applied', amount: 50, payment_method: 'PIX', receipt_id: null, notes: 'Pago com excedente da parcela 1' },
    { ...base, id: 'd', transaction_type: 'surplus_applied', amount: 10, payment_method: 'PIX', receipt_id: null, notes: 'Sobra de 10' },
    { ...base, id: 'e', transaction_type: 'surplus_applied', amount: 20, payment_method: 'PIX', receipt_id: 'r1', notes: 'Pago com excedente x' },
  ] as any[];
  it('só devolve a sobra que conta como caixa; linhas + sobra fecham com o total do card', () => {
    const lines = surplusCashLines(txs);
    expect(lines.map(l => [l.tx.id, l.cents, l.method])).toEqual([['c', 5000, 'PIX']]);
    expect(summarizeSplitReceipt(txs)!.totalCents).toBe(7500 + 2500 + lines[0].cents);
  });
});

describe('buildSplitLedgerRows — rateio de juros/extras nunca negativo', () => {
  const run = (a: number, b: number, I: number, E: number) => {
    const total = a + b;
    let n = 0;
    return buildSplitLedgerRows({
      base, parts: [D(a / 100), P(b / 100)], newId: () => 'x' + n++,
      payment: { cents: total, breakdown: { principal_portion: (total - I - E) / 100, interest_portion: I / 100, extras_portion: E / 100 }, notes: 'n' },
    });
  };
  const check = (a: number, b: number, I: number, E: number) => {
    const r = run(a, b, I, E);
    let sp = 0, si = 0, se = 0;
    for (const x of r.rows) {
      const p = toCents(x.principal_portion), i = toCents(x.interest_portion), e = toCents(x.extras_portion);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(e).toBeGreaterThanOrEqual(0);
      expect(p + i + e).toBe(toCents(x.amount));
      sp += p; si += i; se += e;
    }
    expect([sp, si, se]).toEqual([a + b - I - E, I, E]);
  };

  it('caso degenerado 0,01 + 0,01 com juros 0,01 e extras 0,01', () => {
    const r = run(1, 1, 1, 1);
    expect(r.rows.map(x => [x.payment_method, x.principal_portion, x.interest_portion, x.extras_portion])).toEqual([
      ['Dinheiro', 0, 0.01, 0], ['PIX', 0, 0, 0.01],
    ]);
    check(1, 1, 1, 1);
  });

  it('property: valores aleatórios em centavos (semente fixa)', () => {
    let s = 123456789;
    const rnd = (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % (n + 1); };
    for (let k = 0; k < 3000; k++) {
      const a = 1 + rnd(k % 3 === 0 ? 5 : 20000);
      const b = 1 + rnd(k % 3 === 0 ? 5 : 20000);
      const I = rnd(a + b);
      const E = rnd(a + b - I);
      check(a, b, I, E);
    }
  });
});

// Valor com mais de 2 casas: arredondar uma vez na entrada (RPC, ledger e rateio usam o mesmo valor)
describe("arredondamento unico a centavos", () => {
  it("33,335 vira 33,34 e e idempotente", () => {
    const v = fromCents(toCents(33.335));
    expect(v).toBe(33.34);
    expect(fromCents(toCents(v))).toBe(v);
    expect(fromCents(toCents(100.1))).toBe(100.1);
  });
});

describe('resolvePaidReceiptInfo (comprovante reaberto)', () => {
  let n = 0;
  const tx = (method: string | null, amount: number, type = 'payment') =>
    ({ installment_id: 'i1', transaction_type: type, amount, payment_method: method, receipt_id: null, notes: null,
       created_at: `2026-12-01T10:${String(n++).padStart(2, '0')}:00Z` });
  it('Dinheiro único (ledger) nunca vira PIX', () => {
    const r = resolvePaidReceiptInfo('Dinheiro', [tx('Dinheiro', 150)], 150);
    expect(r.label).toBe('Dinheiro');
    expect(r.parts).toEqual([]);
  });
  it('Dinheiro + PIX no ledger mostra as partes e o total', () => {
    const r = resolvePaidReceiptInfo('Dinheiro + PIX', [tx('PIX', 50), tx('Dinheiro', 100)], 150);
    expect(r.label).toBe('Dinheiro + PIX');
    expect(r.parts).toEqual([{ method: 'Dinheiro', amount: 100 }, { method: 'PIX', amount: 50 }]);
    expect(r.received).toBe(150);
    expect(r.paidBefore).toBe(0);
  });
  it('estorno e refeito: só conta depois do último estorno (caso real 440)', () => {
    const r = resolvePaidReceiptInfo('Dinheiro + PIX', [
      tx('Dinheiro', 240), tx('PIX', 200), tx(null, 440, 'reversal'), tx('Dinheiro', 140), tx('PIX', 300),
    ], 440);
    expect(r.parts).toEqual([{ method: 'Dinheiro', amount: 140 }, { method: 'PIX', amount: 300 }]);
    expect(r.received).toBe(440);
  });
  it('reversão de falta (amount 0) não zera o histórico', () => {
    const r = resolvePaidReceiptInfo('Dinheiro + PIX', [tx('Dinheiro', 100), tx(null, 0, 'reversal'), tx('PIX', 50)], 150);
    expect(r.parts).toHaveLength(2);
  });
  it('várias baixas na mesma parcela (parcial + resto, formas diferentes) somam o pago', () => {
    const r = resolvePaidReceiptInfo('Dinheiro + PIX', [tx('PIX', 200), tx('Dinheiro', 140), tx('PIX', 100)], 440);
    expect(r.parts).toEqual([{ method: 'Dinheiro', amount: 140 }, { method: 'PIX', amount: 300 }]);
  });
  it('soma divergente do amount_paid cai na forma da parcela, sem quebra', () => {
    const r = resolvePaidReceiptInfo('Dinheiro', [tx('Dinheiro', 240), tx('PIX', 200)], 330);
    expect(r).toEqual({ label: 'Dinheiro + PIX', received: 330, paidBefore: 0, parts: [] });
    expect(resolvePaidReceiptInfo(null, [tx('PIX', 990)], 330).label).toBe('PIX');
  });
  it('com sobra (surplus_applied/received) depois do estorno: sem valores por forma, forma = Dinheiro + PIX', () => {
    const r = resolvePaidReceiptInfo('PIX', [
      { ...tx('Dinheiro', 600), notes: null }, tx('PIX', 700),
      { ...tx('PIX', 100, 'surplus_applied'), notes: 'Pago com excedente de R$ 100,00 → descontado da parcela #4' },
    ], 1300);
    expect(r.parts).toEqual([]);
    expect(r.label).toBe('Dinheiro + PIX');
    expect(r.received).toBe(1300);
  });
  it('sobra recebida + Dinheiro 300 + PIX 700: forma Dinheiro + PIX, não só PIX', () => {
    const r = resolvePaidReceiptInfo('PIX', [
      tx('Dinheiro', 300), tx('PIX', 700),
      { ...tx('PIX', 100, 'surplus_applied'), notes: 'Excedente R$ 100,00 → parcelas atrasadas #2' },
    ], 1100);
    expect(r.label).toBe('Dinheiro + PIX');
    expect(r.parts).toEqual([]);
  });
  it('sobra ANTES do estorno não bloqueia a quebra do refeito', () => {
    const r = resolvePaidReceiptInfo('PIX', [
      tx('PIX', 100, 'surplus_received'), tx(null, 440, 'reversal'), tx('Dinheiro', 140), tx('PIX', 300),
    ], 440);
    expect(r.parts).toHaveLength(2);
  });
  it('sem ledger usa a forma da parcela; sem nada, "Não informado"', () => {
    expect(resolvePaidReceiptInfo('Dinheiro + PIX', [], 150).label).toBe('Dinheiro + PIX');
    expect(resolvePaidReceiptInfo('Cartão', [], 10).label).toBe('Cartão');
    expect(resolvePaidReceiptInfo(null, [], 10).label).toBe('Não informado');
    expect(resolvePaidReceiptInfo('  ', [tx(null, 10)], 10).label).toBe('Não informado');
  });
});

describe('buildReceiptAmountRows / surplusDestText (recibo imediato fecha a conta)', () => {
  const fmt = (n: number) => 'R$ ' + n.toFixed(2).replace('.', ',');
  it('baixa dividida com sobra: 1.200 com 100 pagos, recebido 1.300 (Dinheiro 600 + PIX 700), sobra para #4', () => {
    const rows = buildReceiptAmountRows({
      received: 1300, applied: 1100, surplus: 100, surplusDest: surplusDestText('next', { nextNumber: 4 }),
      paidBefore: 100, parts: [{ method: 'Dinheiro', amount: 600 }, { method: 'PIX', amount: 700 }], fmt,
    });
    expect(rows).toEqual([
      { label: 'Recebido nesta baixa', value: 'R$ 1300,00 (Dinheiro R$ 600,00 + PIX R$ 700,00)' },
      { label: 'Aplicado nesta parcela', value: 'R$ 1100,00' },
      { label: 'Sobra', value: 'R$ 100,00 → parcela nº 4' },
      { label: 'Pago anteriormente', value: 'R$ 100,00' },
      { label: 'Total pago na parcela', value: 'R$ 1200,00' },
    ]);
  });
  it('não-split com sobra e sem pago anterior: total = aplicado', () => {
    const rows = buildReceiptAmountRows({ received: 1100, applied: 1000, surplus: 100, surplusDest: 'distribuída em 3 parcelas', paidBefore: 0, fmt });
    expect(rows.map(r => r.label)).toEqual(['Recebido nesta baixa', 'Aplicado nesta parcela', 'Sobra', 'Total pago na parcela']);
    expect(rows[3].value).toBe('R$ 1000,00');
  });
  it('sem sobra e sem pago anterior: só o recebido', () => {
    expect(buildReceiptAmountRows({ received: 150, fmt })).toEqual([{ label: 'Recebido nesta baixa', value: 'R$ 150,00' }]);
  });
  it('destinos da sobra', () => {
    expect(surplusDestText('last', { lastNumber: 12 })).toBe('parcela nº 12');
    expect(surplusDestText('spread', { spreadCount: 3 })).toBe('distribuída em 3 parcelas');
    expect(surplusDestText('pay_late', { lateNumbers: [2, 3] })).toBe('parcelas atrasadas nº 2, 3');
    expect(surplusDestText('pay_late', { lateNumbers: [2], residual: 'próxima parcela' })).toBe('parcelas atrasadas nº 2 e próxima parcela');
  });
});
