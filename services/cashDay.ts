/**
 * Caixa do dia — quanto ENTROU de dinheiro em um dia, por forma de pagamento.
 *
 * Fonte: payment_transactions (ledger). Regra do que conta como "entrou":
 *  - CONTA: 'payment' (baixa de parcela, total ou parcial), 'avulso' (pagamento
 *    avulso no contrato), 'bullet_interest' e 'bullet_settlement' (juros e
 *    quitação do bullet, RPC v47).
 *  - CONTA a sobra paga acima da parcela: 'surplus_applied' sem receipt_id cujas
 *    notes começam com "Pago com excedente" (sobra → próxima/última/distribuída)
 *    ou casam /^Excedente R\$/ (sobra → parcelas atrasadas). A sobra é SOMADA ao
 *    'payment' da mesma parcela e forma de pagamento (até 5 min de distância, o
 *    mais próximo; cada payment recebe no máximo uma sobra) — uma linha só, sem
 *    duplicar a contagem. Sem par, vira linha própria. "Sobra de ..." (resto
 *    após quitar atrasadas), "Excedente de ..." (fluxo de recibo) e notes nulas
 *    NÃO contam.
 *  - NÃO CONTA: 'surplus_received' (nunca; é o espelho da sobra aplicada),
 *    'deferred', 'missed', 'late_auto' (eventos sem dinheiro) e 'reversal'
 *    (estorno). O estorno não é descontado do dia do pagamento original; é só
 *    sinalizado à parte (reversalCount/reversalAmount) para o dono conferir.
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
  notes?: string | null;
  created_at: string;
}

export type CashMethodKey = 'dinheiro' | 'pix' | 'outros' | 'naoInformado';

const COUNTED_ALWAYS = new Set(['payment', 'avulso', 'bullet_interest', 'bullet_settlement']);

/** Sobra recebida acima da parcela que entra no caixa (ver regra no topo). */
export function isSurplusCash(row: Pick<CashTxRow, 'transaction_type' | 'receipt_id' | 'notes'>): boolean {
  if (row.transaction_type !== 'surplus_applied' || row.receipt_id) return false;
  const n = (row.notes ?? '').trim();
  return n.startsWith('Pago com excedente') || /^Excedente R\$/.test(n);
}

export function isCashIn(row: Pick<CashTxRow, 'transaction_type' | 'receipt_id' | 'notes'>): boolean {
  return COUNTED_ALWAYS.has(row.transaction_type) || isSurplusCash(row);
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
  /** valor da sobra (excedente) já incluído em amount */
  surplus?: number;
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

const PAIR_WINDOW_MS = 5 * 60 * 1000;

export function aggregateCashDay(rows: CashTxRow[], dayYMD: string): CashDaySummary {
  const byMethod: CashDaySummary['byMethod'] = {
    dinheiro: { total: 0, count: 0 },
    pix: { total: 0, count: 0 },
    outros: { total: 0, count: 0 },
    naoInformado: { total: 0, count: 0 },
  };
  const entries: CashEntry[] = [];
  const surpluses: CashEntry[] = [];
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
    const entry: CashEntry = {
      id: r.id,
      investment_id: r.investment_id,
      installment_id: r.installment_id,
      type: r.transaction_type,
      amount,
      method: methodKey(r.payment_method),
      methodRaw: r.payment_method?.trim() || null,
      created_at: r.created_at,
    };
    (r.transaction_type === 'surplus_applied' ? surpluses : entries).push(entry);
  }
  // Casa cada sobra com o 'payment' mais próximo (mesma parcela e forma, até 5 min).
  const taken = new Set<string>();
  surpluses.sort((x, y) => x.created_at.localeCompare(y.created_at));
  for (const sp of surpluses) {
    let best: CashEntry | null = null;
    let bestDiff = Infinity;
    if (sp.installment_id) {
      const t = Date.parse(sp.created_at);
      for (const e of entries) {
        if (e.type !== 'payment' || taken.has(e.id) || e.installment_id !== sp.installment_id || e.method !== sp.method) continue;
        const diff = Math.abs(Date.parse(e.created_at) - t);
        if (diff <= PAIR_WINDOW_MS && diff < bestDiff) { best = e; bestDiff = diff; }
      }
    }
    if (best) {
      taken.add(best.id);
      best.amount = round2(best.amount + sp.amount);
      best.surplus = sp.amount;
    } else {
      entries.push(sp);
    }
  }
  for (const e of entries) {
    byMethod[e.method].total += e.amount;
    byMethod[e.method].count += 1;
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
