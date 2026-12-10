/**
 * Caixa do dia — quanto ENTROU de dinheiro em um dia, por forma de pagamento.
 *
 * Fonte: payment_transactions (ledger). Regra do que conta como "entrou":
 *  - CONTA: 'payment' (baixa de parcela, total ou parcial), 'avulso' (pagamento
 *    avulso no contrato), 'bullet_interest' e 'bullet_settlement' (juros e
 *    quitação do bullet, RPC v47).
 *  - CONTA só no legado (sem receipt_id): 'surplus_received' — mesma regra do
 *    histórico (InstallmentHistory). Com receipt_id o excedente já está dentro
 *    do 'payment' do recibo e contar de novo seria duplicar.
 *  - NÃO CONTA: 'surplus_applied' (redistribuição interna), 'deferred',
 *    'missed', 'late_auto' (eventos sem dinheiro) e 'reversal' (estorno).
 *    O estorno não é descontado do dia do pagamento original; é só sinalizado
 *    à parte (reversalCount/reversalAmount) para o dono conferir.
 *  - Linhas com amount <= 0 são ignoradas.
 * O dia é sempre o de America/Sao_Paulo (created_at do ledger = data do pagamento).
 */
import { addDaysBR, isoToBrazilYMD } from './dateUtils';

export interface CashTxRow {
  id: string;
  investment_id: number;
  installment_id: string | null;
  transaction_type: string;
  amount: number | string | null;
  payment_method?: string | null;
  receipt_id?: string | null;
  created_at: string;
}

export type CashMethodKey = 'dinheiro' | 'pix' | 'outros' | 'naoInformado';

const COUNTED_ALWAYS = new Set(['payment', 'avulso', 'bullet_interest', 'bullet_settlement']);

export function isCashIn(row: Pick<CashTxRow, 'transaction_type' | 'receipt_id'>): boolean {
  if (COUNTED_ALWAYS.has(row.transaction_type)) return true;
  return row.transaction_type === 'surplus_received' && !row.receipt_id;
}

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

export function methodKey(method?: string | null): CashMethodKey {
  if (!method || !method.trim()) return 'naoInformado';
  const n = norm(method);
  if (n === 'pix') return 'pix';
  if (n === 'dinheiro') return 'dinheiro';
  return 'outros';
}

export const METHOD_LABEL: Record<CashMethodKey, string> = {
  dinheiro: 'Dinheiro',
  pix: 'PIX',
  outros: 'Outras formas',
  naoInformado: 'Não informado',
};

/** Janela UTC [início, fim) do dia 'YYYY-MM-DD' em São Paulo (meia-noite BRT = 03:00 UTC). */
export function dayWindowUTC(ymd: string): { startISO: string; endISO: string } {
  return { startISO: `${ymd}T03:00:00.000Z`, endISO: `${addDaysBR(ymd, 1)}T03:00:00.000Z` };
}

export interface CashEntry {
  id: string;
  investment_id: number;
  installment_id: string | null;
  type: string;
  amount: number;
  method: CashMethodKey;
  methodRaw: string | null;
  created_at: string;
}

export interface CashDaySummary {
  total: number;
  count: number;
  byMethod: Record<CashMethodKey, { total: number; count: number }>;
  entries: CashEntry[]; // mais recentes primeiro
  reversalCount: number;
  reversalAmount: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function aggregateCashDay(rows: CashTxRow[], dayYMD: string): CashDaySummary {
  const byMethod: CashDaySummary['byMethod'] = {
    dinheiro: { total: 0, count: 0 },
    pix: { total: 0, count: 0 },
    outros: { total: 0, count: 0 },
    naoInformado: { total: 0, count: 0 },
  };
  const entries: CashEntry[] = [];
  let reversalCount = 0;
  let reversalAmount = 0;
  for (const r of rows) {
    if (isoToBrazilYMD(r.created_at) !== dayYMD) continue;
    const amount = Number(r.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (r.transaction_type === 'reversal') {
      reversalCount += 1;
      reversalAmount += amount;
      continue;
    }
    if (!isCashIn(r)) continue;
    const method = methodKey(r.payment_method);
    byMethod[method].total += amount;
    byMethod[method].count += 1;
    entries.push({
      id: r.id,
      investment_id: r.investment_id,
      installment_id: r.installment_id,
      type: r.transaction_type,
      amount,
      method,
      methodRaw: r.payment_method?.trim() || null,
      created_at: r.created_at,
    });
  }
  (Object.keys(byMethod) as CashMethodKey[]).forEach(k => { byMethod[k].total = round2(byMethod[k].total); });
  entries.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    total: round2(entries.reduce((s, e) => s + e.amount, 0)),
    count: entries.length,
    byMethod,
    entries,
    reversalCount,
    reversalAmount: round2(reversalAmount),
  };
}
