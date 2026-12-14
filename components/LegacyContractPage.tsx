
import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft, CheckCircle2, Loader2, AlertTriangle,
  User, UserPlus, Search, X, Key, Mail, Phone, History,
  Percent, Banknote, Activity, Calendar, CalendarDays, CalendarClock, Zap,
} from 'lucide-react';
import { fetchProfileByAuthUserId, getSupabase, parseSupabaseError, isValidCPF } from '../services/supabase';
import { Profile, Tenant } from '../types';
import { useCompanyContext } from '../services/companyScope';
import { calculateFinancials, formatCurrency, buildFreelancerDates } from '../utils/financials';
import { getBrazilToday } from '../services/dateUtils';
import { HelpLink } from './help/HelpCenter';
import { countDueUpTo, describeRecurrence, weekdayOfYMD } from '../utils/legacyDueDates';
import SkipHolidaysCheckbox from './SkipHolidaysCheckbox';
import { effectiveSkipHolidays, saveSkipHolidays } from '../utils/holidays';

interface LegacyContractPageProps {
  onBack: () => void;
  onSuccess: () => void;
  /** Devedor já selecionado ao abrir (vindo da lista de clientes ou do cadastro recém-feito). */
  initialDebtorId?: string;
}

const maskCPF = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
          .replace(/(\d{3})(\d{3})(\d{0,3})/, '$1.$2.$3')
          .replace(/(\d{3})(\d{0,3})/, '$1.$2');
};

const inputCls = "w-full min-w-0 bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl px-3 py-2 text-[color:var(--text-primary)] text-sm focus:border-teal-500 outline-none transition-all";
const labelCls = "type-micro text-[color:var(--text-muted)] block mb-1";
const sectionCls = "bg-[color:var(--bg-elevated)] rounded-2xl p-4 md:p-6 border border-[color:var(--border-subtle)] space-y-3 overflow-hidden";

const WEEKDAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

const LegacyContractPage: React.FC<LegacyContractPageProps> = ({ onBack, onSuccess, initialDebtorId }) => {
  const { activeCompanyId } = useCompanyContext();
  // Data
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [currentTenant, setCurrentTenant] = useState<Tenant | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(true);

  // Devedor
  const [matchedDebtor, setMatchedDebtor] = useState<Profile | null>(null);
  const [debtorSearch, setDebtorSearch] = useState('');
  const [debtorDropdownOpen, setDebtorDropdownOpen] = useState(false);
  const debtorInputRef = useRef<HTMLInputElement>(null);

  // Novo devedor inline
  const [showNewDebtor, setShowNewDebtor] = useState(false);
  const [newDebtor, setNewDebtor] = useState({ full_name: '', email: '', phone_number: '', cpf: '' });
  const [cpfError, setCpfError] = useState('');
  // Devedor já criado nesta sessão: se o contrato falhar, o retry reutiliza (não duplica).
  const [createdDebtorId, setCreatedDebtorId] = useState<string | null>(null);

  // Valores
  const [amountInvested, setAmountInvested] = useState('');
  const [totalInstallments, setTotalInstallments] = useState('12');

  // Modo de cálculo
  const [calculationMode, setCalculationMode] = useState<'auto' | 'manual' | 'interest_only'>('manual');
  const [interestRate, setInterestRate] = useState('');
  const [installmentValue, setInstallmentValue] = useState('');

  // Origem
  const [sourceType, setSourceType] = useState<'own' | 'profit'>('own');

  // Vencimento
  const [frequency, setFrequency] = useState<'monthly' | 'weekly' | 'daily' | 'freelancer'>('monthly');
  const [skipSaturday, setSkipSaturday] = useState(false);
  const [skipSunday, setSkipSunday] = useState(false);
  // v57b: "Pular feriado" (null = padrão: marcado, menos no bullet)
  const [skipHolidaysOverride, setSkipHolidaysOverride] = useState<boolean | null>(null);
  const [freelancerDates, setFreelancerDates] = useState<string[]>([]);
  const [freelancerInterval, setFreelancerInterval] = useState(7);

  // Dados do contrato antigo
  const [legacyFirstDueDate, setLegacyFirstDueDate] = useState('');
  const [legacyPaidCount, setLegacyPaidCount] = useState(0);
  const [legacyCode, setLegacyCode] = useState('');

  // Status
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [done, setDone] = useState(false);

  // Financials calculados
  const financials = useMemo(() => {
    return calculateFinancials(
      Number(amountInvested) || 0,
      parseInt(totalInstallments) || 1,
      Number(interestRate) || 0,
      calculationMode,
      Number(installmentValue) || 0,
    );
  }, [amountInvested, totalInstallments, interestRate, calculationMode, installmentValue]);

  // BR-CNT-013: bullet não tem prazo — só ciclos de juros já pagos + 1 ciclo aberto.
  const isBullet = calculationMode === 'interest_only';

  const totalParcelasGeradas = useMemo(() => {
    return parseInt(totalInstallments) || 1;
  }, [totalInstallments]);

  // Só dá para marcar como pagas parcelas JÁ VENCIDAS (hoje = fuso São Paulo, BR-TZ-001).
  const maxPaidAllowed = useMemo(() => {
    if (!legacyFirstDueDate) return 0;
    const limit = isBullet ? 600 : Math.min(totalParcelasGeradas, 360);
    return countDueUpTo(getBrazilToday(), limit, {
      firstDueDate: legacyFirstDueDate,
      frequency,
      skipSaturday,
      skipSunday,
      customDates: freelancerDates,
    });
  }, [legacyFirstDueDate, isBullet, totalParcelasGeradas, frequency, skipSaturday, skipSunday, freelancerDates]);

  useEffect(() => {
    if (legacyPaidCount > maxPaidAllowed) setLegacyPaidCount(maxPaidAllowed);
  }, [maxPaidAllowed, legacyPaidCount]);

  const recurrenceText = describeRecurrence(frequency, legacyFirstDueDate);
  const fixedTotalBelowPrincipal =
    calculationMode === 'manual' && !isBullet &&
    (Number(installmentValue) || 0) > 0 && (Number(amountInvested) || 0) > 0 &&
    (Number(installmentValue) || 0) * (parseInt(totalInstallments) || 0) < (Number(amountInvested) || 0);

  // Carregar dados ao montar
  useEffect(() => {
    const load = async () => {
      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
        const { data: profileData } = await fetchProfileByAuthUserId<Profile & { tenants?: Tenant }>(
          supabase,
          user.id,
          '*, tenants!profiles_tenant_id_fkey(*)'
        );

        if (profileData) {
          setCurrentUserId(profileData.id);
        }

        if (profileData?.tenants) {
          const tenant = profileData.tenants as unknown as Tenant;
          setCurrentTenant(tenant);

          const { data: allProfiles } = await supabase
            .from('profiles')
            .select('*')
            .eq('tenant_id', tenant.id);
          setProfiles(allProfiles || []);
          if (initialDebtorId) {
            const preselected = (allProfiles || []).find(p => p.id === initialDebtorId && p.role === 'debtor');
            if (preselected) setMatchedDebtor(preselected);
          }
        }
      } finally {
        setLoadingData(false);
      }
    };
    load();
  }, []);

  const getInvestorId = (): string | null => {
    if (currentUserId) return currentUserId;
    const admin = profiles.find(p => p.role === 'admin');
    return admin?.id || profiles[0]?.id || null;
  };

  /** Valida o formulário INTEIRO (inclusive o devedor novo) antes de qualquer escrita no banco. */
  const validateForm = (): string | null => {
    if (!matchedDebtor && !createdDebtorId) {
      if (!showNewDebtor || !newDebtor.full_name.trim()) return 'Selecione ou cadastre um devedor.';
      const cpfDigits = newDebtor.cpf.replace(/\D/g, '');
      if (cpfDigits && !isValidCPF(cpfDigits)) { setCpfError('CPF inválido'); return 'CPF do devedor inválido.'; }
    }

    const principal = Number(amountInvested);
    if (!Number.isFinite(principal) || principal <= 0) return 'O valor emprestado deve ser maior que zero.';

    if (!isBullet) {
      const n = Number(totalInstallments);
      if (!Number.isInteger(n) || n < 1 || n > 360) return 'O número de parcelas deve ser um número inteiro entre 1 e 360.';
    }

    if (calculationMode === 'manual') {
      const v = Number(installmentValue);
      if (!Number.isFinite(v) || v <= 0) return 'O valor da parcela deve ser maior que zero.';
    }

    if (calculationMode === 'auto' || calculationMode === 'interest_only') {
      const rate = Number(interestRate);
      // Permite taxa 0 (contrato sem juros); só exige campo preenchido e não negativo
      if (interestRate.trim() === '' || !Number.isFinite(rate)) return 'Preencha a taxa de juros (use 0 para contrato sem juros).';
      if (rate < 0) return 'A taxa de juros não pode ser negativa.';
    }

    if (!legacyFirstDueDate) return 'Informe a data da 1ª parcela.';

    if (!Number.isInteger(legacyPaidCount) || legacyPaidCount < 0) {
      return isBullet ? 'Ciclos de juros já recebidos deve ser 0 ou mais.' : 'Parcelas já recebidas deve ser 0 ou mais.';
    }
    if (legacyPaidCount > maxPaidAllowed) {
      return 'Só dá para marcar como pagas parcelas que já venceram. Reduza as parcelas já recebidas.';
    }

    if (frequency === 'freelancer' && freelancerDates.length !== Number(totalInstallments)) {
      return `Informe exatamente ${Number(totalInstallments)} datas para o modo livre.`;
    }
    return null;
  };

  const handleConfirm = async (debtorId: string) => {
    if (!currentTenant) { setCreateError('Empresa não carregada. Recarregue a página.'); setCreating(false); return; }
    const investorId = getInvestorId();
    if (!investorId) { setCreateError('Nenhum investidor encontrado.'); setCreating(false); return; }

    const principal = Number(amountInvested);
    const nParcelas = isBullet ? 1 : Number(totalInstallments);

    setCreating(true);
    setCreateError('');
    const supabase = getSupabase();
    if (!supabase) { setCreateError('Conexão com o banco indisponível.'); setCreating(false); return; }

    const sourceCapital = sourceType === 'own' ? principal : 0;
    const sourceProfit = sourceType === 'profit' ? principal : 0;

    const debtorName = matchedDebtor?.full_name || newDebtor.full_name || 'Cliente';
    // O dia da semana vem da própria data da 1ª parcela (a RPC deriva os vencimentos dela).
    const derivedWeekday = frequency === 'weekly' ? weekdayOfYMD(legacyFirstDueDate) : null;

    try {
      const { data: newInvestmentId, error } = await supabase.rpc('create_legacy_investment', {
        p_tenant_id:          currentTenant.id,
        p_user_id:            investorId,
        p_payer_id:           debtorId,
        p_asset_name:         `Contrato ${debtorName.split(' ')[0]}`,
        p_amount_invested:    principal,
        p_source_capital:     sourceCapital,
        p_source_profit:      sourceProfit,
        p_current_value:      Math.round(financials.totalValue * 100) / 100,
        p_interest_rate:      financials.interestRate,
        p_installment_value:  financials.installmentValue,
        p_total_installments: nParcelas,
        p_frequency:          frequency,
        p_first_due_date:     legacyFirstDueDate,
        p_paid_count:         legacyPaidCount,
        p_calculation_mode:   calculationMode,
        p_original_code:      legacyCode.trim() || null,
        p_company_id:         activeCompanyId || null,
        p_skip_saturday:      frequency === 'daily' ? skipSaturday : false,
        p_skip_sunday:        frequency === 'daily' ? skipSunday : false,
        p_weekday:            derivedWeekday,
        p_custom_dates:       frequency === 'freelancer' ? freelancerDates : null,
        p_bullet_principal_mode: null,
      });
      if (error) throw error;
      await saveSkipHolidays(supabase, newInvestmentId, effectiveSkipHolidays(skipHolidaysOverride, isBullet));
      setDone(true);
    } catch (err: any) {
      setCreateError(parseSupabaseError(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCreateDebtorAndConfirm = async () => {
    if (!currentTenant) return;
    // Já criado numa tentativa anterior (contrato falhou depois): reutiliza, não duplica.
    if (createdDebtorId) { await handleConfirm(createdDebtorId); return; }

    const cpfDigits = newDebtor.cpf.replace(/\D/g, '');

    setCreating(true);
    setCreateError('');
    setCpfError('');
    const supabase = getSupabase();
    if (!supabase) { setCreateError('Conexão com o banco indisponível.'); setCreating(false); return; }

    let newId: string;
    try {
      const { data, error } = await supabase.rpc('create_client_direct', {
        p_full_name:    newDebtor.full_name.trim(),
        p_email:        newDebtor.email.trim() || null,
        p_role:         'debtor',
        p_phone_number: newDebtor.phone_number.trim() || null,
        p_cpf:          cpfDigits || null,
        p_photo_url:    null,
        p_company_id:   activeCompanyId || null,
      });
      if (error) throw error;
      newId = data as string;
      setCreatedDebtorId(newId);
    } catch (err: any) {
      setCreateError(parseSupabaseError(err));
      setCreating(false);
      return;
    }
    await handleConfirm(newId);
  };

  const resetForm = () => {
    setMatchedDebtor(null);
    setDebtorSearch('');
    setShowNewDebtor(false);
    setNewDebtor({ full_name: '', email: '', phone_number: '', cpf: '' });
    setCreatedDebtorId(null);
    setCpfError('');
    setAmountInvested('');
    setTotalInstallments('12');
    setCalculationMode('manual');
    setInterestRate('');
    setInstallmentValue('');
    setSourceType('own');
    setFrequency('monthly');
    setSkipSaturday(false);
    setSkipSunday(false);
    setFreelancerDates([]);
    setFreelancerInterval(7);
    setLegacyFirstDueDate('');
    setLegacyPaidCount(0);
    setLegacyCode('');
    setCreateError('');
    setDone(false);
  };

  if (loadingData) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={32} className="animate-spin text-teal-400" />
      </div>
    );
  }

  // Tela de sucesso inline
  if (done) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12">
        <div className={sectionCls}>
          <div className="flex flex-col items-center text-center space-y-4 py-6">
            <div className="w-16 h-16 bg-emerald-500/10 rounded-full flex items-center justify-center">
              <CheckCircle2 size={36} className="text-emerald-400" />
            </div>
            <h3 className="type-subheading text-[color:var(--text-primary)]">Contrato Criado!</h3>
            <p className="text-[color:var(--text-secondary)] text-sm">As parcelas foram geradas automaticamente.</p>
            <div className="flex gap-3 pt-2">
              <button
                onClick={resetForm}
                className="px-6 py-3 rounded-2xl border border-[color:var(--border-subtle)] text-[color:var(--text-secondary)] hover:text-white type-label transition-all hover:bg-[color:var(--bg-elevated)]"
              >
                Criar Outro
              </button>
              <button
                onClick={onBack}
                className="px-6 py-3 rounded-2xl bg-teal-600 hover:bg-teal-500 text-white type-label transition-all"
              >
                Ver Contratos
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const debtors = profiles.filter(p => p.role === 'debtor');
  const filteredDebtors = debtors.filter(p =>
    !debtorSearch.trim() ||
    (p.full_name || '').toLowerCase().includes(debtorSearch.toLowerCase()) ||
    (p.phone_number || '').includes(debtorSearch)
  ).slice(0, 8);

  const hasDebtor = !!matchedDebtor;

  const handleSubmit = () => {
    if (creating) return;
    const validationError = validateForm();
    if (validationError) { setCreateError(validationError); return; }
    setCreateError('');
    if (matchedDebtor) {
      handleConfirm(matchedDebtor.id);
    } else {
      handleCreateDebtorAndConfirm();
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 space-y-6 overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="flex items-center justify-center w-10 h-10 rounded-xl border border-[color:var(--border-subtle)] text-[color:var(--text-secondary)] hover:text-white hover:bg-[color:var(--bg-elevated)] transition-all"
        >
          <ArrowLeft size={18} />
        </button>
        <div>
          <div className="flex items-center gap-2">
            <History size={16} className="text-amber-400" />
            <h1 className="type-subheading uppercase text-[color:var(--text-primary)]">Empréstimo em andamento</h1>
          </div>
          <p className="type-label text-[color:var(--text-muted)]">Para quem já te pagou parcelas</p>
        </div>
        <div className="ml-auto"><HelpLink slug="emprestimo-em-andamento" /></div>
      </div>

      {/* Secao 1: Devedor */}
      <div className="bg-[color:var(--bg-elevated)] rounded-2xl p-4 md:p-6 border border-[color:var(--border-subtle)] space-y-3">
        <p className="type-label text-[color:var(--text-muted)]">Devedor</p>

        {matchedDebtor ? (
          <div className="flex items-center justify-between bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2.5">
            <div className="flex items-center gap-2">
              <CheckCircle2 size={15} className="text-[color:var(--accent-positive)] shrink-0" />
              <div>
                <p className="text-xs text-[color:var(--accent-positive)] font-bold">{matchedDebtor.full_name}</p>
                {matchedDebtor.phone_number && (
                  <p className="text-[10px] text-[color:var(--text-muted)]">{matchedDebtor.phone_number}</p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => { setMatchedDebtor(null); setDebtorSearch(''); setDebtorDropdownOpen(true); setTimeout(() => debtorInputRef.current?.focus(), 50); }}
              className="text-[color:var(--text-muted)] hover:text-white transition-colors ml-2"
            >
              <X size={14} />
            </button>
          </div>
        ) : !showNewDebtor ? (
          <div className="relative">
            <div className="relative">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--text-muted)] pointer-events-none" />
              <input
                ref={debtorInputRef}
                className="w-full bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl pl-8 pr-3 py-2 text-[color:var(--text-primary)] text-sm focus:border-teal-500 outline-none transition-all placeholder:text-[color:var(--text-faint)]"
                placeholder="Buscar cliente existente..."
                value={debtorSearch}
                onChange={e => { setDebtorSearch(e.target.value); setDebtorDropdownOpen(true); }}
                onFocus={() => setDebtorDropdownOpen(true)}
                onBlur={() => setTimeout(() => setDebtorDropdownOpen(false), 150)}
              />
            </div>

            {debtorDropdownOpen && (
              <div className="absolute z-10 mt-1 w-full bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl shadow-2xl overflow-hidden max-h-52 overflow-y-auto">
                {filteredDebtors.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => {
                      setMatchedDebtor(p);
                      setDebtorSearch('');
                      setDebtorDropdownOpen(false);
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-[color:var(--bg-elevated)] text-left transition-colors"
                  >
                    <div className="w-7 h-7 rounded-full bg-[color:var(--bg-soft)] flex items-center justify-center shrink-0">
                      <User size={13} className="text-[color:var(--text-secondary)]" />
                    </div>
                    <div>
                      <p className="text-xs text-[color:var(--text-primary)] font-semibold">{p.full_name}</p>
                      {p.phone_number && <p className="text-[10px] text-[color:var(--text-muted)]">{p.phone_number}</p>}
                    </div>
                  </button>
                ))}
                {debtors.length === 0 && (
                  <p className="text-xs text-[color:var(--text-muted)] px-3 py-2.5">Nenhum cliente cadastrado</p>
                )}
                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => {
                    setDebtorDropdownOpen(false);
                    setNewDebtor({ full_name: debtorSearch, email: '', phone_number: '', cpf: '' });
                    setCpfError('');
                    setShowNewDebtor(true);
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 border-t border-[color:var(--border-subtle)] hover:bg-[color:var(--bg-elevated)] text-left transition-colors"
                >
                  <div className="w-7 h-7 rounded-full bg-teal-500/20 flex items-center justify-center shrink-0">
                    <UserPlus size={13} className="text-teal-400" />
                  </div>
                  <p className="text-xs text-teal-400 font-bold">
                    {debtorSearch ? `Criar "${debtorSearch}"` : 'Criar novo devedor'}
                  </p>
                </button>
              </div>
            )}
          </div>
        ) : null}

        {/* Novo devedor inline */}
        {showNewDebtor && !matchedDebtor && (
          <div className="bg-[color:var(--bg-base)] rounded-xl p-4 border border-[color:var(--border-subtle)] space-y-3">
            <div className="flex items-center justify-between">
              <p className="type-label text-teal-400 flex items-center gap-1.5">
                <UserPlus size={12} /> Novo Devedor
              </p>
              <button
                type="button"
                onClick={() => setShowNewDebtor(false)}
                className="text-[color:var(--text-muted)] hover:text-white transition-colors"
              >
                <X size={14} />
              </button>
            </div>
            <div>
              <label className={labelCls}>Nome Completo *</label>
              <input
                type="text"
                required
                value={newDebtor.full_name}
                onChange={e => setNewDebtor({ ...newDebtor, full_name: e.target.value })}
                className={inputCls}
                placeholder="Nome completo"
              />
            </div>
            <div>
              <label className={labelCls}>E-mail</label>
              <input
                type="email"
                value={newDebtor.email}
                onChange={e => setNewDebtor({ ...newDebtor, email: e.target.value })}
                className={inputCls}
                placeholder="email@exemplo.com (opcional)"
              />
            </div>
            <div>
              <label className={labelCls}>Telefone</label>
              <input
                type="tel"
                value={newDebtor.phone_number}
                onChange={e => setNewDebtor({ ...newDebtor, phone_number: e.target.value })}
                className={inputCls}
                placeholder="(11) 99999-9999 (opcional)"
              />
            </div>
            <div>
              <label className={labelCls}>CPF</label>
              <input
                type="text"
                value={newDebtor.cpf}
                onChange={e => { setCpfError(''); setNewDebtor({ ...newDebtor, cpf: maskCPF(e.target.value) }); }}
                className={`${inputCls} ${cpfError ? 'border-red-500' : ''}`}
                placeholder="000.000.000-00 (opcional)"
                maxLength={14}
              />
              {cpfError && <p className="text-red-400 text-[10px] mt-1 font-bold">{cpfError}</p>}
            </div>
          </div>
        )}
      </div>

      {/* Secao 2: Valor Emprestado + Parcelas */}
      <div className={sectionCls}>
        <p className="type-label text-[color:var(--text-muted)]">Valores</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Valor Emprestado (R$)</label>
            <input type="number" inputMode="decimal" min={0} className={inputCls} value={amountInvested}
              onChange={e => setAmountInvested(e.target.value)} placeholder="0.00" />
            <p className="text-[10px] text-[color:var(--text-muted)] mt-0.5">Quanto foi emprestado ao devedor</p>
          </div>
          {!isBullet && (
          <div>
            <label className={labelCls}>N. de Parcelas</label>
            <input type="number" inputMode="numeric" min={1} max={360} step={1} className={inputCls} value={totalInstallments}
              onChange={e => { setTotalInstallments(e.target.value); setLegacyPaidCount(0); }} placeholder="12" />
          </div>
          )}
        </div>
      </div>

      {/* Secao 3: Modo de Calculo */}
      <div className={sectionCls}>
        <p className="type-label text-[color:var(--text-muted)]">Modo de Calculo</p>

        {/* Seletor de modo */}
        <div className="bg-[color:var(--bg-base)] p-1 rounded-xl border border-[color:var(--border-subtle)] flex">
          {([
            { mode: 'auto' as const, icon: <Percent size={13} />, label: 'Taxa (%)' },
            { mode: 'manual' as const, icon: <Banknote size={13} />, label: 'Fixo (R$)' },
            { mode: 'interest_only' as const, icon: <Activity size={13} />, label: 'Bullet' },
          ]).map(({ mode, icon, label }) => (
            <button
              key={mode}
              type="button"
              onClick={() => {
                setCalculationMode(mode);
                setLegacyPaidCount(0);
                if (mode === 'interest_only' && frequency === 'freelancer') setFrequency('monthly');
              }}
              className={`flex-1 py-2 rounded-lg type-label flex items-center justify-center gap-1.5 transition-all text-xs ${
                calculationMode === mode
                  ? 'bg-[color:var(--bg-soft)] !text-[color:var(--text-primary)] shadow-sm'
                  : 'text-[color:var(--text-muted)] hover:text-[color:var(--text-secondary)]'
              }`}
            >
              {icon} {label}
            </button>
          ))}
        </div>

        {/* Modo Auto: input taxa */}
        {calculationMode === 'auto' && (
          <div className="space-y-2">
            <div>
              <label className={labelCls}>Taxa de Juros (%)</label>
              <input type="number" inputMode="decimal" step="0.1" className={inputCls}
                value={interestRate}
                onChange={e => setInterestRate(e.target.value)}
                placeholder="Ex: 5" />
            </div>
            {financials.installmentValue > 0 && (
              <div className="text-xs text-[color:var(--text-secondary)]">
                Parcela estimada: <strong className="text-[color:var(--text-primary)]">{formatCurrency(financials.installmentValue)}</strong>
              </div>
            )}
          </div>
        )}

        {/* Modo Manual: input valor da parcela */}
        {calculationMode === 'manual' && (
          <div className="space-y-2">
            <div>
              <label className={labelCls}>Valor da Parcela (R$)</label>
              <input type="number" inputMode="decimal" step="0.01" className={inputCls}
                value={installmentValue}
                onChange={e => setInstallmentValue(e.target.value)}
                placeholder="0.00" />
            </div>
            {fixedTotalBelowPrincipal && (
              <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-[color:var(--accent-caution)]">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                O total a receber é menor que o valor emprestado.
              </div>
            )}
            {financials.interestRate > 0 && (
              <div className="text-xs text-[color:var(--text-secondary)]">
                Taxa implicita: <strong className="text-[color:var(--text-primary)]">{financials.interestRate.toFixed(2)}%</strong>
              </div>
            )}
          </div>
        )}

        {/* Modo Bullet: taxa + modo de devolucao */}
        {calculationMode === 'interest_only' && (
          <div className="space-y-3">
            <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">
              <p className="text-[11px] text-amber-300 leading-relaxed">
                Pagamento único: principal + juros. A cada ciclo o devedor pode pagar só os juros para prorrogar; o principal é devolvido de uma vez ao quitar.
              </p>
            </div>
            <div>
              <label className={labelCls}>Taxa de Juros (% a.m.)</label>
              <input type="number" inputMode="decimal" step="0.1" className={inputCls}
                value={interestRate}
                onChange={e => setInterestRate(e.target.value)}
                placeholder="Ex: 3" />
            </div>
            {financials.installmentValue > 0 && (
              <div className="text-xs text-[color:var(--text-secondary)]">
                Juros por ciclo: <strong className="text-amber-400">{formatCurrency(financials.installmentValue)}</strong>
              </div>
            )}
          </div>
        )}

        {/* Resumo calculado */}
        {isBullet && Number(amountInvested) > 0 && (
          <div className="bg-[color:var(--bg-base)] rounded-xl p-3 border border-[color:var(--border-subtle)] space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[color:var(--text-muted)]">Saldo devedor</span>
              <span className="text-[color:var(--text-primary)] font-bold">{formatCurrency(Number(amountInvested) || 0)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-[color:var(--text-muted)]">Para quitar no ciclo aberto</span>
              <span className="text-amber-400 font-bold">{formatCurrency((Number(amountInvested) || 0) + financials.installmentValue)}</span>
            </div>
          </div>
        )}
        {!isBullet && (Number(amountInvested) > 0 && financials.totalValue > 0) && (
          <div className="bg-[color:var(--bg-base)] rounded-xl p-3 border border-[color:var(--border-subtle)] space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[color:var(--text-muted)]">Total a receber</span>
              <span className="text-[color:var(--text-primary)] font-bold">{formatCurrency(financials.totalValue)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-[color:var(--text-muted)]">Lucro</span>
              <span className="text-emerald-400 font-bold">{formatCurrency(financials.totalValue - (Number(amountInvested) || 0))}</span>
            </div>
          </div>
        )}
      </div>

      {/* Secao 4: Origem do Capital */}
      <div className={sectionCls}>
        <p className="type-label text-[color:var(--text-muted)]">Origem do Capital</p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSourceType('own')}
            className={`flex-1 py-2 rounded-xl type-label transition-all ${sourceType === 'own' ? 'bg-teal-600 !text-white' : 'bg-[color:var(--bg-base)] text-[color:var(--text-secondary)] border border-[color:var(--border-subtle)] hover:border-[color:var(--border-strong)]'}`}
          >
            Capital Proprio
          </button>
          <button
            type="button"
            onClick={() => setSourceType('profit')}
            className={`flex-1 py-2 rounded-xl type-label transition-all ${sourceType === 'profit' ? 'bg-emerald-600 !text-white' : 'bg-[color:var(--bg-base)] text-[color:var(--text-secondary)] border border-[color:var(--border-subtle)] hover:border-[color:var(--border-strong)]'}`}
          >
            Lucro Reinvestido
          </button>
        </div>
      </div>

      {/* Secao 5: Vencimento */}
      <div className={sectionCls}>
        <p className="type-label text-[color:var(--text-muted)]">Frequencia</p>

        {/* Seletor de frequencia - 4 botoes */}
        <div className="grid grid-cols-4 gap-1.5">
          {([
            { freq: 'monthly' as const, icon: <Calendar size={14} />, label: 'Mensal' },
            { freq: 'weekly' as const, icon: <CalendarDays size={14} />, label: 'Semanal' },
            { freq: 'daily' as const, icon: <CalendarClock size={14} />, label: 'Diario' },
            { freq: 'freelancer' as const, icon: <Zap size={14} />, label: 'Livre' },
          ]).map(({ freq, icon, label }) => (
            <button
              key={freq}
              type="button"
              onClick={() => setFrequency(freq)}
              disabled={isBullet && freq === 'freelancer'}
              title={isBullet && freq === 'freelancer' ? 'Bullet não usa frequência Livre' : undefined}
              className={`py-2 rounded-xl type-label flex flex-col items-center gap-1 transition-all text-[10px] ${
                frequency === freq
                  ? 'bg-teal-600 !text-white'
                  : 'bg-[color:var(--bg-base)] text-[color:var(--text-muted)] border border-[color:var(--border-subtle)] hover:border-[color:var(--border-strong)]'
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>

        {/* Mensal/Semanal: o vencimento é derivado da data da 1ª parcela (Dados do empréstimo) */}
        {(frequency === 'monthly' || frequency === 'weekly') && (
          <p className="text-xs text-[color:var(--text-secondary)]">
            {recurrenceText
              ? <strong className="text-[color:var(--text-primary)]">{recurrenceText}</strong>
              : 'O dia do vencimento vem da data da 1ª parcela, informada abaixo.'}
          </p>
        )}

        {/* Diario: skip weekends */}
        {frequency === 'daily' && (
          <div className="flex gap-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={skipSaturday}
                onChange={e => setSkipSaturday(e.target.checked)}
                className="rounded accent-teal-500"
              />
              <span className="text-xs text-[color:var(--text-secondary)]">Pular Sabado</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={skipSunday}
                onChange={e => setSkipSunday(e.target.checked)}
                className="rounded accent-teal-500"
              />
              <span className="text-xs text-[color:var(--text-secondary)]">Pular Domingo</span>
            </label>
          </div>
        )}

        <SkipHolidaysCheckbox
          checked={effectiveSkipHolidays(skipHolidaysOverride, isBullet)}
          onChange={setSkipHolidaysOverride}
        />

        {/* Freelancer: datas customizadas */}
        {frequency === 'freelancer' && legacyFirstDueDate && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2 items-center">
              {[
                { label: 'Semanal', days: 7 },
                { label: 'Quinzenal', days: 15 },
                { label: 'Mensal', days: 30 },
              ].map(opt => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => {
                    setFreelancerInterval(opt.days);
                    const dates = buildFreelancerDates(parseInt(totalInstallments) || 1, legacyFirstDueDate, opt.days);
                    setFreelancerDates(dates);
                  }}
                  className={`type-label px-3 py-1.5 rounded-lg border transition-all text-xs ${
                    freelancerInterval === opt.days
                      ? 'bg-teal-600 border-teal-600 !text-white'
                      : 'bg-[color:var(--bg-base)] border-[color:var(--border-subtle)] text-[color:var(--text-muted)] hover:border-[color:var(--border-strong)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              <div className="flex items-center gap-1 ml-auto">
                <span className="text-[10px] text-[color:var(--text-muted)]">A cada</span>
                <input
                  type="number"
                  min={1}
                  className="w-12 bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-lg px-2 py-1 text-xs text-center text-[color:var(--text-primary)] outline-none focus:border-teal-500"
                  value={freelancerInterval}
                  onChange={e => setFreelancerInterval(Math.max(1, parseInt(e.target.value) || 1))}
                />
                <span className="text-[10px] text-[color:var(--text-muted)]">dias</span>
                <button
                  type="button"
                  onClick={() => {
                    const dates = buildFreelancerDates(parseInt(totalInstallments) || 1, legacyFirstDueDate, freelancerInterval);
                    setFreelancerDates(dates);
                  }}
                  className="type-label px-2 py-1 bg-teal-600 hover:bg-teal-500 !text-white rounded-lg transition-all text-xs"
                >
                  Aplicar
                </button>
              </div>
            </div>

            {freelancerDates.length > 0 && (
              <div className="rounded-xl border border-[color:var(--border-subtle)] overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2 bg-[color:var(--bg-base)] border-b border-[color:var(--border-subtle)]">
                  <span className="text-[10px] text-[color:var(--text-muted)]">{freelancerDates.length} datas editaveis</span>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-800">
                  {freelancerDates.map((dateStr, idx) => (
                    <div key={idx} className="flex items-center gap-2 px-3 py-1.5">
                      <span className="text-[10px] text-[color:var(--text-muted)] w-5 text-right">#{idx + 1}</span>
                      <input
                        type="date"
                        className="flex-1 bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-lg px-2 py-1 text-xs text-[color:var(--text-primary)] outline-none focus:border-teal-500"
                        value={dateStr}
                        onChange={e => {
                          const updated = [...freelancerDates];
                          updated[idx] = e.target.value;
                          setFreelancerDates(updated);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Secao 6: Dados do Contrato Antigo */}
      <div className={sectionCls}>
        <p className="type-label text-amber-400 flex items-center gap-1.5">
          <History size={12} /> Dados do empréstimo em andamento
        </p>
        <div>
          <label className={labelCls}>{isBullet ? 'Quando vence o 1º juros? *' : 'Data da 1a Parcela *'}</label>
          <input
            type="date"
            value={legacyFirstDueDate}
            onChange={e => { setLegacyFirstDueDate(e.target.value); setLegacyPaidCount(0); }}
            className={inputCls}
            style={{ maxWidth: '100%', boxSizing: 'border-box' }}
          />
          {isBullet && (
            <p className="text-[10px] text-[color:var(--text-muted)] mt-1">
              Não é o dia em que o cliente pegou o dinheiro. Ex.: pegou dia 19/11 e paga juros todo mês → 19/12.
            </p>
          )}
          {isBullet && legacyFirstDueDate && legacyFirstDueDate < getBrazilToday() && legacyPaidCount === 0 && (
            <p role="alert" data-testid="bullet-first-due-overdue-warning" className="text-[11px] text-amber-400 mt-1">
              Esse juros já está vencido e vai aparecer como atrasado. Se ele já pagou, marque em Ciclos de juros já recebidos.
            </p>
          )}
        </div>

        {legacyFirstDueDate && isBullet && (
          <div>
            <label className={labelCls}>Ciclos de juros já recebidos</label>
            <input type="number" inputMode="numeric" min={0} max={maxPaidAllowed} step={1} className={inputCls}
              value={legacyPaidCount}
              onChange={e => setLegacyPaidCount(Math.min(maxPaidAllowed, Math.max(0, parseInt(e.target.value) || 0)))} />
            <p className="text-[10px] text-[color:var(--text-muted)] mt-1">
              Só dá para marcar como pagas parcelas que já venceram (até {maxPaidAllowed} ciclo{maxPaidAllowed === 1 ? '' : 's'} desde a data da 1ª parcela).
            </p>
            <p className="text-[10px] text-amber-400 mt-1">
              {legacyPaidCount > 0
                ? <>Ciclos 1 a {legacyPaidCount} → <strong>JUROS PAGOS</strong> · Ciclo {legacyPaidCount + 1} → <strong>EM ABERTO</strong></>
                : <>Ciclo 1 → <strong>EM ABERTO</strong></>}
            </p>
          </div>
        )}

        {legacyFirstDueDate && !isBullet && (
          <div>
            <label className={labelCls}>
              Parcelas ja recebidas: <span className="text-amber-400">{legacyPaidCount} de {totalParcelasGeradas}</span>
            </label>
            <input
              type="range"
              min={0}
              max={maxPaidAllowed}
              value={legacyPaidCount}
              onChange={e => setLegacyPaidCount(Math.min(maxPaidAllowed, Number(e.target.value)))}
              className="w-full accent-amber-500"
            />
            <p className="text-[10px] text-[color:var(--text-muted)] mt-1">
              Só dá para marcar como pagas parcelas que já venceram
              {maxPaidAllowed < totalParcelasGeradas ? ` (até ${maxPaidAllowed} de ${totalParcelasGeradas} até hoje).` : '.'}
            </p>
            {legacyPaidCount > 0 && (
              <p className="text-[10px] text-amber-400 mt-1">
                Parcelas 1 a {legacyPaidCount} → <strong>PAGAS</strong> · Parcelas {legacyPaidCount + 1} a {totalParcelasGeradas} → <strong>PENDENTES</strong>
              </p>
            )}
          </div>
        )}

        <div>
          <label className={labelCls}>Codigo do Contrato Original (opcional)</label>
          <input
            type="text"
            value={legacyCode}
            onChange={e => setLegacyCode(e.target.value)}
            placeholder="Ex: CT14383727"
            className={inputCls}
          />
        </div>
      </div>

      {/* Erro */}
      {createError && (
        <div className="flex items-start gap-2 p-3 bg-red-900/20 border border-red-900/30 rounded-xl text-xs text-[color:var(--accent-danger)]">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />{createError}
        </div>
      )}

      {/* Botao de submissao */}
      <button
        onClick={handleSubmit}
        disabled={creating || (!hasDebtor && !(showNewDebtor && newDebtor.full_name))}
        className="w-full bg-teal-600 hover:bg-teal-500 disabled:opacity-50 disabled:cursor-not-allowed !text-white py-3.5 rounded-2xl type-label flex items-center justify-center gap-2 transition-all"
      >
        {creating ? <><Loader2 size={16} className="animate-spin" /> Criando...</> : <><CheckCircle2 size={16} /> Confirmar e Criar Contrato</>}
      </button>
    </div>
  );
};

export default LegacyContractPage;
