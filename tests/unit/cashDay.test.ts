import { describe, expect, it } from 'vitest';
import { aggregateCashDay, dayWindowUTC, isCashIn, isSurplusCash, methodKey, type CashTxRow } from '@/services/cashDay';

const row = (o: Partial<CashTxRow>): CashTxRow => ({
  id: Math.random().toString(36).slice(2), investment_id: 1, installment_id: 'i1',
  transaction_type: 'payment', amount: 100, payment_method: 'PIX', receipt_id: 'r1',
  created_at: '2026-12-09T15:00:00Z', ...o,
});

describe('cashDay', () => {
  it('separa por forma e soma total', () => {
    const s = aggregateCashDay([
      row({ amount: 100, payment_method: 'PIX' }),
      row({ amount: 50.5, payment_method: 'Dinheiro' }),
      row({ amount: 20, payment_method: 'Dinheiro' }),
      row({ amount: 30, payment_method: 'Cartão' }),
      row({ amount: 5, payment_method: null }),
    ], '2026-12-09');
    expect(s.byMethod.pix).toEqual({ total: 100, count: 1 });
    expect(s.byMethod.dinheiro).toEqual({ total: 70.5, count: 2 });
    expect(s.byMethod.outros).toEqual({ total: 30, count: 1 });
    expect(s.byMethod.naoInformado).toEqual({ total: 5, count: 1 });
    expect(s.total).toBe(205.5);
    expect(s.count).toBe(5);
  });

  it('usa o dia de São Paulo (fronteira 03:00 UTC)', () => {
    const rows = [
      row({ amount: 10, created_at: '2026-12-10T02:59:00Z' }), // 23:59 do dia 09 em SP
      row({ amount: 20, created_at: '2026-12-10T03:00:00Z' }), // 00:00 do dia 10 em SP
      row({ amount: 40, created_at: '2026-12-09T02:59:00Z' }), // dia 08 em SP
    ];
    expect(aggregateCashDay(rows, '2026-12-09').total).toBe(10);
    expect(aggregateCashDay(rows, '2026-12-10').total).toBe(20);
    expect(dayWindowUTC('2026-12-09')).toEqual({ startISO: '2026-12-09T03:00:00.000Z', endISO: '2026-12-10T03:00:00.000Z' });
  });

  it('inclui avulso e bullet; exclui excedente, eventos sem dinheiro e estorno', () => {
    const s = aggregateCashDay([
      row({ transaction_type: 'avulso', amount: 10 }),
      row({ transaction_type: 'bullet_interest', amount: 20 }),
      row({ transaction_type: 'bullet_settlement', amount: 30 }),
      row({ transaction_type: 'surplus_applied', amount: 99 }),
      row({ transaction_type: 'surplus_received', amount: 98, receipt_id: 'r1' }),
      row({ transaction_type: 'deferred', amount: 97 }),
      row({ transaction_type: 'missed', amount: 0 }),
      row({ transaction_type: 'late_auto', amount: 0 }),
      row({ transaction_type: 'reversal', amount: 60 }),
    ], '2026-12-09');
    expect(s.total).toBe(60);
    expect(s.count).toBe(3);
    expect(s.reversalCount).toBe(1);
    expect(s.reversalAmount).toBe(60);
  });

  it('surplus_received nunca conta', () => {
    expect(isCashIn({ transaction_type: 'surplus_received', receipt_id: null })).toBe(false);
    expect(isCashIn({ transaction_type: 'surplus_received', receipt_id: 'x' })).toBe(false);
  });

  it('isSurplusCash/isCashIn por formato de notes do surplus_applied', () => {
    const sa = (notes: string | null, receipt_id: string | null = null) => ({ transaction_type: 'surplus_applied', receipt_id, notes });
    expect(isSurplusCash(sa('Pago com excedente de R$ 50,00 → próxima parcela'))).toBe(true);
    expect(isSurplusCash(sa('  Pago com excedente de R$ 50,00'))).toBe(true);
    expect(isCashIn(sa('Excedente R$ 420,00 → parcelas atrasadas #2, #3'))).toBe(true);
    expect(isSurplusCash(sa('Sobra de R$ 60,00 após quitar atrasadas → próxima'))).toBe(false);
    expect(isSurplusCash(sa('Excedente de R$ 50,00'))).toBe(false);
    expect(isSurplusCash(sa('R$ 50,00 recebido via excedente'))).toBe(false);
    expect(isSurplusCash(sa('pago com excedente de R$ 50,00'))).toBe(true);
    expect(isSurplusCash(sa('PAGO COM EXCEDENTE de R$ 50,00'))).toBe(true);
    expect(isCashIn(sa('EXCEDENTE R$ 420,00 → parcelas atrasadas'))).toBe(true);
    expect(isSurplusCash(sa('excedente r$ 420,00'))).toBe(true);
    expect(isSurplusCash(sa('SOBRA DE R$ 60,00 após quitar'))).toBe(false);
    expect(isSurplusCash(sa('EXCEDENTE DE R$ 50,00'))).toBe(false);
    expect(isSurplusCash(sa('excedente de R$ 50,00'))).toBe(false);
    expect(isSurplusCash(sa(null))).toBe(false);
    expect(isSurplusCash(sa('Pago com excedente de R$ 50,00', 'r1'))).toBe(false);
    expect(isSurplusCash(sa('Excedente R$ 420,00 → parcelas atrasadas', 'r1'))).toBe(false);
  });

  const T0 = '2026-12-09T15:00:00Z';
  const at = (min: number) => new Date(Date.parse(T0) + min * 60000).toISOString();
  const pay = (o: Partial<CashTxRow>) => row({ receipt_id: null, payment_method: 'Dinheiro', ...o });
  const sa = (o: Partial<CashTxRow>) => row({ transaction_type: 'surplus_applied', receipt_id: null, payment_method: 'Dinheiro', notes: 'Pago com excedente de R$ 50,00 → próxima parcela', ...o });

  it('parcela 100 paga com 150: uma linha de 150 com sobra 50', () => {
    const s = aggregateCashDay([pay({ amount: 100 }), sa({ amount: 50 })], '2026-12-09');
    expect(s.total).toBe(150);
    expect(s.count).toBe(1);
    expect(s.byMethod.dinheiro).toEqual({ total: 150, count: 1 });
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].amount).toBe(150);
    expect(s.entries[0].surplus).toBe(50);
  });

  it('atrasadas com resto: conta payment + Excedente R$, ignora received e Sobra de', () => {
    const s = aggregateCashDay([
      pay({ amount: 120 }),
      ...[1, 2, 3].map(() => row({ transaction_type: 'surplus_received', amount: 120, receipt_id: null, payment_method: 'Dinheiro' })),
      sa({ amount: 420, notes: 'Excedente R$ 420,00 → parcelas atrasadas #1, #2, #3' }),
      sa({ amount: 60, notes: 'Sobra de R$ 60,00 após quitar atrasadas → próxima parcela' }),
    ], '2026-12-09');
    expect(s.total).toBe(540);
    expect(s.count).toBe(1);
    expect(s.entries[0].surplus).toBe(420);
  });

  it('sobra de forma diferente ou sem payment par vira linha própria', () => {
    const s1 = aggregateCashDay([pay({ amount: 100 }), sa({ amount: 50, payment_method: 'PIX' })], '2026-12-09');
    expect(s1.total).toBe(150);
    expect(s1.count).toBe(2);
    expect(s1.byMethod.pix).toEqual({ total: 50, count: 1 });
    const s2 = aggregateCashDay([sa({ amount: 50 })], '2026-12-09');
    expect(s2.total).toBe(50);
    expect(s2.count).toBe(1);
    expect(s2.entries[0].surplus).toBeUndefined();
    const s3 = aggregateCashDay([pay({ amount: 100 }), sa({ amount: 50, created_at: at(6) })], '2026-12-09');
    expect(s3.count).toBe(2);
    const s4 = aggregateCashDay([pay({ amount: 100 }), sa({ amount: 50, installment_id: 'i2' })], '2026-12-09');
    expect(s4.count).toBe(2);
  });

  it('dois payments da mesma parcela + uma sobra: casa só com o mais próximo', () => {
    const s = aggregateCashDay([
      pay({ id: 'a', amount: 100, created_at: at(0) }),
      pay({ id: 'b', amount: 100, created_at: at(2) }),
      sa({ amount: 50, created_at: at(3) }),
    ], '2026-12-09');
    expect(s.total).toBe(250);
    expect(s.count).toBe(2);
    expect(s.entries.find(e => e.id === 'b')?.amount).toBe(150);
    expect(s.entries.find(e => e.id === 'a')?.amount).toBe(100);
  });

  it('ignora valores zero/negativos/inválidos e aceita amount string', () => {
    const s = aggregateCashDay([row({ amount: 0 }), row({ amount: -5 }), row({ amount: 'abc' as any }), row({ amount: '12.34' as any })], '2026-12-09');
    expect(s.total).toBe(12.34);
    expect(s.count).toBe(1);
  });

  it('normaliza a forma de pagamento', () => {
    expect(methodKey('pix')).toBe('pix');
    expect(methodKey(' Dinheiro ')).toBe('dinheiro');
    expect(methodKey('')).toBe('naoInformado');
    expect(methodKey(undefined)).toBe('naoInformado');
    expect(methodKey('Transferência Bancária')).toBe('outros');
  });

  it('dia vazio', () => {
    const s = aggregateCashDay([], '2026-12-09');
    expect(s.total).toBe(0);
    expect(s.entries).toEqual([]);
  });
});
