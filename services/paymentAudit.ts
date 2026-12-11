/**
 * Serviço de auditoria de transações de pagamento.
 * Grava entradas na tabela payment_transactions para rastreabilidade.
 */
import { LoanInstallment } from '../types';
import { getSupabase } from './supabase';
import { resolvePaidReceiptInfo, type LedgerRowSpec, type PaidReceiptInfo } from './paymentSplit';

const normalizeNum = (val: any): number => {
  if (val === null || val === undefined) return 0;
  const num = Number(val);
  return isNaN(num) ? 0 : num;
};

/** Grava uma entrada de auditoria em payment_transactions (non-blocking) */
export const logPaymentTransaction = async (tx: {
  tenant_id: string;
  investment_id: number;
  installment_id: string;
  transaction_type: 'payment' | 'surplus_applied' | 'surplus_received' | 'deferred' | 'missed' | 'reversal';
  amount: number;
  principal_portion?: number;
  interest_portion?: number;
  extras_portion?: number;
  related_installment_id?: string;
  related_installment_number?: number;
  payment_method?: string;
  notes?: string;
  receipt_id?: string;
}) => {
  try {
    const supabase = getSupabase();
    if (!supabase) return;
    await supabase.from('payment_transactions').insert({
      ...tx,
      principal_portion: tx.principal_portion ?? 0,
      interest_portion: tx.interest_portion ?? 0,
      extras_portion: tx.extras_portion ?? 0,
    });
  } catch { /* non-critical — não bloqueia o fluxo de pagamento */ }
};

export interface LedgerBatchResult {
  /** null = tudo gravado (ou já estava gravado: PK repetida em retentativa idempotente) */
  error: string | null;
}

/** 23505 só conta como "já gravado" quando é a PK de payment_transactions (não qualquer unique). */
const isPkDuplicate = (e: any): boolean => {
  if (!e || e.code !== '23505') return false;
  const txt = String((e.message ?? '') + ' ' + (e.details ?? '') + ' ' + (e.hint ?? ''));
  return /payment_transactions_pkey/i.test(txt);
};

/**
 * Grava várias linhas do ledger em UM insert (tudo ou nada) e DEVOLVE o erro
 * (BR-PAG-009: auditoria não pode ser silenciada). As linhas já carregam id gerado
 * no cliente: se a resposta se perdeu mas o insert gravou, a retentativa bate na
 * PK (23505) e é tratada como sucesso, sem duplicar o Caixa. 1 retentativa.
 * defaultToNull:false → chaves ausentes usam o DEFAULT da coluna, não NULL.
 */
export const logPaymentTransactions = async (rows: LedgerRowSpec[], retries = 1): Promise<LedgerBatchResult> => {
  if (rows.length === 0) return { error: null };
  const supabase = getSupabase();
  if (!supabase) return { error: 'Sem conexão com o servidor.' };
  let lastError = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { error } = await supabase.from('payment_transactions').insert(rows, { defaultToNull: false });
      if (!error || isPkDuplicate(error)) return { error: null };
      lastError = (error as any).message || 'erro desconhecido';
    } catch (e: any) {
      lastError = e?.message || 'falha de rede';
    }
  }
  return { error: lastError };
};

/** Calcula breakdown proporcional de um pagamento */
export const calcBreakdown = (inst: LoanInstallment, paidAmount: number) => {
  const principal = normalizeNum(inst.amount_principal);
  const interest = normalizeNum(inst.amount_interest);
  const fine = normalizeNum(inst.fine_amount);
  const delay = normalizeNum(inst.interest_delay_amount);
  const obligation = principal + interest + fine + delay;
  if (obligation <= 0) return { principal_portion: 0, interest_portion: 0, extras_portion: 0 };
  return {
    principal_portion: paidAmount * (principal / obligation),
    interest_portion: paidAmount * (interest / obligation),
    extras_portion: paidAmount * ((fine + delay) / obligation),
  };
};

/** Forma real para reabrir o comprovante de uma parcela paga (ledger → parcela → "Não informado"). Nunca lança. */
export const fetchPaidReceiptInfo = async (
  installment: Pick<LoanInstallment, 'id' | 'payment_method' | 'amount_paid'>,
): Promise<PaidReceiptInfo> => {
  const amountPaid = Number(installment.amount_paid) || 0;
  try {
    const supabase = getSupabase();
    if (supabase) {
      const { data, error } = await supabase
        .from('payment_transactions')
        .select('installment_id, transaction_type, amount, payment_method, receipt_id, notes, created_at')
        .eq('installment_id', installment.id)
        .order('created_at', { ascending: true });
      if (!error && data) return resolvePaidReceiptInfo(installment.payment_method, data as any[], amountPaid);
    }
  } catch { /* offline/erro: cai na forma gravada na parcela */ }
  return resolvePaidReceiptInfo(installment.payment_method, [], amountPaid);
};
