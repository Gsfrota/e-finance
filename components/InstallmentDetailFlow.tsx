/**
 * Telas compartilhadas de detalhe/ação de parcela.
 * Usadas em ContractDetail e CollectionDashboard.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft, CheckCircle2, AlertTriangle, Loader2, Clock3,
  DollarSign, Calendar, Percent, RefreshCw, Save, XCircle,
  Pencil, FileText, ArrowRight, ArrowDownToLine, Plus, ChevronLeft, TrendingUp,
  Layers, ChevronDown, ChevronUp, CloudOff,
} from 'lucide-react';

type SurplusAction = 'next' | 'last' | 'spread' | 'pay_late';
import { LoanInstallment, Tenant } from '../types';

const InstallmentHistory = React.lazy(() => import('./InstallmentHistory'));
import { getBrazilToday, addDaysBR } from '../services/dateUtils';

interface ActionSummary {
  type: 'exact' | 'partial' | 'surplus';
  paidAmount: number;
  installmentNumber: number;
  remainder?: number;
  remainderDest?: 'last' | 'next' | 'new';
  remainderDestNumber?: number;
  surplusAmount?: number;
  surplusAction?: SurplusAction;
  surplusDestNumber?: number;
  surplusSpreadCount?: number;
  discountPerInstallment?: number;
  latePaidNumbers?: number[];
}
import { getSupabase, parseSupabaseError, logError } from '../services/supabase';
import { computeMetrics } from '../hooks/useContractDetail';
import { logPaymentTransaction, logPaymentTransactions, calcBreakdown, fetchPaidReceiptInfo } from '../services/paymentAudit';
import {
  buildSplitLedgerRows, allocateWaterfall, makeLedgerRow, orderParts, splitLabel, toCents, fromCents, validateSplit,
  surplusDestText, type SurplusDestAction, type LedgerRowSpec, type PaymentPart, type PaidReceiptInfo,
} from '../services/paymentSplit';
import { logEventFromSession } from '../services/eventLog';
import ReceiptTemplate from './ReceiptTemplate';
import { useCompanyContext } from '../services/companyScope';
import { enqueueOfflinePayment, type OfflinePaymentIntent } from '../services/offlineQueue';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { calcBulletBalance, calcDueOutstanding } from '../services/bulletDue';

// ── Types ─────────────────────────────────────────────────────────────────────

export type InstallmentAction =
  | null
  | { type: 'pay';          installment: LoanInstallment }
  | { type: 'unpay';        installment: LoanInstallment }
  | { type: 'miss';         installment: LoanInstallment }
  | { type: 'revert_miss';  installment: LoanInstallment }
  | { type: 'refinance';    installment: LoanInstallment }
  | { type: 'edit';         installment: LoanInstallment }
  | { type: 'interest';     installment: LoanInstallment };

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Opções de forma de pagamento (usadas nas partes da divisão; o select único mantém sua lista). */
const SPLIT_METHOD_OPTIONS = ['Dinheiro', 'PIX', 'Transferência Bancária', 'Boleto Bancário', 'Cartão', 'Cheque'];

/** UUID com fallback (PWA/celular antigo sem crypto.randomUUID). */
const newLedgerId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

export const fmtMoney = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);

export const fmtDate = (ymd?: string | null) => {
  if (!ymd) return '—';
  const base = ymd.includes('T') ? ymd.split('T')[0] : ymd;
  const [y, m, d] = base.split('-');
  return `${d}/${m}/${y}`;
};

export const fmtDatetime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  // BR-TZ-001: data e hora sempre em São Paulo, independente do fuso do aparelho.
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
};

export const normalizeNum = (val: any): number => {
  if (val === null || val === undefined) return 0;
  const num = Number(val);
  return isNaN(num) ? 0 : num;
};

export const calcOutstanding = (inst: LoanInstallment): number => {
  const total = normalizeNum(inst.amount_total);
  const fine  = normalizeNum(inst.fine_amount);
  const delay = normalizeNum(inst.interest_delay_amount);
  const paid  = normalizeNum(inst.amount_paid);
  return Math.max(0, (total + fine + delay) - paid);
};

// ── Modification detection ──────────────────────────────────────────────────

export type InstallmentModType =
  | 'surplus_zeroed'
  | 'surplus_paid'
  | 'surplus_reduced'
  | 'absorbed'
  | 'deferred_target';

export interface InstallmentModInfo {
  type: InstallmentModType;
  label: string;
  tooltip: string;
  chipClass: string;
}

export function getInstallmentModInfo(inst: LoanInstallment): InstallmentModInfo | null {
  const total = normalizeNum(inst.amount_total);
  const notes = (inst as any).notes as string | undefined;
  const missedAt = (inst as any).missed_at as string | undefined;
  const deferredFromId = (inst as any).deferred_from_id as string | undefined;

  if (missedAt && inst.status === 'paid' && total === 0)
    return { type: 'absorbed', label: 'Absorvida', tooltip: notes || 'Valor acumulado em outra parcela', chipClass: 'chip chip-absorbed' };

  if (total === 0 && inst.status !== 'paid' && !missedAt)
    return { type: 'surplus_zeroed', label: 'Zerada', tooltip: notes || 'Valor zerado por excedente', chipClass: 'chip chip-anomaly' };

  if (inst.status === 'paid' && notes?.toLowerCase().includes('excedente'))
    return { type: 'surplus_paid', label: 'Quitada (exc.)', tooltip: notes, chipClass: 'chip chip-surplus' };

  if (deferredFromId)
    return { type: 'deferred_target', label: 'Acumulada', tooltip: notes || 'Recebeu valor de outra parcela', chipClass: 'chip chip-deferred' };

  if (notes?.toLowerCase().includes('excedente') && inst.status !== 'paid')
    return { type: 'surplus_reduced', label: 'Reduzida', tooltip: notes, chipClass: 'chip chip-surplus' };

  return null;
}

export const ModBadge: React.FC<{ info: InstallmentModInfo }> = ({ info }) => (
  <span className={`${info.chipClass} text-[0.6rem]`} title={info.tooltip}>{info.label}</span>
);

export const installmentStatusBadge = (status: LoanInstallment['status']) => {
  const map = {
    paid:    { label: 'Pago',     cls: 'chip chip-paid' },
    pending: { label: 'Pendente', cls: 'chip chip-pending' },
    late:    { label: 'Atrasado', cls: 'chip chip-late' },
    partial: { label: 'Parcial',  cls: 'chip chip-partial' },
  };
  const s = map[status] ?? map['pending'];
  return <span className={s.cls}>{s.label}</span>;
};

// ── InstallmentDetailScreen ───────────────────────────────────────────────────

interface InstallmentDetailScreenProps {
  installment: LoanInstallment;
  onBack: () => void;
  onAction: (action: NonNullable<InstallmentAction>) => void;
  readOnly?: boolean;
}

export const InstallmentDetailScreen: React.FC<InstallmentDetailScreenProps> = ({
  installment, onBack, onAction, readOnly = false,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const [activeInst, setActiveInst] = useState(installment);

  const isPaid    = activeInst.status === 'paid';
  const isLate    = activeInst.status === 'late';
  const isPartial = activeInst.status === 'partial';
  const outstanding = calcOutstanding(activeInst);

  const debtorName = (installment as any).investment?.payer?.full_name
    || (installment as any).investment?.payer_name
    || 'Cliente';

  const contractName = (installment as any).investment?.asset_name
    || (installment as any).contract_name
    || 'Contrato';

  const contractId = (installment as any).investment?.id
    ? `CT${String((installment as any).investment.id).slice(-8)}`
    : '';

  // Contract-level summary from sibling installments
  // Bug #2 fix: total_installments (do contrato) tem prioridade sobre array length (pode vir truncado)
  const investment = (installment as any).investment;
  const declaredTotal = normalizeNum(investment?.total_installments);
  const initialSiblings: LoanInstallment[] = investment?.loan_installments || [];

  const [siblings, setSiblings] = useState<LoanInstallment[]>(initialSiblings);
  const [siblingsLoading, setSiblingsLoading] = useState(false);

  // Defesa em profundidade: se o array de irmãs veio truncado, busca todas no banco
  useEffect(() => {
    if (!investment?.id) return;
    if (declaredTotal && siblings.length >= declaredTotal) return;
    if (siblingsLoading) return;
    const supabase = getSupabase();
    if (!supabase) return;
    setSiblingsLoading(true);
    supabase
      .from('loan_installments')
      .select('*')
      .eq('investment_id', investment.id)
      .order('number', { ascending: true })
      .then(({ data, error }) => {
        if (!error && data) setSiblings(data as LoanInstallment[]);
        setSiblingsLoading(false);
      });
  }, [investment?.id, declaredTotal]);

  // BR-CNT-013: bullet não tem total de parcelas — as linhas são ciclos.
  const isBullet = investment?.calculation_mode === 'interest_only';
  const totalInstallments = isBullet ? 0 : declaredTotal || siblings.length || 0;
  const unit = isBullet ? 'ciclo' : 'parcela';
  const contractTotal = normalizeNum(investment?.current_value)
    || siblings.reduce((s: number, i: LoanInstallment) => s + normalizeNum(i.amount_total), 0);

  // Bug #1 fix: usa computeMetrics (fonte canônica) em vez de multiplicação simplista
  const m = computeMetrics(siblings);
  const remainingCount = m.parcelasPendentes + m.parcelasAtrasadas + m.parcelasPartiais;
  const saldoAReceber = m.jurosAReceber + m.principalAReceber + m.fineAcumulada;
  const progressPct = totalInstallments > 0 ? (m.parcelasPagas / totalInstallments) * 100 : 0;

  const statusLabel = isPaid ? 'Pagamento efetivado'
    : isPartial ? 'Pagamento parcial'
    : isLate ? 'Pagamento em atraso'
    : 'Aguardando vencimento';

  // History sub-view
  if (showHistory && (installment as any).investment) {
    return (
      <React.Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 size={32} className="animate-spin" style={{ color: 'var(--header-blue)' }} /></div>}>
        <InstallmentHistory
          investment={(installment as any).investment}
          debtorName={debtorName}
          onBack={() => setShowHistory(false)}
          onInstallmentClick={(inst) => { setActiveInst(inst); setShowHistory(false); }}
        />
      </React.Suspense>
    );
  }

  // Avatar helper
  const avatarUrl = (installment as any).investment?.payer?.photo_url;
  const initials  = debtorName.split(' ').slice(0, 2).map((n: string) => n[0]).join('').toUpperCase();

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--bg-base)' }}>

      {/* ── Hero card ────────────────────────────────────────────────────── */}
      <div className="panel-card shrink-0 rounded-t-none rounded-b-[2rem] px-5 py-4">

        {/* Linha superior: voltar + badge status */}
        <div className="flex items-center justify-between mb-4">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-sm font-bold active:scale-95 transition-all"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ChevronLeft size={18} />
            Voltar
          </button>
          {installmentStatusBadge(activeInst.status)}
        </div>

        {/* Avatar + nome */}
        <div className="flex items-center gap-4 mb-4">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={debtorName}
              className="w-14 h-14 rounded-full object-cover shrink-0"
              style={{ boxShadow: '0 0 0 2px rgba(255,255,255,0.2)' }}
            />
          ) : (
            <div
              className="w-14 h-14 rounded-full flex items-center justify-center text-lg font-bold text-white shrink-0"
              style={{ background: 'var(--header-blue)' }}
            >
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <p className="type-subheading truncate" style={{ color: 'var(--text-primary)' }}>{debtorName}</p>
            <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>{contractName}</p>
          </div>
        </div>

        {/* Parcela X de Y + Vencimento */}
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div className="rounded-xl p-3" style={{ background: 'var(--bg-soft)', border: '1px solid var(--border-subtle)' }}>
            <p className="section-kicker mb-1">{isBullet ? 'Ciclo' : 'Parcela'}</p>
            <p className="type-metric-lg leading-none" style={{ color: 'var(--text-primary)' }}>
              {activeInst.number}
              {totalInstallments > 0 && (
                <span className="text-sm font-medium ml-1" style={{ color: 'var(--text-muted)' }}>/ {totalInstallments}</span>
              )}
            </p>
          </div>
          <div className="rounded-xl p-3" style={{ background: 'var(--bg-soft)', border: '1px solid var(--border-subtle)' }}>
            <p className="section-kicker mb-1">Vencimento</p>
            <p className="type-metric-sm leading-none" style={{ color: isLate ? 'var(--accent-danger)' : 'var(--text-primary)' }}>
              {fmtDate(activeInst.due_date)}
            </p>
          </div>
        </div>

        {/* Progress bar */}
        {totalInstallments > 0 && (
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--border-subtle)' }}>
            <div
              className="h-full rounded-full transition-all duration-700"
              style={{ width: `${Math.min(100, progressPct)}%`, background: 'var(--accent-brass)' }}
            />
          </div>
        )}
      </div>

      {/* ── Body ────────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-4 my-4 rounded-2xl p-5" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>

          <p className="section-kicker mb-3">{isBullet ? 'Detalhes do ciclo' : 'Detalhes da Parcela'}</p>

          {/* Detail rows */}
          <div className="space-y-3">
            {isPaid && activeInst.paid_at && (
              <DetailRow label="Data do pagamento" value={fmtDatetime(activeInst.paid_at)} />
            )}
            <DetailRow label={isBullet ? 'Para quitar (principal + juros)' : 'Valor da parcela'} value={fmtMoney(normalizeNum(activeInst.amount_total))} />
            {activeInst.amount_interest != null && normalizeNum(activeInst.amount_interest) > 0 && (
              <DetailRow label={isBullet ? 'Juros do ciclo (para prorrogar)' : 'Juros ganho'} value={fmtMoney(normalizeNum(activeInst.amount_interest))} />
            )}
            <DetailRow label="ID" value={String(activeInst.id).slice(0, 4)} />
            {isBullet ? (
              <>
                <DetailRow label="Saldo devedor" value={fmtMoney(normalizeNum(investment?.remaining_balance ?? investment?.amount_invested))} />
                <DetailRow label="Ciclos pagos" value={String(m.parcelasPagas)} valueColor="var(--accent-positive)" labelColor="var(--accent-positive)" />
                {m.parcelasAtrasadas > 0 && (
                  <DetailRow label="Ciclos em atraso" value={String(m.parcelasAtrasadas)} valueColor="var(--accent-danger)" labelColor="var(--accent-danger)" />
                )}
              </>
            ) : (
              <>
                <DetailRow label="Valor total do contrato" value={fmtMoney(contractTotal)} />
                <DetailRow label="Total de parcelas" value={String(totalInstallments)} />
                <DetailRow label="Parcelas pagas" value={String(m.parcelasPagas)} valueColor="var(--accent-positive)" labelColor="var(--accent-positive)" />
                {m.parcelasAtrasadas > 0 && (
                  <DetailRow label="Parcelas em atraso" value={String(m.parcelasAtrasadas)} valueColor="var(--accent-danger)" labelColor="var(--accent-danger)" />
                )}
                {m.parcelasPartiais > 0 && (
                  <DetailRow label="Parcelas parciais" value={String(m.parcelasPartiais)} valueColor="var(--accent-brass)" labelColor="var(--accent-brass)" />
                )}
                <DetailRow label="Quantidade restante" value={String(remainingCount)} />
              </>
            )}
            {activeInst.notes && (
              <DetailRow label="Observação" value={activeInst.notes} />
            )}
          </div>

          {/* Resumo section */}
          <div className="mt-5 rounded-xl p-4" style={{ background: 'var(--bg-soft)', border: '1px solid var(--border-subtle)' }}>
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Resumo do contrato</p>
              <button
                onClick={() => setShowHistory(true)}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white transition-colors"
                style={{ background: 'linear-gradient(135deg, #7B1FA2, #9C27B0)' }}
              >
                <Clock3 size={13} />
                Histórico
              </button>
            </div>
            <div className="space-y-2">
              {/* Total recebido (soma real de amount_paid) */}
              <div className="flex justify-between">
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                  Total recebido ({m.parcelasPagas} paga{m.parcelasPagas === 1 ? '' : 's'}{m.parcelasPartiais > 0 ? ` + ${m.parcelasPartiais} parcial${m.parcelasPartiais === 1 ? '' : 'is'}` : ''})
                </p>
                <p className="text-sm font-bold" style={{ color: 'var(--accent-positive)' }}>
                  {fmtMoney(m.totalRecebido)}
                </p>
              </div>

              {/* Encargos de atraso (apenas quando > 0) */}
              {m.fineAcumulada > 0 && (
                <div className="flex justify-between">
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    Encargos de atraso (multa + juros)
                  </p>
                  <p className="text-sm font-bold" style={{ color: 'var(--accent-brass)' }}>
                    {fmtMoney(m.fineAcumulada)}
                  </p>
                </div>
              )}

              {/* Saldo a receber — destaque */}
              <div className="flex justify-between pt-2 mt-1" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                  Saldo a receber ({remainingCount} {remainingCount === 1 ? unit : `${unit}s`})
                </p>
                <p className="text-base font-bold" style={{ color: 'var(--accent-danger)' }}>
                  {fmtMoney(saldoAReceber)}
                </p>
              </div>

              {/* Detalhe de principal pendente em contratos bullet/interest_only */}
              {m.principalAReceber > 0 && (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Inclui {fmtMoney(m.principalAReceber)} de principal pendente
                </p>
              )}

              {/* Indicador transitório enquanto busca irmãs faltantes */}
              {siblingsLoading && (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Atualizando saldo…
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Action Buttons — ocultos em modo somente leitura ────────────── */}
      {!readOnly && (
      <div className="shrink-0 flex flex-col gap-2 px-4 py-3" style={{ background: 'var(--bg-elevated)', borderTop: '1px solid var(--border-subtle)' }}>
        {/* Botão Só Juros — visível quando parcela tem juros e não está paga */}
        {!isPaid && normalizeNum(activeInst.amount_interest) > 0 && (
          <button
            onClick={() => onAction({ type: 'interest', installment: activeInst })}
            className="w-full flex items-center justify-center gap-2 rounded-xl py-2.5 font-bold active:scale-95 transition-all"
            style={{ background: 'rgba(202,176,122,0.15)', color: 'var(--accent-brass)', border: '1px solid rgba(202,176,122,0.30)' }}
          >
            <Percent size={16} />
            <span className="text-[0.7rem] font-bold">Só o Juros — {fmtMoney(Math.max(0, normalizeNum(activeInst.amount_interest) - normalizeNum(activeInst.interest_payments_total)))}</span>
          </button>
        )}
        <div className="flex items-stretch gap-2">
        {/* Parcela absorvida por falta (zerada, missed_at preenchido) */}
        {!!(activeInst as any).missed_at && isPaid && normalizeNum(activeInst.amount_total) === 0 ? (
          <button
            onClick={() => onAction({ type: 'revert_miss', installment: activeInst })}
            className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold text-white active:scale-95 transition-all"
            style={{ background: '#F44336' }}
          >
            <RefreshCw size={20} />
            <span className="text-[0.65rem] font-bold text-center leading-tight">Reverter Falta</span>
          </button>
        ) : !isPaid ? (
          <>
            <button
              onClick={() => onAction({ type: 'pay', installment: activeInst })}
              className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold text-white active:scale-95 transition-all"
              style={{ background: '#4CAF50' }}
            >
              <CheckCircle2 size={20} />
              <span className="text-[0.65rem] font-bold text-center leading-tight">Receber</span>
            </button>
            {/* BR-CNT-013: bullet não tem falta — sem pagamento o ciclo vai para atraso/rolagem */}
            {(activeInst as any).investment?.calculation_mode !== 'interest_only' && (
            <button
              onClick={() => onAction({ type: 'miss', installment: activeInst })}
              className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold text-white active:scale-95 transition-all"
              style={{ background: '#F44336' }}
            >
              <XCircle size={20} />
              <span className="text-[0.65rem] font-bold text-center leading-tight">Não Recebido</span>
            </button>
            )}
            <button
              onClick={() => onAction({ type: 'refinance', installment: activeInst })}
              className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold active:scale-95 transition-all"
              style={{ background: 'var(--bg-soft)', color: 'var(--text-secondary)' }}
            >
              <Calendar size={18} />
              <span className="text-[0.65rem] font-bold text-center leading-tight">Agendar</span>
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => onAction({ type: 'unpay', installment: activeInst })}
              className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold text-white active:scale-95 transition-all"
              style={{ background: '#F44336' }}
            >
              <XCircle size={20} />
              <span className="text-[0.65rem] font-bold text-center leading-tight">Reverter</span>
            </button>
            <button
              onClick={() => onAction({ type: 'pay', installment: activeInst })}
              className="flex-1 flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 font-bold active:scale-95 transition-all"
              style={{ background: 'var(--bg-soft)', color: 'var(--text-secondary)' }}
            >
              <FileText size={20} />
              <span className="text-[0.65rem] font-bold text-center leading-tight">Comprovante</span>
            </button>
          </>
        )}
        </div>
      </div>
      )}
    </div>
  );
};

// ── Detail row helper ─────────────────────────────────────────────────────────
const DetailRow: React.FC<{
  label: string;
  value: string;
  danger?: boolean;
  valueColor?: string;
  labelColor?: string;
}> = ({ label, value, danger, valueColor, labelColor }) => (
  <div className="flex items-start justify-between gap-3 py-1.5" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
    <p className="text-sm font-semibold shrink-0" style={{ color: labelColor || 'var(--text-primary)' }}>{label}</p>
    <p className="text-sm font-bold tabular-nums text-right" style={{ color: danger ? 'var(--accent-danger)' : valueColor || 'var(--text-primary)' }}>{value}</p>
  </div>
);

// ── Summary row helper (tela de conclusão) ────────────────────────────────────
const SummaryRow: React.FC<{ label: string; value: string; accent?: boolean; warn?: boolean }> = ({ label, value, accent, warn }) => (
  <div className="flex items-start justify-between gap-3">
    <p className="text-sm shrink-0" style={{ color: 'var(--text-muted)' }}>{label}</p>
    <p className="text-sm font-bold tabular-nums text-right" style={{ color: warn ? 'var(--accent-brass)' : accent ? 'var(--accent-positive)' : 'var(--text-primary)' }}>{value}</p>
  </div>
);

// ── InstallmentFormScreen ─────────────────────────────────────────────────────

interface InstallmentFormScreenProps {
  action: NonNullable<InstallmentAction>;
  tenant: Tenant | null;
  payerName?: string;
  onBack: () => void;
  onSuccess: () => void;
}

export const InstallmentFormScreen: React.FC<InstallmentFormScreenProps> = ({
  action, tenant, payerName, onBack, onSuccess,
}) => {
  const { activeCompany } = useCompanyContext();
  const online = useOnlineStatus();
  const { installment } = action;
  const outstanding = calcOutstanding(installment);

  const [amount, setAmount]           = useState('');
  const [newDate, setNewDate]         = useState('');
  const [dueDate, setDueDate]         = useState('');
  const [totalAmount, setTotalAmount] = useState('');
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [isReceiptMode, setIsReceiptMode] = useState(false);
  const [offlineQueued, setOfflineQueued] = useState<OfflinePaymentIntent | null>(null);
  const [paymentMethod, setPaymentMethod] = useState('PIX');
  // Dividir pagamento (v1): paymentMethod é a forma da parte 1; a parte 2 é o restante.
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splitMethod2, setSplitMethod2] = useState('PIX');
  const [splitAmount1, setSplitAmount1] = useState('');
  const [splitReceipt, setSplitReceipt] = useState<{ label: string; received: number; paidBefore: number; parts: Array<{ method: string; amount: number }>; applied?: number; surplus?: number; surplusDest?: string } | null>(null);
  const [ledgerWarning, setLedgerWarning] = useState<string | null>(null);
  // Comprovante reaberto de parcela já paga: forma(s) reais vindas do ledger/parcela (nunca o 'PIX' padrão da tela)
  const [reopenReceipt, setReopenReceipt] = useState<PaidReceiptInfo | null>(null);
  const [reopenPending, setReopenPending] = useState(false);
  // PAG-001 AC8: a baixa NÃO chama onSuccess na hora (o pai desmontaria o fluxo e o recibo nunca apareceria).
  // O onSuccess (refetch/update otimista) roda UMA vez quando o usuário fecha o recibo, ou ao desmontar.
  const successPendingRef = useRef(false);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const finishWithReceipt = () => { successPendingRef.current = true; setIsReceiptMode(true); };
  const closeReceipt = () => {
    if (successPendingRef.current) { successPendingRef.current = false; onSuccess(); }
    else onBack();
  };
  useEffect(() => () => {
    if (successPendingRef.current) { successPendingRef.current = false; onSuccessRef.current(); }
  }, []);

  // Pay step 2 state
  const [payStep, setPayStep]             = useState<1 | 'missed' | 2 | 'surplus'>(1);
  const [deferAction, setDeferAction]     = useState<'last' | 'next' | 'new'>('last');
  const [useInterest, setUseInterest]     = useState(false);
  const [interestPercent, setInterestPercent] = useState('');
  const [context, setContext]             = useState<{ nextInst: any; lastInst: any }>({ nextInst: null, lastInst: null });
  const [loadingContext, setLoadingContext] = useState(false);
  // Surplus state
  const [surplusAction, setSurplusAction]           = useState<SurplusAction>('next');
  const [pendingInstallments, setPendingInstallments] = useState<Array<{id: string; number: number; amount_total: number; amount_paid: number; fine_amount: number; interest_delay_amount: number}>>([]);
  const [showSpreadPreview, setShowSpreadPreview]   = useState(false);
  const [showNextPreview, setShowNextPreview]       = useState(false);
  const [showLastPreview, setShowLastPreview]       = useState(false);
  const [actionSummary, setActionSummary]           = useState<ActionSummary | null>(null);
  const [lateInstallments, setLateInstallments]     = useState<Array<{
    id: string; number: number; amount_total: number;
    amount_paid: number; fine_amount: number; interest_delay_amount: number;
    outstanding: number;
  }>>([]);
  const [showLatePreview, setShowLatePreview]       = useState(false);
  const [postLateAction, setPostLateAction]         = useState<SurplusAction>('next');

  // Miss form state
  const [missStep, setMissStep]           = useState<1 | 2>(1);
  const [missDeferAction, setMissDeferAction] = useState<'postpone' | 'last' | 'new'>('postpone');

  // Data real do pagamento
  const [paymentDate, setPaymentDate] = useState(() => getBrazilToday());

  // Pay-after-miss state
  const [useMissedInterest, setUseMissedInterest]   = useState(false);
  const [missedInterestRate, setMissedInterestRate] = useState('');
  const [deferredInstallment, setDeferredInstallment] = useState<{ id: string; number: number; amount_total: number; amount_principal: number; amount_interest: number } | null>(null);
  const [removeDeferral, setRemoveDeferral]         = useState(false);

  // Derived pay values
  // Dividir pagamento: arredonda UMA vez a centavos (o mesmo valor vai às RPCs, ao ledger e ao rateio). Sem dividir, valor inalterado.
  const parseAmount           = (raw: string) => { const n = parseFloat(raw); return splitEnabled && Number.isFinite(n) ? fromCents(toCents(n)) : n; };
  const amountVal             = parseAmount(amount) || 0;
  const remainder             = action.type === 'pay' ? Math.max(0, outstanding - amountVal) : 0;
  const surplus               = action.type === 'pay' ? Math.max(0, amountVal - outstanding) : 0;
  const isPartialPay          = amountVal > 0 && remainder > 0.01;
  const hasExcedente          = surplus > 0.01;
  const interestAmt           = useInterest && interestPercent ? remainder * (parseFloat(interestPercent) || 0) / 100 : 0;
  const remainderWithInterest = remainder + interestAmt;
  const discountPerInstallment = pendingInstallments.length > 0 ? surplus / pendingInstallments.length : 0;

  // ── Dividir pagamento (v1) ────────────────────────────────────────────────
  // Valida a divisão para o valor recebido. null = divisão desligada (caminho antigo, intocado).
  const resolveSplit = (totalValue: number):
    | { parts: PaymentPart[]; label: string; totalCents: number }
    | { error: string }
    | null => {
    if (!splitEnabled) return null;
    if (!online || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { error: 'Dividir pagamento exige conexão. Desfaça a divisão ou conecte-se para continuar.' };
    }
    if (installment.investment?.calculation_mode === 'interest_only') {
      return { error: 'Dividir pagamento ainda não está disponível para contratos bullet.' };
    }
    const totalCents = toCents(totalValue);
    const c1 = toCents(parseFloat(splitAmount1) || 0);
    const parts: PaymentPart[] = [
      { method: paymentMethod, cents: c1 },
      { method: splitMethod2, cents: totalCents - c1 },
    ];
    const err = validateSplit(parts, totalCents);
    if (err) return { error: err };
    return { parts, label: splitLabel(parts.map(p => p.method)), totalCents };
  };
  const splitState = splitEnabled ? resolveSplit(amountVal) : null;
  const splitPart2Cents = Math.max(0, toCents(amountVal) - toCents(parseFloat(splitAmount1) || 0));
  const splitBulletKnown = installment.investment?.calculation_mode === 'interest_only';

  // Grava as linhas do ledger de uma vez (BR-PAG-009: nunca silenciar). Falhou → aviso visível.
  const persistLedger = async (rows: LedgerRowSpec[]) => {
    const res = await logPaymentTransactions(rows);
    if (res.error) {
      logError('payment_transactions (dividir pagamento)', { message: res.error });
      setLedgerWarning('Baixa aplicada, mas o registro no caixa falhou. Avise o suporte antes de repetir a baixa.');
    }
  };

  // Guarda os dados do recibo ANTES da mutação local da baixa (paidBefore lê installment.amount_paid).
  // extra: baixa com sobra — aplicado nesta parcela, sobra e destino (o recibo precisa fechar a conta).
  const rememberReceipt = (
    label: string, parts: PaymentPart[], received: number,
    extra?: { applied: number; surplus: number; dest: string },
  ) =>
    setSplitReceipt({
      label,
      received,
      paidBefore: Number(installment.amount_paid) || 0,
      parts: orderParts(parts.map(p => ({ method: p.method, amount: p.cents / 100 }))),
      ...(extra ? { applied: extra.applied, surplus: extra.surplus, surplusDest: extra.dest } : {}),
    });
  const rememberSplitReceipt = (sp: { parts: PaymentPart[]; label: string }, received: number) =>
    rememberReceipt(sp.label, sp.parts, received);
  const lateResidualLabel = postLateAction === 'next' ? 'próxima parcela' : postLateAction === 'last' ? 'última parcela' : 'distribuída';

  // Detecção de pagamento atrasado
  const isLatePayment = action.type === 'pay' && installment.due_date && paymentDate > installment.due_date.split('T')[0];
  const lateDays = isLatePayment
    ? Math.ceil((new Date(paymentDate).getTime() - new Date(installment.due_date.split('T')[0]).getTime()) / 86400000)
    : 0;

  const activeSurplus = surplus;

  // Previews para next e last (múltiplas parcelas)
  const nextPreview = React.useMemo(() => {
    let rem = activeSurplus;
    const result: Array<{ id: string; number: number; outstanding: number; willPay: number; willFullyPay: boolean }> = [];
    for (const inst of pendingInstallments) {
      if (rem <= 0.009) break;
      const ost = Math.max(0, inst.amount_total + inst.fine_amount + inst.interest_delay_amount - inst.amount_paid);
      if (ost <= 0.009) continue;
      const willPay = Math.min(rem, ost);
      result.push({ id: inst.id, number: inst.number, outstanding: ost, willPay, willFullyPay: willPay >= ost - 0.009 });
      rem -= willPay;
    }
    return result;
  }, [pendingInstallments, activeSurplus]);

  const lastPreview = React.useMemo(() => {
    let rem = activeSurplus;
    const result: Array<{ id: string; number: number; outstanding: number; willPay: number; willFullyPay: boolean }> = [];
    for (const inst of [...pendingInstallments].reverse()) {
      if (rem <= 0.009) break;
      const ost = Math.max(0, inst.amount_total + inst.fine_amount + inst.interest_delay_amount - inst.amount_paid);
      if (ost <= 0.009) continue;
      const willPay = Math.min(rem, ost);
      result.push({ id: inst.id, number: inst.number, outstanding: ost, willPay, willFullyPay: willPay >= ost - 0.009 });
      rem -= willPay;
    }
    return result;
  }, [pendingInstallments, activeSurplus]);

  const latePaymentPreview = React.useMemo(() => {
    let remaining = surplus;
    return lateInstallments.map(inst => {
      const toPay = Math.min(remaining, inst.outstanding);
      remaining = Math.max(0, remaining - toPay);
      return { ...inst, willPay: toPay, willFullyPay: toPay >= inst.outstanding - 0.01 };
    }).filter(p => p.willPay > 0);
  }, [surplus, lateInstallments]);
  const latePaymentTotal = latePaymentPreview.reduce((s, p) => s + p.willPay, 0);
  const lateSurplusLeftover = Math.max(0, surplus - latePaymentTotal);

  useEffect(() => {
    setError(null); setIsReceiptMode(false); setOfflineQueued(null); setActionSummary(null);
    setReopenReceipt(null); setReopenPending(false);
    setPayStep(1); setDeferAction('last'); setUseInterest(false); setInterestPercent(''); setContext({ nextInst: null, lastInst: null });
    setSurplusAction('next'); setPendingInstallments([]); setShowSpreadPreview(false);
    setLateInstallments([]); setShowLatePreview(false); setPostLateAction('next');
    setMissStep(1); setMissDeferAction('postpone');
    setUseMissedInterest(false); setMissedInterestRate('');
    setDeferredInstallment(null); setRemoveDeferral(false);
    if (action.type === 'pay') {
      if (installment.status === 'paid') {
        setIsReceiptMode(true); setReopenPending(true);
        let cancelled = false;
        fetchPaidReceiptInfo(installment).then(info => { if (!cancelled) { setReopenReceipt(info); setReopenPending(false); } });
        return () => { cancelled = true; };
      }
      else { setAmount(outstanding.toFixed(2)); }
    } else if (action.type === 'refinance') {
      setAmount('0.00');
      setNewDate(addDaysBR(getBrazilToday(), 30));
    } else if (action.type === 'edit') {
      setTotalAmount(installment.amount_total.toString());
      setDueDate(installment.due_date ?? '');
    } else { setAmount(''); }
  }, [action]);

  const titles: Record<string, string> = {
    pay: 'Dar Baixa', unpay: 'Reverter Pagamento', miss: 'Registrar Falta',
    revert_miss: 'Reverter Falta',
    refinance: 'Renegociar Parcela', edit: 'Editar Parcela', interest: 'Pagar Só Juros',
  };

  const loadContext = async () => {
    setLoadingContext(true);
    const supabase = getSupabase(); if (!supabase) { setLoadingContext(false); return; }
    try {
      const { data } = await supabase
        .from('loan_installments')
        .select('id, number, amount_total, amount_paid, fine_amount, interest_delay_amount, due_date, status')
        .eq('investment_id', installment.investment_id)
        .neq('id', installment.id)
        .order('number', { ascending: true });
      if (data) {
        const rows = data as any[];
        const pending = rows.filter(r => ['pending', 'late', 'partial'].includes(r.status));
        const nextInst = rows.find(r => r.number > installment.number) ?? null;
        const lastInst = pending.length ? pending[pending.length - 1] : null;
        setContext({ nextInst, lastInst });
        if (lastInst) setDeferAction('last');
        else if (nextInst) setDeferAction('next');
        else setDeferAction('new');
        // Parcelas pendentes após a atual para surplus spread
        const pendingAfter = pending.filter(r => r.number > installment.number);
        setPendingInstallments(pendingAfter.map(r => ({ id: r.id, number: r.number, amount_total: r.amount_total, amount_paid: r.amount_paid || 0, fine_amount: r.fine_amount || 0, interest_delay_amount: r.interest_delay_amount || 0 })));
        // Parcelas atrasadas para surplus 'pay_late'
        // Usa comparação de data (igual à UI) para capturar 'partial' vencidas que o cron não promove a 'late'
        const todayYMD = getBrazilToday();
        const lateRows = rows.filter(r => {
          if (r.status === 'paid') return false;
          const ost = Math.max(0,
            (normalizeNum(r.amount_total) + normalizeNum(r.fine_amount || 0) + normalizeNum(r.interest_delay_amount || 0))
            - normalizeNum(r.amount_paid || 0)
          );
          return r.due_date < todayYMD && ost > 0.01;
        });
        const lateWithOutstanding = lateRows.map(r => {
          const ost = Math.max(0,
            (normalizeNum(r.amount_total) + normalizeNum(r.fine_amount || 0) + normalizeNum(r.interest_delay_amount || 0))
            - normalizeNum(r.amount_paid || 0)
          );
          return { id: r.id, number: r.number, amount_total: r.amount_total, amount_paid: r.amount_paid || 0, fine_amount: r.fine_amount || 0, interest_delay_amount: r.interest_delay_amount || 0, outstanding: ost };
        }).filter(r => r.outstanding > 0);
        setLateInstallments(lateWithOutstanding);
        if (lateWithOutstanding.length > 0) setSurplusAction('pay_late');
        else if (nextInst) setSurplusAction('next');
        else setSurplusAction('last');
      }
    } finally {
      setLoadingContext(false);
    }
  };

  const loadDeferredInstallment = async () => {
    const supabase = getSupabase(); if (!supabase) return;
    const { data } = await supabase
      .from('loan_installments')
      .select('id, number, amount_total, amount_principal, amount_interest, due_date')
      .eq('deferred_from_id', installment.id)
      .limit(1)
      .maybeSingle();
    if (data) setDeferredInstallment(data as any);
  };

  // Re-fetch parcela para evitar pagamento duplicado (dados stale em outra tela)
  const checkStaleAndRefresh = async (): Promise<boolean> => {
    const supabase = getSupabase(); if (!supabase) return false;
    const { data } = await supabase
      .from('loan_installments')
      .select('status, amount_paid, amount_total, fine_amount, interest_delay_amount')
      .eq('id', installment.id)
      .single();
    if (!data) return false;
    const freshOutstanding = Math.max(0,
      normalizeNum(data.amount_total) + normalizeNum(data.fine_amount) + normalizeNum(data.interest_delay_amount) - normalizeNum(data.amount_paid));
    if (data.status === 'paid' || freshOutstanding <= 0.01) {
      setError('Esta parcela já foi quitada (possivelmente em outra tela). Atualize a lista.');
      return false;
    }
    return true;
  };

  // CB-005: bullet interest_only → pay_bullet_interest_only com p_amount_paid
  const submitBulletPayment = async (val: number) => {
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      const { data, error: err } = await supabase.rpc('pay_bullet_interest_only', {
        p_installment_id: installment.id,
        p_paid_at:        paymentDate + 'T12:00:00',
        p_payment_method: paymentMethod,
        p_amount_paid:    val,
      });
      if (err) throw err;
      // CB-006: auditoria via RPC (payment_transactions + audit_events já gravados)
      // v47: pagar menos que o juros do ciclo deixa a parcela 'partial'. Espelhar o
      // que o RPC devolveu em vez de assumir 'paid'.
      const ret = (data ?? {}) as { installment_status?: string };
      const quitou = ret.installment_status !== 'partial';
      setActionSummary({ type: 'exact', paidAmount: val, installmentNumber: installment.number });
      installment.amount_paid = normalizeNum(installment.amount_paid) + val;
      installment.status      = quitou ? 'paid' : 'partial';
      if (quitou) installment.paid_at = paymentDate + 'T12:00:00';
      finishWithReceipt();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handlePayStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseAmount(amount);
    if (isNaN(val) || val <= 0) { setError('O valor deve ser maior que zero.'); return; }
    setError(null);
    if (splitEnabled) {
      const sp = resolveSplit(val);
      if (sp && 'error' in sp) { setError(sp.error); return; }
    }
    // CB-005/CB-007: contratos bullet roteiam para pay_bullet_interest_only.
    // CB-007: se investment não veio no join, busca calculation_mode como fallback.
    let calcMode = installment.investment?.calculation_mode;

    // Sem rede, só registramos a intenção simples que a RPC idempotente sabe
    // reproduzir. Nada de saldo, surplus, bullet ou deferimento no cliente.
    if (!online) {
      if (!calcMode) {
        setError('Os dados offline não informam o tipo deste contrato. Conecte-se antes de registrar esta baixa.');
        return;
      }
      if (calcMode === 'interest_only') {
        setError('Baixa Bullet exige conexão para calcular juros e principal no servidor.');
        return;
      }
      if (installment.missed_at) {
        setError('Parcela com falta registrada exige conexão para tratar o adiamento.');
        return;
      }
      if (hasExcedente) {
        setError('Valor excedente exige conexão para escolher o destino. Registre no máximo o saldo exibido.');
        return;
      }

      try {
        const investment = installment.investment as any;
        const intent = enqueueOfflinePayment({
          tenantId: installment.tenant_id || tenant?.id || '',
          installmentId: installment.id,
          investmentId: installment.investment_id,
          companyId: installment.company_id ?? null,
          installmentNumber: installment.number,
          debtorName: payerName || investment?.payer?.full_name || investment?.payer_name || 'Cliente',
          contractName: investment?.asset_name || installment.contract_name || 'Contrato',
          amount: val,
          paidAt: paymentDate + 'T12:00:00',
        });
        setOfflineQueued(intent);
      } catch (queueError: any) {
        setError(queueError?.message || 'Não foi possível salvar a baixa neste aparelho.');
      }
      return;
    }

    if (!calcMode && installment.investment_id) {
      const supabase = getSupabase();
      if (supabase) {
        const { data: invData } = await supabase
          .from('investments')
          .select('calculation_mode')
          .eq('id', installment.investment_id)
          .single();
        calcMode = invData?.calculation_mode ?? undefined;
      }
    }
    if (splitEnabled && !calcMode) {
      setError('Não consegui confirmar o tipo do contrato; tente de novo ou registre sem dividir.');
      return;
    }
    if (calcMode === 'interest_only') {
      if (splitEnabled) { setError('Dividir pagamento ainda não está disponível para contratos bullet.'); return; }
      if (!(await checkStaleAndRefresh())) return;
      await submitBulletPayment(val);
      return;
    }
    if (installment.missed_at) {
      await loadDeferredInstallment();
      setPayStep('missed');
      return;
    }
    if (hasExcedente) {
      await loadContext();
      setPayStep('surplus');
    } else if (isPartialPay) {
      await loadContext();
      setPayStep(2);
    } else {
      if (!(await checkStaleAndRefresh())) return;
      await submitPayment(val, null, 0);
    }
  };

  const handlePaySurplusStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(await checkStaleAndRefresh())) return;
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    const splitRes = resolveSplit(amountVal);
    if (splitRes && 'error' in splitRes) { setError(splitRes.error); setLoading(false); return; }
    const sp = splitRes && !('error' in splitRes) ? splitRes : null;
    try {
      const effectiveSurplus = surplus;
      const effectiveAction = surplusAction === 'pay_late' ? 'pay_late' : surplusAction;

      const paidAtTs = paymentDate + 'T12:00:00';

      // ── Dividir pagamento: mesmas RPCs com o total; só o ledger é repartido por forma ──
      if (sp) {
        const payCents = toCents(outstanding);
        const surplusCents = sp.totalCents - payCents;
        const ledgerBase = { tenant_id: installment.tenant_id, investment_id: installment.investment_id, installment_id: installment.id };
        const payNotes = `Pagamento integral ${fmtMoney(outstanding)} (parcela #${installment.number})`;
        const payBreakdown = calcBreakdown(installment, outstanding);
        const extraRows: LedgerRowSpec[] = [];
        let paidCurrent = false;
        let surplusLedgerCents = 0; // quanto do excedente foi de fato aplicado
        let surplusNotesFn: (amt: number) => string = () => '';
        let receiptDest = ''; // destino da sobra, para o recibo
        let ledgerFlushed = false;
        const flushLedger = async () => {
          if (!paidCurrent || ledgerFlushed) return;
          ledgerFlushed = true;
          const built = buildSplitLedgerRows({
            base: ledgerBase,
            parts: sp.parts,
            newId: newLedgerId,
            payment: { cents: payCents, breakdown: payBreakdown, notes: payNotes },
            surplus: surplusLedgerCents > 0 ? { cents: surplusLedgerCents, notes: surplusNotesFn } : undefined,
          });
          await persistLedger([...built.rows, ...extraRows]);
        };
        try {
          const { error: payErr } = await supabase.rpc('pay_installment', {
            p_installment_id: installment.id,
            p_amount_paid: outstanding,
            p_paid_at: paidAtTs,
          });
          if (payErr) throw payErr;
          paidCurrent = true;

          if (effectiveAction === 'pay_late') {
            const alloc0 = allocateWaterfall(sp.parts, [{ key: 'payment', cents: payCents }, { key: 'surplus', cents: surplusCents }]);
            const lateLabel = alloc0.surplus.length ? splitLabel(alloc0.surplus.map(l => l.method)) : sp.label;
            let remaining = surplus;
            const paidNumbers: number[] = [];
            surplusNotesFn = amt => `Excedente ${fmtMoney(amt)} → parcelas atrasadas #${paidNumbers.join(', #')}`;
            for (const late of latePaymentPreview) {
              if (remaining <= 0.01) break;
              const toPay = Math.min(remaining, late.outstanding);
              const { error: latePayErr } = await supabase.rpc('pay_installment', {
                p_installment_id: late.id,
                p_amount_paid: toPay,
                p_paid_at: paidAtTs,
              });
              if (latePayErr) throw latePayErr;
              const noteText = toPay >= late.outstanding - 0.01
                ? `Quitada com excedente da parcela #${installment.number}`
                : `Pgto parcial (${fmtMoney(toPay)}) com excedente da parcela #${installment.number}`;
              await supabase.from('loan_installments')
                .update({ notes: noteText, payment_method: lateLabel })
                .eq('id', late.id);
              extraRows.push(makeLedgerRow({ ...ledgerBase, installment_id: late.id }, newLedgerId(), {
                transaction_type: 'surplus_received',
                amount: toPay,
                related_installment_id: installment.id,
                related_installment_number: installment.number,
                payment_method: lateLabel,
                notes: noteText,
              }));
              paidNumbers.push(late.number);
              surplusLedgerCents += toCents(toPay);
              remaining -= toPay;
            }
            if (remaining <= 0.01) surplusLedgerCents = surplusCents;
            receiptDest = surplusDestText('pay_late', { lateNumbers: paidNumbers, residual: remaining > 0.01 ? lateResidualLabel : undefined });

            await supabase.from('loan_installments')
              .update({
                notes: `Excedente de ${fmtMoney(surplus)} → parcelas atrasadas #${paidNumbers.join(', #')}`,
                payment_method: sp.label,
              })
              .eq('id', installment.id);

            if (remaining > 0.01) {
              const { error: residualErr } = await supabase.rpc('apply_surplus_action', {
                p_installment_id: installment.id,
                p_surplus_amount: remaining,
                p_action: postLateAction as 'next' | 'last' | 'spread',
                p_paid_at: paidAtTs,
              });
              if (residualErr) throw residualErr;
              surplusLedgerCents = surplusCents;
              const residualLabel = postLateAction === 'next' ? 'próxima parcela'
                : postLateAction === 'last' ? 'última parcela' : 'distribuído';
              extraRows.push(makeLedgerRow(ledgerBase, newLedgerId(), {
                transaction_type: 'surplus_applied',
                amount: remaining,
                payment_method: lateLabel, // "Sobra de" não é contada pelo Caixa
                notes: `Sobra de ${fmtMoney(remaining)} após quitar atrasadas → ${residualLabel}`,
              }));
            }
            setActionSummary({
              type: 'surplus',
              paidAmount: outstanding,
              installmentNumber: installment.number,
              surplusAmount: surplus,
              surplusAction: 'pay_late',
              latePaidNumbers: paidNumbers,
            });
          } else {
            const { data: surplusLeftover, error: surplusErr } = await supabase.rpc('apply_surplus_action', {
              p_installment_id: installment.id,
              p_surplus_amount: effectiveSurplus,
              p_action: surplusAction as 'next' | 'last' | 'spread',
              p_paid_at: paidAtTs,
            });
            if (surplusErr) throw surplusErr;
            surplusLedgerCents = surplusCents;
            if (surplusLeftover > 0.01) console.warn('[apply_surplus_action] sobra não aplicada:', surplusLeftover);

            const surplusDestNum = surplusAction === 'next' ? context.nextInst?.number : surplusAction === 'last' ? context.lastInst?.number : undefined;
            receiptDest = surplusDestText(surplusAction as SurplusDestAction, { nextNumber: context.nextInst?.number, lastNumber: context.lastInst?.number, spreadCount: pendingInstallments.length });
            surplusNotesFn = amt => surplusAction === 'next'
              ? `Pago com excedente de ${fmtMoney(amt)} → descontado da parcela #${context.nextInst?.number}`
              : surplusAction === 'last'
              ? `Pago com excedente de ${fmtMoney(amt)} → descontado da parcela #${context.lastInst?.number}`
              : `Pago com excedente de ${fmtMoney(amt)} → distribuído em ${pendingInstallments.length} parcelas`;
            await supabase.from('loan_installments')
              .update({ payment_method: sp.label, notes: surplusNotesFn(effectiveSurplus) })
              .eq('id', installment.id);
            setActionSummary({
              type: 'surplus',
              paidAmount: outstanding,
              installmentNumber: installment.number,
              surplusAmount: effectiveSurplus,
              surplusAction,
              surplusDestNumber: surplusDestNum,
              surplusSpreadCount: pendingInstallments.length,
              discountPerInstallment,
            });
          }

          rememberReceipt(sp.label, sp.parts, amountVal, { applied: outstanding, surplus: surplusCents / 100, dest: receiptDest });
          installment.amount_paid = (installment.amount_paid || 0) + outstanding;
          installment.status = 'paid';
          installment.paid_at = paymentDate + 'T12:00:00';
          logEventFromSession({
            tenant_id: installment.tenant_id,
            event_category: 'payment',
            event_type: 'payment_confirmed',
            entity_type: 'loan_installment',
            entity_id: installment.id,
            context: {
              installment_number: installment.number, amount: amountVal, payment_method: sp.label,
              payment_parts: sp.parts.map(p => ({ method: p.method, amount: p.cents / 100 })),
            },
          });
          await flushLedger(); // grava o ledger antes do refetch do onSuccess
          finishWithReceipt();
        } catch (splitErr: any) {
          const naoAplicado = surplusCents - surplusLedgerCents;
          setError(parseSupabaseError(splitErr) + (paidCurrent && naoAplicado > 0
            ? ` A parcela #${installment.number} foi paga, mas ${fmtMoney(naoAplicado / 100)} do excedente NÃO foi aplicado. Confira o histórico antes de repetir.`
            : ''));
        } finally {
          // A fila do ledger é descarregada também em caso de exceção: o que foi aplicado fica registrado.
          await flushLedger();
        }
        return;
      }

      if (effectiveAction === 'pay_late') {
        // 1. Paga parcela atual
        const { error: payErr } = await supabase.rpc('pay_installment', {
          p_installment_id: installment.id,
          p_amount_paid: outstanding,
          p_paid_at: paidAtTs,
        });
        if (payErr) throw payErr;

        // 2. Iterar atrasadas em ordem
        let remaining = surplus;
        const paidNumbers: number[] = [];

        for (const late of latePaymentPreview) {
          if (remaining <= 0.01) break;
          const toPay = Math.min(remaining, late.outstanding);

          const { error: latePayErr } = await supabase.rpc('pay_installment', {
            p_installment_id: late.id,
            p_amount_paid: toPay,
            p_paid_at: paidAtTs,
          });
          if (latePayErr) throw latePayErr;

          const noteText = toPay >= late.outstanding - 0.01
            ? `Quitada com excedente da parcela #${installment.number}`
            : `Pgto parcial (${fmtMoney(toPay)}) com excedente da parcela #${installment.number}`;

          await supabase.from('loan_installments')
            .update({ notes: noteText, payment_method: paymentMethod })
            .eq('id', late.id);

          // Auditoria: log recebimento excedente na parcela atrasada
          logPaymentTransaction({
            tenant_id: installment.tenant_id,
            investment_id: installment.investment_id,
            installment_id: late.id,
            transaction_type: 'surplus_received',
            amount: toPay,
            related_installment_id: installment.id,
            related_installment_number: installment.number,
            payment_method: paymentMethod,
            notes: noteText,
          });

          paidNumbers.push(late.number);
          remaining -= toPay;
        }

        // Auditoria: log pagamento da parcela atual + excedente enviado
        const payBreakdown = calcBreakdown(installment, outstanding);
        logPaymentTransaction({
          tenant_id: installment.tenant_id,
          investment_id: installment.investment_id,
          installment_id: installment.id,
          transaction_type: 'payment',
          amount: outstanding,
          ...payBreakdown,
          payment_method: paymentMethod,
          notes: `Pagamento integral ${fmtMoney(outstanding)} (parcela #${installment.number})`,
        });
        logPaymentTransaction({
          tenant_id: installment.tenant_id,
          investment_id: installment.investment_id,
          installment_id: installment.id,
          transaction_type: 'surplus_applied',
          amount: surplus,
          payment_method: paymentMethod,
          notes: `Excedente ${fmtMoney(surplus)} → parcelas atrasadas #${paidNumbers.join(', #')}`,
        });

        // 3. Notes na parcela atual
        await supabase.from('loan_installments')
          .update({
            notes: `Excedente de ${fmtMoney(surplus)} → parcelas atrasadas #${paidNumbers.join(', #')}`,
            payment_method: paymentMethod,
          })
          .eq('id', installment.id);

        // 4. Se sobrou excedente → aplicar no destino já escolhido pelo usuário
        if (remaining > 0.01) {
          const { error: residualErr } = await supabase.rpc('apply_surplus_action', {
            p_installment_id: installment.id,
            p_surplus_amount: remaining,
            p_action: postLateAction as 'next' | 'last' | 'spread',
            p_paid_at: paidAtTs,
          });
          if (residualErr) throw residualErr;
          const residualLabel = postLateAction === 'next' ? 'próxima parcela'
            : postLateAction === 'last' ? 'última parcela' : 'distribuído';
          logPaymentTransaction({
            tenant_id: installment.tenant_id,
            investment_id: installment.investment_id,
            installment_id: installment.id,
            transaction_type: 'surplus_applied',
            amount: remaining,
            payment_method: paymentMethod,
            notes: `Sobra de ${fmtMoney(remaining)} após quitar atrasadas → ${residualLabel}`,
          });
        }

        // 5. Finalizar
        setActionSummary({
          type: 'surplus',
          paidAmount: outstanding,
          installmentNumber: installment.number,
          surplusAmount: surplus,
          surplusAction: 'pay_late',
          latePaidNumbers: paidNumbers,
        });
        rememberReceipt(paymentMethod, [], amountVal, {
          applied: outstanding, surplus,
          dest: surplusDestText('pay_late', { lateNumbers: paidNumbers, residual: remaining > 0.01 ? lateResidualLabel : undefined }),
        });
        installment.amount_paid = (installment.amount_paid || 0) + outstanding;
        installment.status = 'paid';
        installment.paid_at = paymentDate + 'T12:00:00';
        finishWithReceipt();
        return;
      }

      // ── Fluxo original (next/last/spread) ──────────────────────────────────
      const { error: payErr } = await supabase.rpc('pay_installment', {
        p_installment_id: installment.id,
        p_amount_paid: outstanding,
        p_paid_at: paidAtTs,
      });
      if (payErr) throw payErr;

      const { data: surplusLeftover, error: surplusErr } = await supabase.rpc('apply_surplus_action', {
        p_installment_id: installment.id,
        p_surplus_amount: effectiveSurplus,
        p_action: surplusAction as 'next' | 'last' | 'spread',
        p_paid_at: paidAtTs,
      });
      if (surplusErr) throw surplusErr;
      if (surplusLeftover > 0.01) console.warn('[apply_surplus_action] sobra não aplicada:', surplusLeftover);

      // Nota e resumo da ação
      const surplusDestNum = surplusAction === 'next' ? context.nextInst?.number : surplusAction === 'last' ? context.lastInst?.number : undefined;
      const surplusNotes = surplusAction === 'next'
        ? `Pago com excedente de ${fmtMoney(effectiveSurplus)} → descontado da parcela #${context.nextInst?.number}`
        : surplusAction === 'last'
        ? `Pago com excedente de ${fmtMoney(effectiveSurplus)} → descontado da parcela #${context.lastInst?.number}`
        : `Pago com excedente de ${fmtMoney(effectiveSurplus)} → distribuído em ${pendingInstallments.length} parcelas`;
      await supabase.from('loan_installments').update({ payment_method: paymentMethod, notes: surplusNotes }).eq('id', installment.id);

      // Auditoria: log pagamento + excedente (next/last/spread)
      const sBreakdown = calcBreakdown(installment, outstanding);
      logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'payment',
        amount: outstanding,
        ...sBreakdown,
        payment_method: paymentMethod,
        notes: `Pagamento integral ${fmtMoney(outstanding)} (parcela #${installment.number})`,
      });
      logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'surplus_applied',
        amount: effectiveSurplus,
        payment_method: paymentMethod,
        notes: surplusNotes,
      });

      setActionSummary({
        type: 'surplus',
        paidAmount: outstanding,
        installmentNumber: installment.number,
        surplusAmount: effectiveSurplus,
        surplusAction,
        surplusDestNumber: surplusDestNum,
        surplusSpreadCount: pendingInstallments.length,
        discountPerInstallment,
      });
      rememberReceipt(paymentMethod, [], amountVal, {
        applied: outstanding, surplus: effectiveSurplus,
        dest: surplusDestText(surplusAction as SurplusDestAction, { nextNumber: context.nextInst?.number, lastNumber: context.lastInst?.number, spreadCount: pendingInstallments.length }),
      });
      installment.amount_paid = (installment.amount_paid || 0) + outstanding;
      installment.status = 'paid';
      installment.paid_at = paymentDate + 'T12:00:00';
      finishWithReceipt();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleMissedStep = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseAmount(amount);
    setError(null);
    if (isNaN(val) || val <= 0) { setError('O valor deve ser maior que zero.'); return; }
    if (hasExcedente) { await loadContext(); setPayStep('surplus'); }
    else if (isPartialPay) { await loadContext(); setPayStep(2); }
    else { await submitPayment(val, null, 0); }
  };

  const handlePayStep2 = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseAmount(amount);
    const rate = useInterest ? parseFloat(interestPercent) || 0 : 0;
    await submitPayment(val, deferAction, rate);
  };

  const submitPayment = async (val: number, action2: 'last' | 'next' | 'new' | null, rate: number) => {
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    // Verificação anti-duplicidade (caso venha do handlePayStep2 ou handleMissedStep)
    if (!(await checkStaleAndRefresh())) { setLoading(false); return; }
    const splitRes = resolveSplit(val);
    if (splitRes && 'error' in splitRes) { setError(splitRes.error); setLoading(false); return; }
    const sp = splitRes && !('error' in splitRes) ? splitRes : null;
    const methodLabel = sp ? sp.label : paymentMethod;
    try {
      // Se houve falta com juros, aplicar interest_delay_amount antes do pagamento
      if (useMissedInterest && missedInterestRate) {
        const interestAmt = Math.round(normalizeNum(installment.amount_total) * parseFloat(missedInterestRate) / 100 * 100) / 100;
        await supabase.from('loan_installments')
          .update({ interest_delay_amount: normalizeNum(installment.interest_delay_amount) + interestAmt })
          .eq('id', installment.id);
      }

      const { error: err } = await supabase.rpc('pay_installment', { p_installment_id: installment.id, p_amount_paid: val, p_paid_at: paymentDate + 'T12:00:00' });
      if (err) throw err;
      if (action2) {
        const { error: deferErr } = await supabase.rpc('apply_remainder_action', {
          p_installment_id: installment.id,
          p_action: action2,
          p_interest_rate: rate,
        });
        if (deferErr) throw deferErr;
      }

      // Remover parcela postergada se solicitado
      if (removeDeferral && deferredInstallment) {
        await supabase.from('loan_installments')
          .update({
            amount_total:     Math.max(0, deferredInstallment.amount_total - normalizeNum(installment.amount_total)),
            amount_principal: Math.max(0, deferredInstallment.amount_principal - normalizeNum(installment.amount_principal)),
            amount_interest:  Math.max(0, deferredInstallment.amount_interest  - normalizeNum(installment.amount_interest)),
            deferred_from_id: null,
          })
          .eq('id', deferredInstallment.id);
      }

      // Limpar missed_at ao pagar
      if (installment.missed_at) {
        await supabase.from('loan_installments')
          .update({ missed_at: null })
          .eq('id', installment.id);
      }

      // Persiste método de pagamento (non-critical — ignora erro)
      await supabase.from('loan_installments').update({ payment_method: methodLabel }).eq('id', installment.id);
      const instOutstanding = calcOutstanding(installment);
      const isPartialPayment = val < instOutstanding - 0.01;
      // Nota e resumo da ação
      if (action2) {
        const destNum = action2 === 'next' ? context.nextInst?.number : action2 === 'last' ? context.lastInst?.number : undefined;
        const rem = Math.max(0, instOutstanding - val);
        const payNotes = action2 === 'new'
          ? `Pagamento parcial de ${fmtMoney(val)} · saldo ${fmtMoney(rem)} → nova parcela criada`
          : `Pagamento parcial de ${fmtMoney(val)} · saldo ${fmtMoney(rem)} → parcela #${destNum}`;
        await supabase.from('loan_installments').update({ notes: payNotes }).eq('id', installment.id);
        setActionSummary({ type: 'partial', paidAmount: val, installmentNumber: installment.number, remainder: rem, remainderDest: action2, remainderDestNumber: destNum });
      } else {
        setActionSummary({ type: 'exact', paidAmount: val, installmentNumber: installment.number });
      }

      // Dividir pagamento: ledger por forma, em lote (tudo ou nada, com retentativa idempotente)
      if (sp) {
        const rem = Math.max(0, instOutstanding - val);
        const built = buildSplitLedgerRows({
          base: { tenant_id: installment.tenant_id, investment_id: installment.investment_id, installment_id: installment.id },
          parts: sp.parts,
          newId: newLedgerId,
          payment: {
            cents: sp.totalCents,
            breakdown: calcBreakdown(installment, val),
            notes: isPartialPayment
              ? `Pagamento parcial ${fmtMoney(val)} de ${fmtMoney(instOutstanding)} (parcela #${installment.number})`
              : `Pagamento integral ${fmtMoney(val)} (parcela #${installment.number})`,
          },
          deferred: action2 ? {
            amount: rem,
            notes: `Saldo ${fmtMoney(rem)} diferido → ${action2 === 'new' ? 'nova parcela' : `parcela #${action2 === 'next' ? context.nextInst?.number : context.lastInst?.number}`}`,
          } : undefined,
        });
        rememberSplitReceipt(sp, val);
        await persistLedger(built.rows);
      }

      // Auditoria: log da transação de pagamento
      const breakdown = calcBreakdown(installment, val);
      if (!sp) logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'payment',
        amount: val,
        ...breakdown,
        payment_method: paymentMethod,
        notes: isPartialPayment
          ? `Pagamento parcial ${fmtMoney(val)} de ${fmtMoney(instOutstanding)} (parcela #${installment.number})`
          : `Pagamento integral ${fmtMoney(val)} (parcela #${installment.number})`,
      });

      // Auditoria: log do deferimento do saldo restante
      if (action2 && !sp) {
        const rem = Math.max(0, instOutstanding - val);
        logPaymentTransaction({
          tenant_id: installment.tenant_id,
          investment_id: installment.investment_id,
          installment_id: installment.id,
          transaction_type: 'deferred',
          amount: rem,
          notes: `Saldo ${fmtMoney(rem)} diferido → ${action2 === 'new' ? 'nova parcela' : `parcela #${action2 === 'next' ? context.nextInst?.number : context.lastInst?.number}`}`,
        });
      }

      installment.amount_paid = (installment.amount_paid || 0) + val;
      installment.status = isPartialPayment ? 'partial' : 'paid';
      if (!isPartialPayment) installment.paid_at = new Date().toISOString();

      // BR-SYS-008: log de evento de pagamento confirmado
      logEventFromSession({
        tenant_id: installment.tenant_id,
        event_category: 'payment',
        event_type: isPartialPayment ? 'payment_partial' : 'payment_confirmed',
        entity_type: 'loan_installment',
        entity_id: installment.id,
        context: {
          installment_number: installment.number, amount: val, payment_method: methodLabel,
          ...(sp ? { payment_parts: sp.parts.map(p => ({ method: p.method, amount: p.cents / 100 })) } : {}),
        },
      });

      finishWithReceipt();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleMiss = async () => {
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      const { error: err } = await supabase.rpc('mark_installment_missed', {
        p_installment_id: installment.id,
        p_defer_action: missDeferAction,
      });
      if (err) throw err;

      // Auditoria: log da falta registrada
      logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'missed',
        amount: calcOutstanding(installment),
        notes: `Falta registrada (parcela #${installment.number}) · ${
          missDeferAction === 'last' ? 'Valor acumulado na última parcela' :
          missDeferAction === 'new'  ? 'Parcela extra criada ao final do contrato' :
          'Vencimento adiado 1 mês'
        }`,
      });

      // BR-SYS-008
      logEventFromSession({
        tenant_id: installment.tenant_id,
        event_category: 'installment_admin',
        event_type: 'installment_missed_marked',
        entity_type: 'loan_installment',
        entity_id: installment.id,
        context: { installment_number: installment.number, defer_action: missDeferAction, outstanding: calcOutstanding(installment) },
      });

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleUnpay = async () => {
    // BR-PAG-012: reversão permitida apenas dentro de 72h do pagamento
    if (installment.paid_at) {
      const paidMs = new Date(installment.paid_at).getTime();
      const diffH  = (Date.now() - paidMs) / 3600000;
      if (diffH > 72) {
        setError('Reversão não permitida após 72 horas do pagamento. Contate o suporte para reversões manuais.');
        return;
      }
    }
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      // RPC com reversão em cascata: reverte excedentes, saldos diferidos e parcelas criadas
      const { error: err } = await supabase.rpc('revert_installment_payment', {
        p_installment_id: installment.id,
      });
      if (err) throw err;

      // BR-SYS-008
      logEventFromSession({
        tenant_id: installment.tenant_id,
        event_category: 'payment',
        event_type: 'payment_reversed',
        entity_type: 'loan_installment',
        entity_id: installment.id,
        before: { status: installment.status, amount_paid: installment.amount_paid, paid_at: installment.paid_at },
      });

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleRevertMiss = async () => {
    // BR-PAG-020: reversão de falta apenas dentro de 72h do missed_at
    if ((installment as any).missed_at) {
      const missedMs = new Date((installment as any).missed_at).getTime();
      const diffH = (Date.now() - missedMs) / 3600000;
      if (diffH > 72) {
        setError('Reversão não permitida após 72 horas da falta. Contate o suporte para reversões manuais.');
        return;
      }
    }
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      const { error: err } = await supabase.rpc('revert_installment_missed', {
        p_installment_id: installment.id,
      });
      if (err) throw err;

      logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'reversal',
        amount: 0,
        notes: `Reversão de falta (parcela #${installment.number})`,
      });

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleRefinance = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(amount);
    if (isNaN(val) || val < 0) { setError('Valor inválido.'); return; }
    if (!newDate) { setError('Selecione uma nova data.'); return; }
    // BR-PAG-011: pagamento mínimo e data futura obrigatória
    const outstanding = calcOutstanding(installment);
    const minPayment = Math.max(1.00, outstanding * 0.01);
    if (val < minPayment) { setError(`Valor mínimo de entrada: ${fmtMoney(minPayment)} (1% do saldo devedor).`); return; }
    const today = getBrazilToday();
    if (newDate <= today) { setError('A nova data de vencimento deve ser uma data futura.'); return; }
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      const { error: err } = await supabase.rpc('refinance_installment', { p_installment_id: installment.id, p_payment_amount: val, p_new_due_date: newDate });
      if (err) throw err;

      // Auditoria: log do refinanciamento
      const rfBreakdown = calcBreakdown(installment, val);
      logPaymentTransaction({
        tenant_id: installment.tenant_id,
        investment_id: installment.investment_id,
        installment_id: installment.id,
        transaction_type: 'payment',
        amount: val,
        ...rfBreakdown,
        notes: `Refinanciamento: entrada ${fmtMoney(val)}, nova data ${fmtDate(newDate)} (parcela #${installment.number})`,
      });

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(totalAmount);
    if (isNaN(val) || val <= 0) { setError('Valor inválido.'); return; }
    if (!dueDate) { setError('Data inválida.'); return; }
    // BR-PAG-013: data não pode ser passado; delta máximo de 50%
    const today = getBrazilToday();
    if (dueDate < today) { setError('A data de vencimento não pode ser uma data passada.'); return; }
    const original = normalizeNum(installment.amount_total);
    if (original > 0 && Math.abs(val - original) / original > 0.5) {
      setError(`Alteração de valor excede 50% do original (${fmtMoney(original)}). Reduza a alteração ou contate o suporte.`);
      return;
    }
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    try {
      const { error: err } = await supabase.rpc('admin_update_installment', { p_installment_id: installment.id, p_new_amount_total: val, p_new_due_date: dueDate });
      if (err) throw err;

      // BR-SYS-008 + BR-PAG-013: log de override admin com before/after
      logEventFromSession({
        tenant_id: installment.tenant_id,
        event_category: 'installment_admin',
        event_type: 'installment_overridden',
        entity_type: 'loan_installment',
        entity_id: installment.id,
        before: { amount_total: installment.amount_total, due_date: installment.due_date },
        after:  { amount_total: val, due_date: dueDate },
      });

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const handleInterest = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true); setError(null);
    const supabase = getSupabase(); if (!supabase) return;
    const interestDue = Math.max(0, normalizeNum(installment.amount_interest) - normalizeNum(installment.interest_payments_total));
    try {
      const { error: err } = await supabase.rpc('pay_bullet_interest_only', {
        p_installment_id: installment.id,
        p_paid_at: new Date().toISOString(),
        p_payment_method: 'PIX',
      });
      if (err) throw err;
      // CB-006: auditoria (bullet_interest + bullet_rollover) gravada pelo RPC

      onSuccess(); onBack();
    } catch (e: any) { setError(parseSupabaseError(e)); }
    finally { setLoading(false); }
  };

  const inputCls = "w-full bg-[color:var(--bg-soft)] border border-[color:var(--border-strong)] rounded-xl pr-4 py-3.5 text-[color:var(--text-primary)] font-mono text-lg outline-none focus:ring-2 transition-all";

  const ledgerWarningBlock = ledgerWarning && (
    <div role="alert" className="bg-[color:var(--accent-warning-subtle)] border border-[color:var(--accent-warning-border)] p-3 rounded-xl text-[color:var(--accent-warning)] text-xs flex items-center gap-2">
      <AlertTriangle size={14} className="shrink-0" /> {ledgerWarning}
    </div>
  );
  const errorBlock = (error || ledgerWarning) && (
    <>
      {error && (
        <div className="bg-[color:var(--accent-danger-subtle)] border border-[color:var(--accent-danger-border)] p-3 rounded-xl text-[color:var(--accent-danger)] text-xs flex items-center gap-2">
          <AlertTriangle size={14} /> {error}
        </div>
      )}
      {ledgerWarningBlock}
    </>
  );
  const splitFormaText = splitReceipt
    ? splitReceipt.parts.map(p => `${p.method} ${fmtMoney(p.amount)}`).join(' + ')
    : paymentMethod;

  if (offlineQueued) {
    return (
      <div className="flex h-full flex-col" style={{ background: 'var(--bg-base)' }}>
        <div className="flex items-center gap-3 border-b border-[color:var(--border-subtle)] px-4 py-4" style={{ background: 'var(--bg-elevated)' }}>
          <button onClick={onSuccess} className="rounded-full p-2 text-[color:var(--text-muted)] hover:bg-[color:var(--bg-soft)] transition-colors">
            <ArrowLeft size={20} />
          </button>
          <h2 className="type-subheading text-[color:var(--text-primary)]">Recebimento salvo</h2>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-8" data-testid="offline-payment-saved">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[rgba(240,180,41,0.14)] text-[color:var(--accent-brass)] ring-2 ring-[rgba(240,180,41,0.24)]">
            <CloudOff size={42} />
          </div>
          <div className="max-w-sm text-center">
            <p className="text-lg font-bold text-[color:var(--text-primary)]">
              {fmtMoney(offlineQueued.amount)} registrado neste aparelho
            </p>
            <p className="mt-2 text-sm leading-relaxed text-[color:var(--text-muted)]">
              Ainda não é uma baixa confirmada. O servidor aplicará este recebimento automaticamente quando a conexão voltar.
            </p>
          </div>
          <div className="w-full rounded-2xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] p-5 space-y-3">
            <SummaryRow label="Cliente" value={offlineQueued.debtorName} />
            <SummaryRow label="Parcela" value={`#${offlineQueued.installmentNumber}`} />
            <SummaryRow label="Recebido" value={fmtMoney(offlineQueued.amount)} accent />
            <SummaryRow label="Situação" value="Aguardando envio" warn />
          </div>
          <button
            onClick={onSuccess}
            className="type-label w-full rounded-2xl py-4 text-[color:var(--accent-brass)] ring-1 ring-[rgba(240,180,41,0.24)] transition-all active:scale-95"
            style={{ background: 'rgba(240,180,41,0.12)' }}
          >
            Voltar para cobranças
          </button>
        </div>
      </div>
    );
  }

  if (isReceiptMode && reopenPending) {
    return (
      <div className="flex h-full items-center justify-center" style={{ background: 'var(--bg-base)' }}>
        <Loader2 size={28} className="animate-spin text-[color:var(--text-muted)]" />
      </div>
    );
  }
  if (isReceiptMode && tenant) {
    const rc = splitReceipt ?? reopenReceipt;
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 border-b border-[color:var(--border-subtle)] px-4 py-4">
          <button onClick={closeReceipt} className="rounded-full p-2 text-[color:var(--text-muted)] hover:bg-[color:var(--bg-soft)] transition-colors"><ArrowLeft size={20} /></button>
          <h2 className="type-subheading text-[color:var(--text-primary)]">Comprovante</h2>
        </div>
        {ledgerWarningBlock}
        <div className="flex-1 overflow-y-auto" style={{ background: "#0a0a0f" }}>
          <ReceiptTemplate installment={installment} tenant={tenant} companyName={activeCompany?.name}
            paymentMethod={rc ? rc.label : paymentMethod}
            paymentParts={rc?.parts} receivedAmount={rc?.received} paidBeforeAmount={rc?.paidBefore}
            appliedAmount={rc?.applied} surplusAmount={rc?.surplus} surplusDest={rc?.surplusDest}
            payerName={payerName || (installment as any).investment?.payer?.full_name} onClose={closeReceipt} />
        </div>
      </div>
    );
  }
  if (isReceiptMode) {
    const sm = actionSummary;
    return (
      <div className="flex h-full flex-col" style={{ background: 'var(--bg-base)' }}>
        <div className="flex items-center gap-3 border-b border-[color:var(--border-subtle)] px-4 py-4" style={{ background: 'var(--bg-elevated)' }}>
          <button onClick={closeReceipt} className="rounded-full p-2 text-[color:var(--text-muted)] hover:bg-[color:var(--bg-soft)] transition-colors"><ArrowLeft size={20} /></button>
          <h2 className="type-subheading text-[color:var(--text-primary)]">Baixa Confirmada</h2>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center gap-6 px-6 py-8">
          {/* Ícone animado */}
          <div className="flex h-20 w-20 items-center justify-center rounded-full" style={{ background: 'rgba(52,211,153,0.12)', border: '2px solid rgba(52,211,153,0.3)' }}>
            <CheckCircle2 size={48} className="text-[color:var(--accent-positive)]" />
          </div>

          {/* Título */}
          <div className="text-center">
            <p className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
              Parcela #{sm?.installmentNumber ?? installment.number} · Baixa confirmada
            </p>
          </div>

          {/* Card de detalhes */}
          <div className="w-full rounded-2xl p-5 space-y-3" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
            {sm?.type === 'exact' && (
              <>
                <SummaryRow label="Parcela quitada" value={`#${sm.installmentNumber}`} />
                <div style={{ height: 1, background: 'var(--border-subtle)' }} />
                <SummaryRow label="Valor recebido" value={fmtMoney(sm.paidAmount)} accent />
                <SummaryRow label="Forma" value={splitFormaText} />
              </>
            )}
            {sm?.type === 'partial' && (
              <>
                <SummaryRow label="Recebido" value={fmtMoney(sm.paidAmount)} accent />
                <SummaryRow label="Saldo restante" value={fmtMoney(sm.remainder ?? 0)} warn />
                <div style={{ height: 1, background: 'var(--border-subtle)' }} />
                <SummaryRow
                  label="Adicionado em"
                  value={sm.remainderDest === 'new' ? 'Nova parcela criada' : `Parcela #${sm.remainderDestNumber}`}
                />
              </>
            )}
            {sm?.type === 'surplus' && (
              <>
                <SummaryRow label="Recebido" value={fmtMoney(sm.paidAmount + (sm.surplusAmount ?? 0))} />
                <SummaryRow label="Parcela quitada" value={fmtMoney(sm.paidAmount)} accent />
                <SummaryRow label="Excedente" value={fmtMoney(sm.surplusAmount ?? 0)} />
                <div style={{ height: 1, background: 'var(--border-subtle)' }} />
                <SummaryRow
                  label="Aplicado em"
                  value={
                    sm.surplusAction === 'pay_late'
                      ? `${sm.latePaidNumbers?.length} parcela(s) atrasada(s) (#${sm.latePaidNumbers?.join(', #')})`
                      : sm.surplusAction === 'spread'
                      ? `${sm.surplusSpreadCount} parcelas (−${fmtMoney(sm.discountPerInstallment ?? 0)} cada)`
                      : `Parcela #${sm.surplusDestNumber}`
                  }
                  accent
                />
              </>
            )}
            {splitReceipt && sm?.type !== 'exact' && <SummaryRow label="Forma" value={splitFormaText} />}
            {!sm && (
              <SummaryRow label="Pagamento registrado" value="com sucesso" accent />
            )}
            {ledgerWarningBlock}
          </div>

          <button
            onClick={onBack}
            className="type-label w-full rounded-2xl py-4 transition-all active:scale-95"
            style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
          >
            Fechar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[color:var(--bg-elevated)]">
      <div className="flex items-center gap-3 border-b border-[color:var(--border-subtle)] px-4 py-4 shrink-0">
        <button onClick={onBack} className="rounded-full p-2 text-[color:var(--text-muted)] hover:bg-[color:var(--bg-soft)] transition-colors"><ArrowLeft size={20} /></button>
        <h2 className="type-subheading text-[color:var(--text-primary)]">{titles[action.type]}</h2>
      </div>

      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="panel-card rounded-2xl p-4">
          <p className="type-label text-[color:var(--text-faint)]">
            Parcela {installment.number} · Venc. {fmtDate(installment.due_date)}
          </p>
          {/* BUL-003: em "Pagar Só Juros" o topo é o valor a pagar do ciclo (juros + multa/mora - pago), só exibição */}
          {action.type === 'interest' ? (
            <>
              <p className="type-label text-[color:var(--accent-brass)]/80 mt-2">Juros a pagar</p>
              <p className="type-metric-xl text-[color:var(--text-primary)]" data-testid="interest-only-header-due">
                {fmtMoney(calcDueOutstanding(installment, 'interest_only'))}
              </p>
            </>
          ) : (
            <p className="type-metric-xl text-[color:var(--text-primary)] mt-1">{fmtMoney(outstanding)}</p>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-8">
        {action.type === 'pay' && payStep === 1 && (
          <form onSubmit={handlePayStep1} className="space-y-4 pt-2">
            {!online && (
              <div className="flex items-start gap-2 rounded-xl border border-[rgba(240,180,41,0.24)] bg-[rgba(240,180,41,0.10)] p-3 text-xs leading-relaxed text-[color:var(--accent-brass)]">
                <CloudOff size={15} className="mt-0.5 shrink-0" />
                <span>Sem conexão: o recebimento ficará salvo neste aparelho. O saldo só muda depois da confirmação do servidor.</span>
              </div>
            )}
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Valor Recebido (R$)</label>
              <div className="relative">
                <DollarSign size={16} className="absolute left-4 top-4 text-[color:var(--accent-positive)]" />
                <input type="number" step="0.01" inputMode="decimal" required value={amount}
                  onChange={e => { setAmount(e.target.value); setError(null); }}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
              {isPartialPay && (
                <div className="mt-2 flex items-center justify-between bg-[color:var(--accent-warning-subtle)] border border-[color:var(--accent-warning-border)] rounded-xl px-4 py-2.5">
                  <div className="flex items-center gap-2 text-[color:var(--accent-warning)]">
                    <AlertTriangle size={13} className="shrink-0"/>
                    <span className="type-caption font-bold">Faltam</span>
                  </div>
                  <span className="type-metric-sm text-[color:var(--accent-warning)]">{fmtMoney(remainder)}</span>
                </div>
              )}
              {hasExcedente && (
                <div className="mt-2 flex items-center justify-between bg-[color:var(--accent-green-subtle)] border border-[color:var(--accent-positive-border)] rounded-xl px-4 py-2.5">
                  <div className="flex items-center gap-2 text-[color:var(--accent-positive)]">
                    <CheckCircle2 size={13} className="shrink-0"/>
                    <span className="type-caption font-bold">Excedente</span>
                  </div>
                  <span className="type-metric-sm text-[color:var(--accent-positive)]">{fmtMoney(surplus)}</span>
                </div>
              )}
            </div>
            {splitEnabled && (
              <div className="space-y-3 rounded-2xl p-4" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }} data-testid="split-payment">
                <div className="flex items-center justify-between">
                  <label className="block type-label text-[color:var(--text-faint)]">Dividir pagamento</label>
                  <button type="button" onClick={() => setSplitEnabled(false)}
                    className="type-caption text-[color:var(--text-muted)] underline">Desfazer divisão</button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select aria-label="Forma da parte 1" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}
                    className="w-full bg-[color:var(--bg-soft)] border border-[color:var(--border-strong)] rounded-xl px-3 py-3 text-[color:var(--text-primary)] outline-none text-sm">
                    {SPLIT_METHOD_OPTIONS.filter(m => m !== splitMethod2).map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <input aria-label="Valor da parte 1" type="number" step="0.01" min="0" inputMode="decimal" value={splitAmount1}
                    onChange={e => { setSplitAmount1(e.target.value); setError(null); }} placeholder="0,00"
                    className="w-full bg-[color:var(--bg-soft)] border border-[color:var(--border-strong)] rounded-xl px-3 py-3 text-[color:var(--text-primary)] font-mono outline-none text-sm" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select aria-label="Forma da parte 2" value={splitMethod2} onChange={e => setSplitMethod2(e.target.value)}
                    className="w-full bg-[color:var(--bg-soft)] border border-[color:var(--border-strong)] rounded-xl px-3 py-3 text-[color:var(--text-primary)] outline-none text-sm">
                    {SPLIT_METHOD_OPTIONS.filter(m => m !== paymentMethod).map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <div aria-label="Valor da parte 2 (restante)" className="w-full rounded-xl px-3 py-3 font-mono text-sm text-[color:var(--text-muted)]"
                    style={{ background: 'var(--bg-soft)', border: '1px dashed var(--border-strong)' }}>
                    {fmtMoney(splitPart2Cents / 100)} <span className="type-caption">restante</span>
                  </div>
                </div>
                {splitState && 'error' in splitState
                  ? (splitAmount1 !== '' || !online) && (
                      <p className="type-caption text-[color:var(--accent-warning)]">{splitState.error}</p>
                    )
                  : splitState && 'parts' in splitState && (
                      <p className="type-caption text-[color:var(--accent-positive)]">
                        {splitState.parts.map(p => `${p.method} ${fmtMoney(p.cents / 100)}`).join(' + ')} = {fmtMoney(amountVal)}
                      </p>
                    )}
              </div>
            )}
            {!splitEnabled && (
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Forma de Pagamento</label>
              <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}
                className="w-full bg-[color:var(--bg-soft)] border border-[color:var(--border-strong)] rounded-xl px-4 py-3.5 text-[color:var(--text-primary)] outline-none focus:ring-2 focus:ring-[color:var(--accent-steel)] transition-all text-sm">
                <option value="PIX">PIX</option>
                <option value="Dinheiro">Dinheiro</option>
                <option value="Transferência Bancária">Transferência Bancária</option>
                <option value="Boleto Bancário">Boleto Bancário</option>
                <option value="Cartão">Cartão</option>
                <option value="Cheque">Cheque</option>
              </select>
              {!online ? (
                <p className="mt-2 type-caption text-[color:var(--text-faint)]">Dividir pagamento exige conexão.</p>
              ) : splitBulletKnown ? (
                <p className="mt-2 type-caption text-[color:var(--text-faint)]">Dividir pagamento ainda não está disponível para bullet.</p>
              ) : (
                <button type="button" data-testid="split-payment-toggle"
                  onClick={() => {
                    const m1 = paymentMethod === 'PIX' ? 'Dinheiro' : paymentMethod;
                    setPaymentMethod(m1);
                    setSplitMethod2(m1 === 'PIX' ? 'Dinheiro' : 'PIX');
                    setSplitAmount1('');
                    setSplitEnabled(true);
                  }}
                  className="mt-2 type-caption text-[color:var(--accent-steel)] underline">
                  Dividir pagamento (parte em dinheiro, parte em PIX)
                </button>
              )}
            </div>
            )}
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Data do Pagamento</label>
              <div className="relative">
                <Calendar size={16} className="absolute left-4 top-4 text-[color:var(--text-muted)]" />
                <input type="date" max={getBrazilToday()} value={paymentDate} onChange={e => setPaymentDate(e.target.value)}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
            </div>
            {isLatePayment && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-[color:var(--accent-warning-subtle)] border border-[color:var(--accent-warning-border)] text-[color:var(--accent-warning)] text-xs">
                <AlertTriangle size={14} className="shrink-0" />
                <span>Pagamento <strong>{lateDays} dia(s)</strong> após o vencimento ({fmtDate(installment.due_date)})</span>
              </div>
            )}
            {errorBlock}
            <button type="submit" disabled={loading || loadingContext}
              className="type-label w-full rounded-xl bg-[rgba(52,211,153,0.12)] py-4 text-[color:var(--accent-positive)] ring-1 ring-[rgba(52,211,153,0.2)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading || loadingContext ? <Loader2 className="animate-spin" size={18} /> : (isPartialPay || hasExcedente) ? <ArrowRight size={18} /> : <CheckCircle2 size={18} />}
              {loading || loadingContext ? 'Aguarde...'
                : !online ? 'Salvar recebimento neste aparelho'
                : isPartialPay ? `Próximo — destinar ${fmtMoney(remainder)} →`
                : hasExcedente ? `Próximo — aplicar excedente ${fmtMoney(surplus)}`
                : 'Confirmar Recebimento'}
            </button>
          </form>
        )}

        {action.type === 'pay' && payStep === 2 && (
          <form onSubmit={handlePayStep2} className="space-y-4 pt-2">
            {/* Resumo do pagamento parcial */}
            <div className="flex items-center justify-between rounded-2xl bg-[color:var(--accent-warning-subtle)] border border-[color:var(--accent-warning-border)] px-4 py-3">
              <div>
                <p className="type-label text-[color:var(--accent-warning)] mb-0.5">Faltam</p>
                <p className="type-metric-md text-[color:var(--text-primary)]">{fmtMoney(remainder)}</p>
              </div>
              <div className="text-right">
                <p className="type-label text-[color:var(--text-faint)]">Recebido</p>
                <p className="type-metric-sm text-[color:var(--accent-positive)]">{fmtMoney(amountVal)}</p>
              </div>
            </div>

            <p className="type-label text-[color:var(--text-faint)] text-center">Como tratar o saldo restante?</p>

            {/* Opções de destino */}
            <div className="space-y-2">
              {([
                { id: 'last' as const, icon: <ArrowDownToLine size={15}/>, label: 'Última parcela',  sublabel: context.lastInst ? `Parcela #${context.lastInst.number} · ${fmtMoney(context.lastInst.amount_total)} → ${fmtMoney(context.lastInst.amount_total + remainderWithInterest)}` : 'Acumular na última parcela pendente' },
                { id: 'next' as const, icon: <ArrowRight size={15}/>,       label: 'Próxima parcela', sublabel: context.nextInst ? `Parcela #${context.nextInst.number} · ${fmtMoney(context.nextInst.amount_total)} → ${fmtMoney(context.nextInst.amount_total + remainderWithInterest)}` : 'Adicionar à parcela seguinte' },
                { id: 'new'  as const, icon: <Plus size={15}/>,              label: 'Nova parcela extra', sublabel: 'Será criada 30 dias após a última' },
              ] as const).map(opt => (
                <button key={opt.id} type="button" onClick={() => setDeferAction(opt.id)}
                  className={`w-full p-3.5 rounded-2xl border text-left transition-all ${deferAction === opt.id ? 'border-[rgba(52,211,153,0.4)] bg-[rgba(52,211,153,0.08)] ring-1 ring-[rgba(52,211,153,0.15)]' : 'border-[color:var(--border-subtle)] bg-[color:var(--bg-soft)] hover:border-[color:var(--border-strong)]'}`}>
                  <div className="flex items-start gap-3">
                    <div className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors ${deferAction === opt.id ? 'border-[color:var(--accent-positive)]' : 'border-[color:var(--border-strong)]'}`}>
                      {deferAction === opt.id && <div className="h-2 w-2 rounded-full bg-[color:var(--accent-positive)]"/>}
                    </div>
                    <span className={`shrink-0 mt-0.5 ${deferAction === opt.id ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--text-muted)]'}`}>{opt.icon}</span>
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-bold leading-tight ${deferAction === opt.id ? 'text-[color:var(--text-primary)]' : 'text-[color:var(--text-secondary)]'}`}>{opt.label}</p>
                      <p className="type-caption text-[color:var(--text-faint)] mt-0.5 leading-tight truncate">{opt.sublabel}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={`type-metric-sm ${deferAction === opt.id ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--text-muted)]'}`}>+{fmtMoney(remainderWithInterest)}</p>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Juros sobre o restante */}
            <div className="rounded-2xl bg-[color:var(--bg-soft)] border border-[color:var(--border-subtle)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="type-label text-[color:var(--text-faint)] flex items-center gap-1.5">
                  <TrendingUp size={12}/> Juros sobre o restante
                </span>
                <div className="flex rounded-lg overflow-hidden border border-[color:var(--border-subtle)] type-label uppercase">
                  <button type="button" onClick={() => { setUseInterest(false); setInterestPercent(''); }}
                    className={`px-3 py-1.5 transition-colors ${!useInterest ? 'bg-[color:var(--bg-elevated)] text-[color:var(--text-primary)]' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Sem juros
                  </button>
                  <button type="button" onClick={() => setUseInterest(true)}
                    className={`px-3 py-1.5 transition-colors ${useInterest ? 'bg-amber-600 text-white' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Com juros
                  </button>
                </div>
              </div>
              {useInterest && (
                <div className="flex items-center gap-3">
                  <div className="relative flex-1">
                    <Percent size={14} className="absolute left-3 top-3 text-[color:var(--accent-warning)]"/>
                    <input type="number" step="0.01" min="0" max="100" value={interestPercent}
                      onChange={e => setInterestPercent(e.target.value)} placeholder="ex: 2,5"
                      className="w-full bg-[color:var(--bg-base)] border border-amber-700/40 rounded-xl pl-9 pr-4 py-2.5 text-[color:var(--text-primary)] font-mono text-sm outline-none focus:ring-2 focus:ring-[color:var(--accent-steel)] transition-all"/>
                  </div>
                  <span className="text-xs text-[color:var(--text-muted)] shrink-0">% ao mês</span>
                </div>
              )}
            </div>

            {errorBlock}

            <div className="flex gap-2">
              <button type="button" onClick={() => setPayStep(1)}
                className="type-label flex-1 rounded-xl bg-[color:var(--bg-soft)] py-3.5 text-[color:var(--text-muted)] ring-1 ring-[color:var(--border-subtle)] flex items-center justify-center gap-1.5 transition-colors hover:bg-[color:var(--bg-elevated)]">
                <ChevronLeft size={14}/> Voltar
              </button>
              <button type="submit" disabled={loading || (useInterest && !interestPercent)}
                className="type-label flex-[2] rounded-xl bg-[rgba(52,211,153,0.12)] py-3.5 text-[color:var(--accent-positive)] ring-1 ring-[rgba(52,211,153,0.2)] active:scale-95 transition-all flex items-center justify-center gap-2">
                {loading ? <Loader2 className="animate-spin" size={16}/> : <CheckCircle2 size={16}/>}
                {loading ? 'Processando...' : 'Confirmar tudo'}
              </button>
            </div>
          </form>
        )}

        {action.type === 'pay' && payStep === 'surplus' && (
          <form onSubmit={handlePaySurplusStep} className="space-y-4 pt-2">
            {/* Resumo do excedente */}
            <div className="flex items-center justify-between rounded-2xl bg-[color:var(--accent-green-subtle)] border border-[color:var(--accent-positive-border)] px-4 py-3">
              <div>
                <p className="type-label text-[color:var(--accent-positive)] mb-0.5">Excedente</p>
                <p className="type-metric-md text-[color:var(--accent-positive)]">{fmtMoney(activeSurplus)}</p>
              </div>
              <div className="text-right">
                <p className="type-label text-[color:var(--text-faint)]">Parcela paga</p>
                <p className="type-metric-sm text-[color:var(--accent-positive)]">{fmtMoney(outstanding)}</p>
              </div>
            </div>

            <p className="type-label text-[color:var(--text-faint)] text-center">
              O que fazer com o valor excedente?
            </p>

            <div className="space-y-2">
              {([
                {
                  id: 'next' as SurplusAction,
                  icon: <ArrowRight size={15}/>,
                  label: nextPreview.length > 1 ? 'Próximas parcelas' : 'Próxima parcela',
                  sublabel: nextPreview.length > 1
                    ? `${nextPreview.filter(p => p.willFullyPay).length} quitadas · ${pendingInstallments.length - nextPreview.filter(p => p.willFullyPay).length} restantes`
                    : context.nextInst
                      ? `Parcela #${context.nextInst.number} · ${fmtMoney(context.nextInst.amount_total)} → ${fmtMoney(Math.max(0, context.nextInst.amount_total - activeSurplus))}`
                      : 'Descontar da parcela seguinte',
                },
                {
                  id: 'last' as SurplusAction,
                  icon: <ArrowDownToLine size={15}/>,
                  label: lastPreview.length > 1 ? 'Últimas parcelas' : 'Última parcela',
                  sublabel: lastPreview.length > 1
                    ? `${lastPreview.filter(p => p.willFullyPay).length} quitadas · ${pendingInstallments.length - lastPreview.filter(p => p.willFullyPay).length} restantes`
                    : context.lastInst
                      ? `Parcela #${context.lastInst.number} · ${fmtMoney(context.lastInst.amount_total)} → ${fmtMoney(Math.max(0, context.lastInst.amount_total - activeSurplus))}`
                      : 'Descontar da última parcela do contrato',
                },
                {
                  id: 'spread' as SurplusAction,
                  icon: <Layers size={15}/>,
                  label: 'Diminuir contrato',
                  sublabel: pendingInstallments.length > 0
                    ? `${pendingInstallments.length} parcelas · desconto de ${fmtMoney(discountPerInstallment)} cada`
                    : 'Distribuir entre parcelas restantes',
                },
                ...(lateInstallments.length > 0 ? [{
                  id: 'pay_late' as SurplusAction,
                  icon: <RefreshCw size={15}/>,
                  label: 'Quitar parcelas atrasadas',
                  sublabel: `${latePaymentPreview.length} ${latePaymentPreview.length === 1 ? 'parcela' : 'parcelas'} · total ${fmtMoney(latePaymentTotal)}`
                    + (lateSurplusLeftover > 0.01 ? ` · sobra ${fmtMoney(lateSurplusLeftover)}` : ''),
                }] : []),
              ]).map(opt => (
                <div key={opt.id} className={`w-full rounded-2xl border transition-all ${surplusAction === opt.id ? 'border-[rgba(52,211,153,0.4)] bg-[rgba(52,211,153,0.08)] ring-1 ring-[rgba(52,211,153,0.15)]' : 'border-[color:var(--border-subtle)] bg-[color:var(--bg-soft)]'}`}>
                  <button type="button" onClick={() => setSurplusAction(opt.id)} className="w-full p-3.5 text-left">
                    <div className="flex items-start gap-3">
                      <div className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors ${surplusAction === opt.id ? 'border-[color:var(--accent-positive)]' : 'border-[color:var(--border-strong)]'}`}>
                        {surplusAction === opt.id && <div className="h-2 w-2 rounded-full bg-[color:var(--accent-positive)]"/>}
                      </div>
                      <span className={`shrink-0 mt-0.5 ${surplusAction === opt.id ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--text-muted)]'}`}>{opt.icon}</span>
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-bold leading-tight ${surplusAction === opt.id ? 'text-[color:var(--text-primary)]' : 'text-[color:var(--text-secondary)]'}`}>{opt.label}</p>
                        <p className="type-caption text-[color:var(--text-faint)] mt-0.5 leading-tight">{opt.sublabel}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className={`type-metric-sm ${surplusAction === opt.id ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--text-muted)]'}`}>−{fmtMoney(activeSurplus)}</p>
                      </div>
                    </div>
                  </button>
                  {surplusAction === 'next' && opt.id === 'next' && nextPreview.length > 1 && (
                    <div className="px-3.5 pb-3.5">
                      <button type="button" onClick={() => setShowNextPreview(v => !v)}
                        className="flex items-center gap-1.5 text-xs text-[color:var(--accent-positive)] hover:text-[color:var(--accent-positive)] transition-colors mb-2">
                        {showNextPreview ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
                        {showNextPreview ? 'Ocultar detalhes' : 'Ver detalhes por parcela'}
                      </button>
                      {showNextPreview && (
                        <div className="bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl p-3 space-y-1 text-xs">
                          <div className="flex justify-between text-[color:var(--text-faint)] pb-1 border-b border-[color:var(--border-subtle)] font-semibold">
                            <span>Parcela</span><span>Devendo → Resultado</span>
                          </div>
                          {nextPreview.map(inst => (
                            <div key={inst.id} className="flex justify-between text-[color:var(--text-secondary)]">
                              <span className="text-[color:var(--text-faint)]">#{inst.number}</span>
                              <span className="font-mono">
                                {fmtMoney(inst.outstanding)}
                                <span className="text-[color:var(--text-faint)] mx-1">→</span>
                                <span className={inst.willFullyPay ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--accent-warning)]'}>
                                  {inst.willFullyPay ? 'Quitada' : `${fmtMoney(inst.outstanding - inst.willPay)} restante`}
                                </span>
                              </span>
                            </div>
                          ))}
                          {pendingInstallments.length - nextPreview.filter(p => p.willFullyPay).length > 0 && (
                            <div className="flex justify-between text-[color:var(--text-faint)] pt-1 border-t border-[color:var(--border-subtle)]">
                              <span>Restam</span>
                              <span>{pendingInstallments.length - nextPreview.filter(p => p.willFullyPay).length} parcelas</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {surplusAction === 'last' && opt.id === 'last' && lastPreview.length > 1 && (
                    <div className="px-3.5 pb-3.5">
                      <button type="button" onClick={() => setShowLastPreview(v => !v)}
                        className="flex items-center gap-1.5 text-xs text-[color:var(--accent-positive)] hover:text-[color:var(--accent-positive)] transition-colors mb-2">
                        {showLastPreview ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
                        {showLastPreview ? 'Ocultar detalhes' : 'Ver detalhes por parcela'}
                      </button>
                      {showLastPreview && (
                        <div className="bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl p-3 space-y-1 text-xs">
                          <div className="flex justify-between text-[color:var(--text-faint)] pb-1 border-b border-[color:var(--border-subtle)] font-semibold">
                            <span>Parcela</span><span>Devendo → Resultado</span>
                          </div>
                          {lastPreview.map(inst => (
                            <div key={inst.id} className="flex justify-between text-[color:var(--text-secondary)]">
                              <span className="text-[color:var(--text-faint)]">#{inst.number}</span>
                              <span className="font-mono">
                                {fmtMoney(inst.outstanding)}
                                <span className="text-[color:var(--text-faint)] mx-1">→</span>
                                <span className={inst.willFullyPay ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--accent-warning)]'}>
                                  {inst.willFullyPay ? 'Quitada' : `${fmtMoney(inst.outstanding - inst.willPay)} restante`}
                                </span>
                              </span>
                            </div>
                          ))}
                          {pendingInstallments.length - lastPreview.filter(p => p.willFullyPay).length > 0 && (
                            <div className="flex justify-between text-[color:var(--text-faint)] pt-1 border-t border-[color:var(--border-subtle)]">
                              <span>Restam</span>
                              <span>{pendingInstallments.length - lastPreview.filter(p => p.willFullyPay).length} parcelas</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {surplusAction === 'spread' && opt.id === 'spread' && (
                    <div className="px-3.5 pb-3.5">
                      <button type="button" onClick={() => setShowSpreadPreview(v => !v)}
                        className="flex items-center gap-1.5 text-xs text-[color:var(--accent-positive)] hover:text-[color:var(--accent-positive)] transition-colors mb-2">
                        {showSpreadPreview ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
                        {showSpreadPreview ? 'Ocultar detalhes' : 'Ver detalhes por parcela'}
                      </button>
                      {showSpreadPreview && (
                        <div className="bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl p-3 space-y-1 text-xs">
                          <div className="flex justify-between text-[color:var(--text-faint)] pb-1 border-b border-[color:var(--border-subtle)] font-semibold">
                            <span>Parcela</span><span>Antes → Depois</span>
                          </div>
                          {pendingInstallments.map(inst => (
                            <div key={inst.id} className="flex justify-between text-[color:var(--text-secondary)]">
                              <span className="text-[color:var(--text-faint)]">#{inst.number}</span>
                              <span className="font-mono">
                                {fmtMoney(inst.amount_total)}
                                <span className="text-[color:var(--text-faint)] mx-1">→</span>
                                <span className="text-[color:var(--accent-positive)]">{fmtMoney(Math.max(0, inst.amount_total - discountPerInstallment))}</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {surplusAction === 'pay_late' && opt.id === 'pay_late' && (
                    <div className="px-3.5 pb-3.5">
                      <button type="button" onClick={() => setShowLatePreview(v => !v)}
                        className="flex items-center gap-1.5 text-xs text-[color:var(--accent-positive)] hover:text-[color:var(--accent-positive)] transition-colors mb-2">
                        {showLatePreview ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
                        {showLatePreview ? 'Ocultar detalhes' : 'Ver detalhes por parcela'}
                      </button>
                      {showLatePreview && (
                        <div className="bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl p-3 space-y-1 text-xs">
                          <div className="flex justify-between text-[color:var(--text-faint)] pb-1 border-b border-[color:var(--border-subtle)] font-semibold">
                            <span>Parcela</span><span>Devendo → Pagamento</span>
                          </div>
                          {latePaymentPreview.map(inst => (
                            <div key={inst.id} className="flex justify-between text-[color:var(--text-secondary)]">
                              <span className="text-[color:var(--text-faint)]">#{inst.number}</span>
                              <span className="font-mono">
                                {fmtMoney(inst.outstanding)}
                                <span className="text-[color:var(--text-faint)] mx-1">→</span>
                                <span className={inst.willFullyPay ? 'text-[color:var(--accent-positive)]' : 'text-[color:var(--accent-warning)]'}>
                                  {inst.willFullyPay ? 'Quitada' : fmtMoney(inst.willPay) + ' (parcial)'}
                                </span>
                              </span>
                            </div>
                          ))}
                          {lateSurplusLeftover > 0.01 && (
                            <div className="flex justify-between text-[color:var(--accent-warning)] pt-1 border-t border-[color:var(--border-subtle)]">
                              <span>Sobra</span>
                              <span className="font-mono">{fmtMoney(lateSurplusLeftover)}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {surplusAction === 'pay_late' && lateSurplusLeftover > 0.01 && (
              <div className="border border-[color:var(--accent-warning-border)] bg-[color:var(--accent-warning-subtle)] rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-[color:var(--accent-positive)] flex items-center gap-1.5">
                    <CheckCircle2 size={13}/> Todas as atrasadas cobertas
                  </p>
                  <span className="text-xs font-mono text-[color:var(--accent-positive)]">{fmtMoney(latePaymentTotal)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-[color:var(--accent-warning-border)] pt-2">
                  <p className="text-xs font-semibold text-[color:var(--accent-warning)]">Sobra restante</p>
                  <span className="text-xs font-mono text-[color:var(--accent-warning)]">{fmtMoney(lateSurplusLeftover)}</span>
                </div>
                <p className="text-xs text-[color:var(--text-faint)]">Para onde vai a sobra?</p>
                <div className="space-y-2">
                  {(['next', 'last', 'spread'] as const).map(opt => (
                    <button key={opt} type="button" onClick={() => setPostLateAction(opt)}
                      className={`w-full p-2.5 rounded-xl border text-left flex items-center gap-3 transition-all ${postLateAction === opt ? 'border-[color:var(--accent-warning-border)] bg-[color:var(--accent-warning-subtle)]' : 'border-[color:var(--border-strong)] bg-[color:var(--bg-strong)] hover:border-[color:var(--text-muted)]'}`}>
                      <div className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 flex items-center justify-center ${postLateAction === opt ? 'border-[color:var(--accent-warning)]' : 'border-[color:var(--border-strong)]'}`}>
                        {postLateAction === opt && <div className="h-1.5 w-1.5 rounded-full bg-[color:var(--accent-warning)]"/>}
                      </div>
                      <div className="min-w-0">
                        <p className={`text-xs font-bold ${postLateAction === opt ? 'text-[color:var(--text-primary)]' : 'text-[color:var(--text-secondary)]'}`}>
                          {opt === 'next' ? 'Próxima parcela' : opt === 'last' ? 'Última parcela' : 'Diminuir contrato'}
                        </p>
                        <p className="text-xs text-[color:var(--text-faint)]">
                          {opt === 'next' ? (context.nextInst ? `Parcela #${context.nextInst.number}` : 'Parcela seguinte')
                           : opt === 'last' ? (context.lastInst ? `Parcela #${context.lastInst.number}` : 'Última parcela')
                           : `${pendingInstallments.length} parcelas · proporcional ao saldo`}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {errorBlock}

            <div className="flex gap-2">
              <button type="button" onClick={() => setPayStep(1)}
                className="type-label flex-1 rounded-xl bg-[color:var(--bg-soft)] py-3.5 text-[color:var(--text-muted)] ring-1 ring-[color:var(--border-subtle)] flex items-center justify-center gap-1.5 transition-colors hover:bg-[color:var(--bg-elevated)]">
                <ChevronLeft size={14}/> Voltar
              </button>
              <button type="submit" disabled={loading}
                className="type-label flex-[2] rounded-xl bg-[rgba(52,211,153,0.12)] py-3.5 text-[color:var(--accent-positive)] ring-1 ring-[rgba(52,211,153,0.2)] active:scale-95 transition-all flex items-center justify-center gap-2">
                {loading ? <Loader2 className="animate-spin" size={16}/> : <CheckCircle2 size={16}/>}
                {loading ? 'Processando...' : 'Confirmar tudo'}
              </button>
            </div>
          </form>
        )}

        {action.type === 'pay' && payStep === 'missed' && (
          <form onSubmit={handleMissedStep} className="space-y-4 pt-2">
            {/* Aviso de falta */}
            <div className="p-4 rounded-xl bg-[rgba(198,126,105,0.10)] border border-[rgba(198,126,105,0.25)] flex gap-3">
              <AlertTriangle className="text-[color:var(--accent-danger)] shrink-0 mt-0.5" size={16} />
              <div>
                <p className="text-xs font-bold text-[color:var(--accent-danger)] mb-0.5">Falta registrada</p>
                <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                  Esta parcela teve uma falta em <strong>{fmtDatetime(installment.missed_at)}</strong>.
                </p>
              </div>
            </div>

            {/* Juros por falta */}
            <div className="rounded-2xl bg-[color:var(--bg-soft)] border border-[color:var(--border-subtle)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="type-label text-[color:var(--text-faint)] flex items-center gap-1.5">
                  <TrendingUp size={12}/> Houve cobrança de juros?
                </span>
                <div className="flex rounded-lg overflow-hidden border border-[color:var(--border-subtle)] type-label uppercase">
                  <button type="button" onClick={() => { setUseMissedInterest(false); setMissedInterestRate(''); }}
                    className={`px-3 py-1.5 transition-colors ${!useMissedInterest ? 'bg-[color:var(--bg-elevated)] text-[color:var(--text-primary)]' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Sem juros
                  </button>
                  <button type="button" onClick={() => setUseMissedInterest(true)}
                    className={`px-3 py-1.5 transition-colors ${useMissedInterest ? 'bg-amber-600 text-white' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Com juros
                  </button>
                </div>
              </div>
              {useMissedInterest && (
                <div className="flex items-center gap-3">
                  <div className="relative flex-1">
                    <Percent size={14} className="absolute left-3 top-3 text-[color:var(--accent-warning)]"/>
                    <input type="number" step="0.01" min="0" max="100" value={missedInterestRate}
                      onChange={e => setMissedInterestRate(e.target.value)} placeholder="ex: 2,5"
                      className="w-full bg-[color:var(--bg-base)] border border-amber-700/40 rounded-xl pl-9 pr-4 py-2.5 text-[color:var(--text-primary)] font-mono text-sm outline-none focus:ring-2 focus:ring-[color:var(--accent-steel)] transition-all"/>
                  </div>
                  <span className="text-xs text-[color:var(--text-muted)] shrink-0">% ao mês</span>
                </div>
              )}
              {useMissedInterest && missedInterestRate && (
                <p className="type-caption text-[color:var(--accent-warning)] font-bold">
                  + {fmtMoney(Math.round(normalizeNum(installment.amount_total) * parseFloat(missedInterestRate) / 100 * 100) / 100)} de juros
                </p>
              )}
            </div>

            {/* Remover postergação */}
            {deferredInstallment && (
              <div className="rounded-2xl bg-[color:var(--bg-soft)] border border-[color:var(--border-subtle)] p-4 space-y-3">
                <p className="type-label text-[color:var(--text-faint)]">
                  Valor postergado na Parcela #{deferredInstallment.number}
                </p>
                <p className="text-xs text-[color:var(--text-secondary)]">
                  O valor desta parcela foi acumulado na parcela #{deferredInstallment.number}. Deseja removê-lo?
                </p>
                <div className="flex rounded-lg overflow-hidden border border-[color:var(--border-subtle)] type-label uppercase">
                  <button type="button" onClick={() => setRemoveDeferral(false)}
                    className={`flex-1 px-3 py-1.5 transition-colors ${!removeDeferral ? 'bg-[color:var(--bg-elevated)] text-[color:var(--text-primary)]' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Manter
                  </button>
                  <button type="button" onClick={() => setRemoveDeferral(true)}
                    className={`flex-1 px-3 py-1.5 transition-colors ${removeDeferral ? 'bg-[color:var(--accent-danger)] text-white' : 'text-[color:var(--text-faint)] hover:text-[color:var(--text-secondary)]'}`}>
                    Remover
                  </button>
                </div>
              </div>
            )}

            {errorBlock}
            <div className="flex gap-2">
              <button type="button" onClick={() => setPayStep(1)}
                className="type-label flex-1 rounded-xl bg-[color:var(--bg-soft)] py-3.5 text-[color:var(--text-muted)] ring-1 ring-[color:var(--border-subtle)] flex items-center justify-center gap-1.5 transition-colors hover:bg-[color:var(--bg-elevated)]">
                <ChevronLeft size={14}/> Voltar
              </button>
              <button type="submit" disabled={loading || (useMissedInterest && !missedInterestRate)}
                className="type-label flex-[2] rounded-xl bg-[rgba(52,211,153,0.12)] py-3.5 text-[color:var(--accent-positive)] ring-1 ring-[rgba(52,211,153,0.2)] active:scale-95 transition-all flex items-center justify-center gap-2">
                {loading || loadingContext ? <Loader2 className="animate-spin" size={16}/> : <ArrowRight size={16}/>}
                {loading || loadingContext ? 'Aguarde...' : isPartialPay ? 'Próximo →' : 'Confirmar Recebimento'}
              </button>
            </div>
          </form>
        )}

        {action.type === 'miss' && (
          <div className="space-y-4 pt-2">
            {missStep === 1 && (
              <>
                <div className="p-4 rounded-xl bg-[rgba(198,126,105,0.10)] border border-[rgba(198,126,105,0.25)] flex gap-3">
                  <AlertTriangle className="text-[color:var(--accent-danger)] shrink-0 mt-0.5" size={16} />
                  <div>
                    <p className="text-xs font-bold text-[color:var(--accent-danger)] mb-0.5">Registrar falta</p>
                    <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                      Registra que o pagamento <strong>não foi recebido</strong> em {new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.
                      A parcela ficará marcada como "falta".
                    </p>
                  </div>
                </div>
                {errorBlock}
                <button type="button" onClick={() => setMissStep(2)}
                  className="type-label w-full rounded-xl bg-[rgba(198,126,105,0.12)] py-4 text-[color:var(--accent-danger)] ring-1 ring-[rgba(198,126,105,0.3)] active:scale-95 transition-all flex items-center justify-center gap-2">
                  <ArrowRight size={18} /> Continuar
                </button>
              </>
            )}

            {missStep === 2 && (
              <>
                <p className="type-label text-[color:var(--text-faint)] text-center pt-1">O que fazer com esta parcela?</p>
                <div className="space-y-2">
                  {([
                    { id: 'postpone' as const, icon: <Calendar size={15}/>, label: 'Adiar 1 mês', sublabel: 'Vencimento avança 30 dias, parcela continua em aberto' },
                    { id: 'last'     as const, icon: <ArrowDownToLine size={15}/>, label: 'Acumular na última parcela', sublabel: 'Valor vai para a última parcela pendente do contrato' },
                    { id: 'new'      as const, icon: <Plus size={15}/>, label: 'Criar parcela extra', sublabel: 'Nova parcela criada após o último vencimento' },
                  ] as const).map(opt => (
                    <button key={opt.id} type="button" onClick={() => setMissDeferAction(opt.id)}
                      className={`w-full p-3.5 rounded-2xl border text-left transition-all ${missDeferAction === opt.id ? 'border-[rgba(198,126,105,0.5)] bg-[rgba(198,126,105,0.08)] ring-1 ring-[rgba(198,126,105,0.2)]' : 'border-[color:var(--border-subtle)] bg-[color:var(--bg-soft)] hover:border-[color:var(--border-strong)]'}`}>
                      <div className="flex items-start gap-3">
                        <div className={`mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors ${missDeferAction === opt.id ? 'border-[color:var(--accent-danger)]' : 'border-[color:var(--border-strong)]'}`}>
                          {missDeferAction === opt.id && <div className="h-2 w-2 rounded-full bg-[color:var(--accent-danger)]"/>}
                        </div>
                        <span className={`shrink-0 mt-0.5 ${missDeferAction === opt.id ? 'text-[color:var(--accent-danger)]' : 'text-[color:var(--text-muted)]'}`}>{opt.icon}</span>
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-bold leading-tight ${missDeferAction === opt.id ? 'text-[color:var(--text-primary)]' : 'text-[color:var(--text-secondary)]'}`}>{opt.label}</p>
                          <p className="type-caption text-[color:var(--text-faint)] mt-0.5 leading-tight">{opt.sublabel}</p>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
                {errorBlock}
                <div className="flex gap-2">
                  <button type="button" onClick={() => setMissStep(1)}
                    className="type-label flex-1 rounded-xl bg-[color:var(--bg-soft)] py-3.5 text-[color:var(--text-muted)] ring-1 ring-[color:var(--border-subtle)] flex items-center justify-center gap-1.5 transition-colors hover:bg-[color:var(--bg-elevated)]">
                    <ChevronLeft size={14}/> Voltar
                  </button>
                  <button type="button" onClick={handleMiss} disabled={loading}
                    className="type-label flex-[2] rounded-xl bg-[rgba(198,126,105,0.12)] py-3.5 text-[color:var(--accent-danger)] ring-1 ring-[rgba(198,126,105,0.3)] active:scale-95 transition-all flex items-center justify-center gap-2">
                    {loading ? <Loader2 className="animate-spin" size={16}/> : <XCircle size={16}/>}
                    {loading ? 'Registrando...' : 'Registrar Falta'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {action.type === 'unpay' && (
          <div className="space-y-4 pt-2">
            <div className="p-4 rounded-xl bg-[rgba(198,126,105,0.10)] border border-[rgba(198,126,105,0.25)] flex gap-3">
              <AlertTriangle className="text-[color:var(--accent-danger)] shrink-0 mt-0.5" size={16} />
              <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                Esta ação irá <strong>reverter o pagamento</strong>, marcando a parcela como <strong>Pendente</strong> e zerando o valor pago.
              </p>
            </div>
            {errorBlock}
            <button onClick={handleUnpay} disabled={loading}
              className="type-label w-full rounded-xl bg-[rgba(198,126,105,0.12)] py-4 text-[color:var(--accent-danger)] ring-1 ring-[rgba(198,126,105,0.3)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading ? <Loader2 className="animate-spin" size={18} /> : <XCircle size={18} />}
              {loading ? 'Revertendo...' : 'Confirmar — Marcar Não Pago'}
            </button>
          </div>
        )}

        {action.type === 'revert_miss' && (
          <div className="space-y-4 pt-2">
            <div className="p-4 rounded-xl bg-[rgba(198,126,105,0.10)] border border-[rgba(198,126,105,0.25)] flex gap-3">
              <AlertTriangle className="text-[color:var(--accent-danger)] shrink-0 mt-0.5" size={16} />
              <div className="text-xs text-[color:var(--text-secondary)] leading-relaxed space-y-1">
                <p>Esta ação irá <strong>reverter a falta registrada</strong>:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>A parcela voltará ao status <strong>Pendente</strong> com os valores originais</li>
                  <li>A parcela substituta/acumulada será removida ou ajustada</li>
                </ul>
                <p className="mt-1" style={{ color: 'var(--accent-danger)' }}>Disponível apenas dentro de 72h da falta.</p>
              </div>
            </div>
            {errorBlock}
            <button onClick={handleRevertMiss} disabled={loading}
              className="type-label w-full rounded-xl bg-[rgba(198,126,105,0.12)] py-4 text-[color:var(--accent-danger)] ring-1 ring-[rgba(198,126,105,0.3)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading ? <Loader2 className="animate-spin" size={18} /> : <RefreshCw size={18} />}
              {loading ? 'Revertendo...' : 'Confirmar — Reverter Falta'}
            </button>
          </div>
        )}

        {action.type === 'refinance' && (
          <form onSubmit={handleRefinance} className="space-y-4 pt-2">
            <div className="p-3 rounded-xl bg-[rgba(148,180,255,0.08)] border border-[rgba(148,180,255,0.18)] flex gap-3">
              <AlertTriangle className="text-[color:var(--accent-steel)] shrink-0 mt-0.5" size={16} />
              <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                Paga o valor de entrada e re-agenda o saldo para a nova data.
              </p>
            </div>
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Valor de Entrada (Pago Hoje)</label>
              <div className="relative">
                <DollarSign size={16} className="absolute left-4 top-4 text-[color:var(--accent-steel)]" />
                <input type="number" step="0.01" inputMode="decimal" required value={amount} onChange={e => setAmount(e.target.value)}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
            </div>
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Nova Data de Vencimento</label>
              <div className="relative">
                <Calendar size={16} className="absolute left-4 top-4 text-[color:var(--text-muted)]" />
                <input type="date" required value={newDate} onChange={e => setNewDate(e.target.value)}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
            </div>
            {errorBlock}
            <button type="submit" disabled={loading}
              className="type-label w-full rounded-xl bg-[rgba(148,180,255,0.10)] py-4 text-[color:var(--accent-steel)] ring-1 ring-[rgba(148,180,255,0.18)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading ? <Loader2 className="animate-spin" size={18} /> : <RefreshCw size={18} />}
              {loading ? 'Calculando...' : 'Confirmar Renegociação'}
            </button>
          </form>
        )}

        {action.type === 'edit' && (
          <form onSubmit={handleEdit} className="space-y-4 pt-2">
            <div className="p-3 rounded-xl bg-[rgba(148,180,255,0.08)] border border-[rgba(148,180,255,0.18)] flex gap-3">
              <AlertTriangle className="text-[color:var(--accent-steel)] shrink-0 mt-0.5" size={16} />
              <p className="text-xs text-[color:var(--text-secondary)] leading-relaxed">
                Altera o valor e vencimento diretamente. Use para corrigir erros de cadastro.
              </p>
            </div>
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Nova Data de Vencimento</label>
              <div className="relative">
                <Calendar size={16} className="absolute left-4 top-4 text-[color:var(--text-muted)]" />
                <input type="date" required value={dueDate} onChange={e => setDueDate(e.target.value)}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
            </div>
            <div>
              <label className="block type-label text-[color:var(--text-faint)] mb-2">Novo Valor Total</label>
              <div className="relative">
                <DollarSign size={16} className="absolute left-4 top-4 text-[color:var(--text-muted)]" />
                <input type="number" step="0.01" inputMode="decimal" required value={totalAmount} onChange={e => setTotalAmount(e.target.value)}
                  className={`${inputCls} pl-10 focus:ring-[color:var(--accent-steel)]`} />
              </div>
            </div>
            {errorBlock}
            <button type="submit" disabled={loading}
              className="type-label w-full rounded-xl bg-[color:var(--bg-soft)] py-4 text-[color:var(--text-muted)] ring-1 ring-[color:var(--border-subtle)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}
              {loading ? 'Salvando...' : 'Salvar Alterações'}
            </button>
          </form>
        )}

        {action.type === 'interest' && (
          <form onSubmit={handleInterest} className="space-y-4 pt-2">
            <div className="panel-card rounded-2xl p-4">
              <p className="type-label text-[color:var(--accent-brass)]/80 mb-1">Saldo devedor (principal)</p>
              {/* BUL-002: só exibição — principal (saldo devedor), não o amount_total (principal + juros) */}
              <p className="type-metric-xl text-[color:var(--text-primary)]">{fmtMoney(calcBulletBalance(installment) ?? outstanding)}</p>
              <p className="type-label text-[color:var(--accent-brass)]/70 mt-1">Continua em aberto após pagamento</p>
            </div>
            <div className="panel-card rounded-2xl p-4 flex items-center justify-between">
              <div>
                <p className="type-label text-[color:var(--accent-brass)]/80 mb-0.5">Juros a pagar</p>
                <p className="type-label text-[color:var(--text-faint)] text-xs">Calculado automaticamente</p>
              </div>
              <p className="type-metric text-[color:var(--accent-brass)] font-bold">
                {fmtMoney(Math.max(0, normalizeNum(installment.amount_interest) - normalizeNum(installment.interest_payments_total)))}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[rgba(202,176,122,0.08)] border border-[rgba(202,176,122,0.18)] flex gap-2.5 items-start">
              <AlertTriangle size={14} className="text-[color:var(--accent-brass)] shrink-0 mt-0.5" />
              <p className="type-caption text-[color:var(--text-secondary)] leading-relaxed">
                O principal <strong>não será descontado</strong>. A parcela continua em aberto após este registro.
              </p>
            </div>
            {errorBlock}
            <button type="submit" disabled={loading}
              className="type-label w-full rounded-xl bg-[rgba(202,176,122,0.12)] py-4 text-[color:var(--accent-brass)] ring-1 ring-[rgba(202,176,122,0.20)] active:scale-95 transition-all flex items-center justify-center gap-2">
              {loading ? <Loader2 className="animate-spin" size={18} /> : <Percent size={18} />}
              {loading ? 'Registrando...' : 'Registrar Pagamento de Juros'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
