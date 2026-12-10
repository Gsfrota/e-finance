import { describe, expect, it } from 'vitest';
import { aggregateCashDay, dayWindowUTC, isCashIn, methodKey, type CashTxRow } from '@/services/cashDay';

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

  it('surplus_received só conta no legado (sem receipt_id)', () => {
    expect(isCashIn({ transaction_type: 'surplus_received', receipt_id: null })).toBe(true);
    expect(isCashIn({ transaction_type: 'surplus_received', receipt_id: 'x' })).toBe(false);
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
