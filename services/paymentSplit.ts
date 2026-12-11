/**
 * Dividir pagamento (v1) — rateio do ledger por forma de pagamento.
 *
 * Uma baixa recebida em duas formas (ex.: R$ 75 em Dinheiro + R$ 75 em PIX numa
 * parcela de R$ 100) continua chamando as MESMAS RPCs de hoje, com o valor total:
 * o dinheiro aplicado às parcelas não muda. Só o ledger (payment_transactions)
 * passa a ter até 2 linhas por tipo, uma por forma, com a soma por tipo
 * idêntica à linha única de hoje (preserva revert_installment_payment).
 *
 * Contrato com o Caixa do dia (services/cashDay.ts):
 *  - cada linha contada ('payment' e 'surplus_applied' com prefixo "Pago com
 *    excedente" / "Excedente R$") tem forma SIMPLES ("Dinheiro", "PIX"...);
 *    o rótulo composto ("Dinheiro + PIX") só vai em loan_installments e em linhas
 *    NÃO contadas (surplus_received, "Sobra de");
 *  - NUNCA gravar receipt_id nestas linhas (descartaria a sobra no Caixa);
 *  - o prefixo das notes da sobra é preservado; o sufixo " · parte X" é livre.
 *
 * Tudo em CENTAVOS inteiros: nenhuma divisão perde ou inventa centavo.
 * Função pura: sem Supabase, sem React, sem relógio.
 */

import { isCashIn } from './cashDay';

export interface PaymentPart {
  method: string;
  /** centavos inteiros */
  cents: number;
}

export type LedgerTxType =
  | 'payment' | 'surplus_applied' | 'surplus_received' | 'deferred' | 'missed' | 'reversal';

/** Linha pronta para INSERT em payment_transactions. Todas as chaves sempre presentes (insert em lote). */
export interface LedgerRowSpec {
  id: string;
  tenant_id: string;
  investment_id: number;
  installment_id: string;
  transaction_type: LedgerTxType;
  amount: number;
  principal_portion: number;
  interest_portion: number;
  extras_portion: number;
  related_installment_id: string | null;
  related_installment_number: number | null;
  payment_method: string | null;
  notes: string | null;
}

export interface LedgerBase {
  tenant_id: string;
  investment_id: number;
  installment_id: string;
}

export const toCents = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100 + (n >= 0 ? 1e-7 : -1e-7));
};

export const fromCents = (c: number): number => c / 100;

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

const methodRank = (m: string) => {
  const n = norm(m);
  return n === 'dinheiro' ? 0 : n === 'pix' ? 1 : 2;
};

/** Partes na ordem canônica (Dinheiro, PIX, outras), para recibo e resumo. */
export function orderParts<T extends { method: string }>(parts: T[]): T[] {
  return parts.slice().sort((a, b) => methodRank(a.method) - methodRank(b.method) || norm(a.method).localeCompare(norm(b.method)));
}

/** Rótulo canônico (ordem fixa: Dinheiro, PIX, depois as outras em ordem alfabética). */
export function splitLabel(methods: string[]): string {
  const uniq = Array.from(new Set(methods.map(m => m.trim()).filter(Boolean)));
  uniq.sort((a, b) => methodRank(a) - methodRank(b) || norm(a).localeCompare(norm(b)));
  return uniq.join(' + ');
}

const fmtBRL = (cents: number): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100).replace(/\u00a0/g, ' ');

/** Valida a divisão. Devolve a mensagem (PT-BR) do primeiro problema, ou null se está ok. */
export function validateSplit(parts: PaymentPart[], totalCents: number): string | null {
  if (parts.length !== 2) return 'Dividir pagamento aceita exatamente 2 formas.';
  if (!Number.isInteger(totalCents) || totalCents <= 0) return 'O valor deve ser maior que zero.';
  if (parts.some(p => !p.method || !p.method.trim())) return 'Escolha a forma de cada parte.';
  if (norm(parts[0].method) === norm(parts[1].method)) {
    return 'Escolha formas diferentes ou desfaça a divisão.';
  }
  // Parte 1 >= total: a parte 2 (restante) ficaria zero/negativa — mensagem específica
  if (Number.isInteger(parts[0].cents) && parts[0].cents >= totalCents) {
    return `A primeira parte deve ser menor que o total (${fmtBRL(totalCents)}).`;
  }
  if (parts.some(p => !Number.isInteger(p.cents) || p.cents < 1)) {
    return 'Cada parte precisa ser de pelo menos R$ 0,01. Para uma forma só, desfaça a divisão.';
  }
  if (parts.some(p => p.cents >= totalCents)) {
    return 'Use pagamento único: uma das partes cobre o valor todo.';
  }
  if (parts[0].cents + parts[1].cents !== totalCents) {
    return 'A soma das partes difere do valor recebido.';
  }
  return null;
}

export interface Bucket { key: string; cents: number }

/**
 * Cascata: percorre os baldes em ordem consumindo as partes em ordem. Cada balde
 * recebe no máximo 1 linha por forma (como são 2 partes, no máximo 2 linhas) e
 * no máximo um balde é atravessado pelas duas formas. Se as partes somam menos
 * que os baldes (falha no meio do fluxo), o que faltar fica sem linha.
 */
export function allocateWaterfall(parts: PaymentPart[], buckets: Bucket[]): Record<string, PaymentPart[]> {
  const queue = parts.map(p => ({ method: p.method, left: p.cents }));
  let i = 0;
  const out: Record<string, PaymentPart[]> = {};
  for (const b of buckets) {
    let need = b.cents;
    const lines: PaymentPart[] = [];
    while (need > 0 && i < queue.length) {
      if (queue[i].left <= 0) { i += 1; continue; }
      const take = Math.min(need, queue[i].left);
      lines.push({ method: queue[i].method, cents: take });
      need -= take;
      queue[i].left -= take;
      if (queue[i].left === 0) i += 1;
    }
    out[b.key] = lines;
  }
  return out;
}

/** Monta a linha com todas as chaves (para insert em lote e linhas auxiliares do chamador). */
export function makeLedgerRow(
  base: LedgerBase,
  id: string,
  f: Partial<Omit<LedgerRowSpec, 'id' | 'tenant_id' | 'investment_id' | 'installment_id'>> & {
    transaction_type: LedgerTxType;
    amount: number;
  },
): LedgerRowSpec {
  return {
    id,
    ...base,
    transaction_type: f.transaction_type,
    amount: f.amount,
    principal_portion: f.principal_portion ?? 0,
    interest_portion: f.interest_portion ?? 0,
    extras_portion: f.extras_portion ?? 0,
    related_installment_id: f.related_installment_id ?? null,
    related_installment_number: f.related_installment_number ?? null,
    payment_method: f.payment_method ?? null,
    notes: f.notes ?? null,
  };
}

export interface SplitLedgerInput {
  base: LedgerBase;
  parts: PaymentPart[];
  newId: () => string;
  /** Balde 'payment': parte da parcela paga nesta baixa (exato/parcial = valor recebido; excedente = saldo). */
  payment: {
    cents: number;
    /** calcBreakdown(installment, valor do balde): proporções, serão rateadas em centavos. */
    breakdown: { principal_portion: number; interest_portion: number; extras_portion: number };
    notes: string;
  };
  /** Balde 'surplus_applied' contado pelo Caixa. notes(valor) deve começar com o prefixo que o Caixa reconhece. */
  surplus?: { cents: number; notes: (amount: number) => string };
  /** Saldo diferido (parcial): sem forma, como hoje. */
  deferred?: { amount: number; notes: string };
}

export interface SplitLedgerResult {
  rows: LedgerRowSpec[];
  /** Rótulo composto das formas usadas na baixa inteira (loan_installments.payment_method). */
  label: string;
  /** Rótulo das formas que financiaram o balde de sobra (surplus_received / "Sobra de"); null sem sobra. */
  surplusLabel: string | null;
  allocation: Record<string, PaymentPart[]>;
}

/**
 * Gera as linhas do ledger de uma baixa dividida. A soma por tipo é igual à da
 * linha única de hoje; a soma por forma, nas linhas contadas, é igual à parte digitada.
 */
export function buildSplitLedgerRows(input: SplitLedgerInput): SplitLedgerResult {
  const { base, parts, newId, payment, surplus, deferred } = input;
  const buckets: Bucket[] = [{ key: 'payment', cents: payment.cents }];
  if (surplus && surplus.cents > 0) buckets.push({ key: 'surplus', cents: surplus.cents });
  const allocation = allocateWaterfall(parts, buckets);
  const rows: LedgerRowSpec[] = [];

  // payment: breakdown rateado de forma cumulativa (soma exata; resíduo no principal)
  const payLines = allocation.payment;
  const targetI = toCents(payment.breakdown.interest_portion);
  const targetE = toCents(payment.breakdown.extras_portion);
  const cumShare = (target: number, cum: number) =>
    payment.cents > 0 ? Math.round((target * cum) / payment.cents) : 0;
  let cum = 0;
  let remI = Math.max(0, Math.min(targetI, payment.cents));
  let remE = Math.max(0, Math.min(targetE, payment.cents - remI));
  payLines.forEach((line, idx) => {
    const before = cum;
    cum += line.cents;
    const isLast = idx === payLines.length - 1;
    // Parte proporcional (cumulativa), limitada ao que resta e ao que cabe na linha: nunca negativa;
    // o que não coube é carregado para a próxima linha (a última recebe todo o resto).
    let i = isLast ? remI : Math.max(0, Math.min(remI, cumShare(targetI, cum) - cumShare(targetI, before), line.cents));
    let e = isLast ? remE : Math.max(0, Math.min(remE, cumShare(targetE, cum) - cumShare(targetE, before), line.cents - i));
    if (isLast && i + e > line.cents) { e = Math.max(0, line.cents - i); i = Math.min(i, line.cents); }
    remI -= i;
    remE -= e;
    rows.push(makeLedgerRow(base, newId(), {
      transaction_type: 'payment',
      amount: fromCents(line.cents),
      principal_portion: fromCents(line.cents - i - e),
      interest_portion: fromCents(i),
      extras_portion: fromCents(e),
      payment_method: line.method,
      notes: payLines.length > 1 ? payment.notes + ' · parte ' + line.method : payment.notes,
    }));
  });

  let surplusLabel: string | null = null;
  if (surplus && allocation.surplus) {
    const sLines = allocation.surplus;
    surplusLabel = sLines.length ? splitLabel(sLines.map(l => l.method)) : null;
    for (const line of sLines) {
      const amt = fromCents(line.cents);
      rows.push(makeLedgerRow(base, newId(), {
        transaction_type: 'surplus_applied',
        amount: amt,
        payment_method: line.method,
        notes: surplus.notes(amt) + (sLines.length > 1 ? ' · parte ' + line.method : ''),
      }));
    }
  }

  if (deferred && deferred.amount > 0) {
    rows.push(makeLedgerRow(base, newId(), {
      transaction_type: 'deferred',
      amount: deferred.amount,
      notes: deferred.notes,
    }));
  }

  return { rows, label: splitLabel(parts.map(p => p.method)), surplusLabel, allocation };
}

export interface SplitReceiptTx {
  installment_id: string | null;
  transaction_type: string;
  amount: number | string | null;
  payment_method?: string | null;
  receipt_id?: string | null;
  notes?: string | null;
}

/**
 * Histórico "Por recebimento": se o grupo (sem receipt_id) é uma baixa dividida
 * — linhas contadas pelo Caixa, da MESMA parcela, em formas diferentes — devolve
 * o total recebido e o valor por forma, pela mesma regra do Caixa do dia (isCashIn).
 * Grupos de uma forma só (baixas antigas) devolvem null e seguem como antes.
 */
/**
 * Linhas de sobra que contam como dinheiro recebido (mesma regra do Caixa do dia, isSurplusCash),
 * para o histórico expandido fechar com o total do card numa baixa dividida.
 */
export function surplusCashLines<T extends SplitReceiptTx>(txs: T[]): { tx: T; cents: number; method: string }[] {
  return txs
    .filter(t => !t.receipt_id && t.transaction_type === 'surplus_applied' && isCashIn(t) && toCents(Number(t.amount ?? 0)) > 0)
    .map(t => ({ tx: t, cents: toCents(Number(t.amount ?? 0)), method: t.payment_method?.trim() || 'Não informado' }));
}

export function summarizeSplitReceipt(txs: SplitReceiptTx[]): { totalCents: number; parts: PaymentPart[] } | null {
  const counted = txs.filter(t => !t.receipt_id && isCashIn(t) && toCents(Number(t.amount ?? 0)) > 0);
  const byInst = new Map<string, Set<string>>();
  for (const t of counted) {
    if (!t.installment_id || !t.payment_method?.trim()) continue;
    if (!byInst.has(t.installment_id)) byInst.set(t.installment_id, new Set());
    byInst.get(t.installment_id)!.add(norm(t.payment_method));
  }
  if (!Array.from(byInst.values()).some(s => s.size > 1)) return null;
  const byMethod = new Map<string, PaymentPart>();
  let totalCents = 0;
  for (const t of counted) {
    const c = toCents(Number(t.amount ?? 0));
    totalCents += c;
    const m = t.payment_method?.trim() || 'Não informado';
    const k = norm(m);
    const cur = byMethod.get(k) ?? { method: m, cents: 0 };
    cur.cents += c;
    byMethod.set(k, cur);
  }
  const parts = Array.from(byMethod.values()).sort((a, b) => methodRank(a.method) - methodRank(b.method) || norm(a.method).localeCompare(norm(b.method)));
  return { totalCents, parts };
}

/** Forma(s) a mostrar num comprovante reaberto de parcela já paga. */
export interface PaidReceiptInfo {
  label: string;
  /** total recebido (soma das partes) */
  received: number;
  /** sempre 0 ao reabrir: o recibo mostra o total pago na parcela */
  paidBefore: number;
  /** >1 itens só quando o ledger tem formas diferentes na parcela; senão vazio */
  parts: Array<{ method: string; amount: number }>;
}

/**
 * Forma real de uma parcela paga, para reabrir o comprovante. Fonte: ledger (linhas contadas pelo Caixa,
 * da parcela) e, na falta dele, loan_installments.payment_method. Sem nada gravado: "Não informado" (nunca "PIX").
 */
export function resolvePaidReceiptInfo(
  installmentMethod: string | null | undefined,
  txs: SplitReceiptTx[],
  amountPaid = 0,
): PaidReceiptInfo {
  const counted = txs.filter(t => isCashIn(t as any) && toCents(Number(t.amount ?? 0)) > 0 && !!t.payment_method?.trim());
  const byMethod = new Map<string, PaymentPart>();
  for (const t of counted) {
    const m = t.payment_method!.trim();
    const k = norm(m);
    const cur = byMethod.get(k) ?? { method: m, cents: 0 };
    cur.cents += toCents(Number(t.amount ?? 0));
    byMethod.set(k, cur);
  }
  const fallback = installmentMethod?.trim() || '';
  const parts = orderParts(Array.from(byMethod.values()));
  const totalCents = parts.reduce((s, x) => s + x.cents, 0);
  if (parts.length > 1) {
    return {
      label: splitLabel(parts.map(x => x.method)),
      received: totalCents / 100,
      paidBefore: 0,
      parts: parts.map(x => ({ method: x.method, amount: x.cents / 100 })),
    };
  }
  const label = fallback.includes('+') ? fallback : (parts[0]?.method || fallback || 'Não informado');
  return { label, received: amountPaid, paidBefore: 0, parts: [] };
}
