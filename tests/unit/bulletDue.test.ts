import { describe, it, expect } from 'vitest';
import {
  calcCycleBase, calcDueOutstanding, calcBulletBalance, belongsToCadernetaMonth,
} from '../../services/bulletDue';

const bullet = (over: any = {}) => ({
  amount_total: 21800, amount_interest: 1800, fine_amount: 0, interest_delay_amount: 0, amount_paid: 0,
  due_date: '2026-11-19', status: 'late',
  investment: { calculation_mode: 'interest_only', remaining_balance: 20000, status: 'active' },
  ...over,
});
const parcelado = (over: any = {}) => ({
  amount_total: 500, amount_interest: 50, fine_amount: 0, interest_delay_amount: 0, amount_paid: 0,
  due_date: '2026-12-01', status: 'pending',
  investment: { calculation_mode: 'auto', remaining_balance: null },
  ...over,
});

describe('calcDueOutstanding', () => {
  it('bullet atrasado: devido é o juros (1.800), não o total (21.800)', () => {
    expect(calcDueOutstanding(bullet())).toBe(1800);
    expect(calcCycleBase(bullet())).toBe(1800);
  });
  it('bullet soma multa e juros de atraso', () => {
    expect(calcDueOutstanding(bullet({ fine_amount: 36, interest_delay_amount: 14 }))).toBe(1850);
  });
  it('bullet abate pagamento parcial e nunca fica negativo', () => {
    expect(calcDueOutstanding(bullet({ amount_paid: 800 }))).toBe(1000);
    expect(calcDueOutstanding(bullet({ amount_paid: 1800 }))).toBe(0);
    expect(calcDueOutstanding(bullet({ amount_paid: 5000 }))).toBe(0);
  });
  it('bullet sem amount_interest gravado cai no total; juros 0 explícito vale 0', () => {
    expect(calcDueOutstanding(bullet({ amount_interest: null, amount_total: 900 }))).toBe(900);
    expect(calcDueOutstanding(bullet({ amount_interest: 0 }))).toBe(0);
  });
  it('parcelado segue total + multa + mora - pago (igual calcOutstanding)', () => {
    expect(calcDueOutstanding(parcelado({ fine_amount: 10, interest_delay_amount: 5, amount_paid: 100 }))).toBe(415);
  });
  it('modo explícito prevalece sobre investment ausente', () => {
    expect(calcDueOutstanding({ amount_total: 21800, amount_interest: 1800 }, 'interest_only')).toBe(1800);
    expect(calcDueOutstanding({ amount_total: 21800, amount_interest: 1800 })).toBe(21800);
  });
});

describe('calcBulletBalance', () => {
  it('usa remaining_balance do contrato', () => {
    expect(calcBulletBalance(bullet())).toBe(20000);
  });
  it('sem remaining_balance deriva total - juros em bullet; parcelado devolve null', () => {
    expect(calcBulletBalance(bullet({ investment: { calculation_mode: 'interest_only' } }))).toBe(20000);
    expect(calcBulletBalance(parcelado())).toBeNull();
  });
});

describe('belongsToCadernetaMonth', () => {
  const cur = '2026-12';
  it('vence no mês: entra', () => {
    expect(belongsToCadernetaMonth('2026-12-05', '2026-12', cur, false)).toBe(true);
  });
  it('mês corrente inclui juros vencidos de mês anterior em aberto', () => {
    expect(belongsToCadernetaMonth('2026-11-19', '2026-12', cur, true)).toBe(true);
  });
  it('anterior já quitada não entra no mês corrente', () => {
    expect(belongsToCadernetaMonth('2026-11-19', '2026-12', cur, false)).toBe(false);
  });
  it('navegando para novembro aparece por vencimento (sem duplicar no mês corrente nem em outros)', () => {
    expect(belongsToCadernetaMonth('2026-11-19', '2026-11', cur, true)).toBe(true);
    expect(belongsToCadernetaMonth('2026-11-19', '2026-10', cur, true)).toBe(false);
    expect(belongsToCadernetaMonth('2026-11-19', '2027-01', cur, true)).toBe(false);
  });
  it('mês futuro não puxa atrasados', () => {
    expect(belongsToCadernetaMonth('2026-11-19', '2027-01', cur, true)).toBe(false);
  });
  it('vencimento ausente nunca entra', () => {
    expect(belongsToCadernetaMonth(null, '2026-12', cur, true)).toBe(false);
  });
});

describe('topo de "Pagar Só Juros" (BUL-003)', () => {
  it('modo interest_only explícito: 21.800 de total vira 1.800 a pagar; multa/mora somam; pago abate', () => {
    const base = { amount_total: 21800, amount_interest: 1800 };
    expect(calcDueOutstanding(base, 'interest_only')).toBe(1800);
    expect(calcDueOutstanding({ ...base, fine_amount: 36, interest_delay_amount: 14, amount_paid: 300 }, 'interest_only')).toBe(1550);
  });
});
