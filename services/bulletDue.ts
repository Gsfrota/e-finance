/**
 * services/bulletDue.ts — valor DEVIDO no ciclo de contratos bullet (interest_only) [BUL-002].
 *
 * Em bullet a parcela grava amount_total = principal + juros, mas o que vence no ciclo é só o
 * juros (amount_interest); o principal só vence na quitação. Estas funções são PURAS e servem
 * apenas para EXIBIÇÃO/SOMATÓRIOS — não mudam o que é gravado nem a baixa (calcOutstanding,
 * usado no fluxo de pagamento, permanece inalterado).
 */

export interface DueInstLike {
  amount_total?: number | string | null;
  amount_interest?: number | string | null;
  fine_amount?: number | string | null;
  interest_delay_amount?: number | string | null;
  amount_paid?: number | string | null;
  due_date?: string | null;
  status?: string | null;
  investment?: {
    calculation_mode?: string | null;
    remaining_balance?: number | string | null;
    status?: string | null;
  } | null;
}

export const MONEY_EPS = 0.01;

const num = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const isBulletCalcMode = (mode?: string | null): boolean => mode === 'interest_only';

/** Valor base do ciclo: juros em bullet (cai no total se o juros não foi gravado), total nos demais. */
export function calcCycleBase(inst: DueInstLike, calculationMode?: string | null): number {
  const mode = calculationMode ?? inst.investment?.calculation_mode;
  if (isBulletCalcMode(mode)) {
    return inst.amount_interest === null || inst.amount_interest === undefined
      ? num(inst.amount_total)
      : num(inst.amount_interest);
  }
  return num(inst.amount_total);
}

/** Total devido no ciclo, antes de abater pagamentos: base + multa + juros de atraso. */
export function calcCycleTotalDue(inst: DueInstLike, calculationMode?: string | null): number {
  return calcCycleBase(inst, calculationMode) + num(inst.fine_amount) + num(inst.interest_delay_amount);
}

/** Saldo em aberto do ciclo (o que se cobra agora). Para não-bullet equivale a calcOutstanding. */
export function calcDueOutstanding(inst: DueInstLike, calculationMode?: string | null): number {
  return Math.max(0, calcCycleTotalDue(inst, calculationMode) - num(inst.amount_paid));
}

/** Saldo devedor do contrato (principal) para mostrar como informação secundária; null se desconhecido. */
export function calcBulletBalance(inst: DueInstLike, calculationMode?: string | null): number | null {
  const rb = inst.investment?.remaining_balance;
  if (rb !== null && rb !== undefined && rb !== '') return num(rb);
  const mode = calculationMode ?? inst.investment?.calculation_mode;
  if (!isBulletCalcMode(mode)) return null;
  const principal = num(inst.amount_total) - num(inst.amount_interest);
  return principal > MONEY_EPS ? principal : null;
}

/**
 * Caderneta Bullet: a parcela entra no mês navegado se vence nele OU, no mês corrente, se
 * venceu em mês anterior e segue em aberto (juros atrasados). Em meses passados/futuros vale
 * só o vencimento, então navegar para o mês original não duplica.
 */
export function belongsToCadernetaMonth(
  dueDateYMD: string | null | undefined,
  monthKey: string,
  currentMonthKey: string,
  hasOutstanding: boolean,
): boolean {
  if (!dueDateYMD) return false;
  if (dueDateYMD.startsWith(monthKey)) return true;
  return monthKey === currentMonthKey && hasOutstanding && dueDateYMD.slice(0, 7) < currentMonthKey;
}
