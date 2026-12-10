import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, RefreshCw, Undo2, X } from 'lucide-react';
import { Company } from '../types';
import { getSupabase, parseSupabaseError } from '../services/supabase';
import {
  BR_STATES, ConfirmedHoliday, HolidaySuggestion, ShiftPreview,
  formatYmd, normalizeUf, previewLines, scopeLabel, weekdayName,
} from '../utils/holidays';

interface Props {
  company: Company | null;
  onRefreshCompanies?: () => Promise<void> | void;
}

const card = 'rounded-2xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] p-4';
const btnPrimary = 'px-4 py-2 rounded-xl text-sm font-bold bg-[color:var(--accent-brass)] hover:bg-[color:var(--accent-brass-strong)] text-[color:var(--text-on-accent)] disabled:opacity-50';
const btnGhost = 'px-4 py-2 rounded-xl text-sm font-semibold border border-[color:var(--border-subtle)] text-[color:var(--text-secondary)] hover:border-[color:var(--border-strong)] disabled:opacity-50';
const input = 'w-full rounded-xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-base)] px-3 py-2 text-sm text-[color:var(--text-primary)]';

type Dialog =
  | { kind: 'preview'; date: string; name: string; preview: ShiftPreview | null; error?: string }
  | { kind: 'undo'; holiday: ConfirmedHoliday }
  | null;

const HolidaysSettings: React.FC<Props> = ({ company, onRefreshCompanies }) => {
  const realCompany = company && !company.is_fallback ? company : null;
  const [city, setCity] = useState(company?.city || '');
  const [uf, setUf] = useState(company?.state || '');
  const [savingCity, setSavingCity] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<HolidaySuggestion[]>([]);
  const [confirmed, setConfirmed] = useState<ConfirmedHoliday[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [manualDate, setManualDate] = useState('');
  const [manualName, setManualName] = useState('');

  useEffect(() => {
    setCity(company?.city || '');
    setUf(company?.state || '');
  }, [company?.id, company?.city, company?.state]);

  const load = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase || !realCompany) return;
    setLoading(true);
    setError(null);
    try {
      const [up, list] = await Promise.all([
        supabase.rpc('upcoming_company_holidays', { p_company_id: realCompany.id, p_days: 180 }),
        supabase.rpc('list_company_holidays', { p_company_id: realCompany.id }),
      ]);
      if (up.error) throw up.error;
      if (list.error) throw list.error;
      setSuggestions(((up.data as any)?.items ?? []) as HolidaySuggestion[]);
      setConfirmed((list.data ?? []) as ConfirmedHoliday[]);
    } catch (e: any) {
      setError(parseSupabaseError(e));
    } finally {
      setLoading(false);
    }
  }, [realCompany?.id]);

  useEffect(() => { void load(); }, [load, company?.city, company?.state]);

  const saveCity = async () => {
    const supabase = getSupabase();
    if (!supabase || !realCompany) return;
    setSavingCity(true);
    setError(null);
    setNotice(null);
    try {
      const { error: err } = await supabase.from('companies')
        .update({ city: city.trim() || null, state: uf || null }).eq('id', realCompany.id);
      if (err) throw err;
      await onRefreshCompanies?.();
      setNotice('Cidade salva.');
      await load();
    } catch (e: any) {
      setError(parseSupabaseError(e));
    } finally {
      setSavingCity(false);
    }
  };

  const openPreview = async (date: string, name: string) => {
    const supabase = getSupabase();
    if (!supabase || !realCompany) return;
    setNotice(null);
    setDialog({ kind: 'preview', date, name, preview: null });
    try {
      const { data, error: err } = await supabase.rpc('preview_holiday_shift', { p_company_id: realCompany.id, p_date: date });
      if (err) throw err;
      setDialog({ kind: 'preview', date, name, preview: data as ShiftPreview });
    } catch (e: any) {
      setDialog({ kind: 'preview', date, name, preview: null, error: parseSupabaseError(e) });
    }
  };

  const confirmHoliday = async () => {
    const supabase = getSupabase();
    if (!supabase || !realCompany || dialog?.kind !== 'preview') return;
    setBusy(true);
    try {
      const { error: err } = await supabase.rpc('confirm_company_holiday', {
        p_company_id: realCompany.id, p_date: dialog.date, p_name: dialog.name,
      });
      if (err) throw err;
      setNotice(`Feriado de ${formatYmd(dialog.date)} confirmado. As cobranças foram ajustadas.`);
      setDialog(null);
      await load();
    } catch (e: any) {
      setDialog({ ...dialog, error: parseSupabaseError(e) });
    } finally {
      setBusy(false);
    }
  };

  const undoHoliday = async () => {
    const supabase = getSupabase();
    if (!supabase || dialog?.kind !== 'undo') return;
    setBusy(true);
    try {
      const { error: err } = await supabase.rpc('revert_company_holiday', { p_holiday_id: dialog.holiday.id });
      if (err) throw err;
      setNotice(`Feriado de ${formatYmd(dialog.holiday.date)} desfeito.`);
      setDialog(null);
      await load();
    } catch (e: any) {
      setDialog(null);
      setError(parseSupabaseError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!realCompany) {
    return (
      <div className={card} data-testid="holidays-no-company">
        <p className="text-sm font-semibold text-[color:var(--text-primary)]">Cadastre uma empresa primeiro</p>
        <p className="mt-1 text-sm text-[color:var(--text-muted)]">Os feriados ficam ligados à empresa. Salve os dados da empresa na aba Empresa e volte aqui.</p>
      </div>
    );
  }

  const suggested = suggestions.filter((s) => s.status === 'suggested');
  const hasCity = !!(realCompany.city && realCompany.state);

  return (
    <div className="space-y-8" data-testid="holidays-settings">
      <div>
        <h3 className="text-base font-bold text-[color:var(--text-primary)] mb-0.5">Feriados</h3>
        <p className="text-sm text-[color:var(--text-muted)]">
          Em dia de feriado você pode não cobrar. As parcelas desse dia passam para o próximo dia de cobrança, sem registrar falta.
          Nada muda sozinho: você sempre confirma.
        </p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-[color:var(--accent-danger-border)] bg-[color:var(--accent-danger-subtle)] px-4 py-3 text-sm text-[color:var(--accent-danger)]">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-[color:var(--accent-positive-border)] bg-[color:var(--accent-positive-subtle)] px-4 py-3 text-sm text-[color:var(--accent-positive)] flex items-center gap-2"><CheckCircle2 size={16} />{notice}</div>}

      <section className={card}>
        <p className="text-sm font-semibold text-[color:var(--text-primary)] mb-1">Cidade da empresa</p>
        <p className="text-xs text-[color:var(--text-muted)] mb-3">Usamos a cidade para sugerir os feriados do estado e do município.</p>
        <div className="flex flex-col sm:flex-row gap-3">
          <input aria-label="Cidade" className={input} placeholder="Ex.: Pau dos Ferros" value={city} onChange={(e) => setCity(e.target.value)} />
          <select aria-label="UF" className={input + ' sm:w-28'} value={uf} onChange={(e) => setUf(normalizeUf(e.target.value))}>
            <option value="">UF</option>
            {BR_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <button type="button" className={btnPrimary} disabled={savingCity} onClick={saveCity}>
            {savingCity ? 'Salvando...' : 'Salvar cidade'}
          </button>
        </div>
        {!hasCity && <p className="mt-3 text-xs text-[color:var(--text-muted)]">Defina a cidade e a UF para ver os feriados do estado e do município. Por enquanto só aparecem os nacionais.</p>}
      </section>

      <section>
        <div className="flex items-center justify-between mb-3">
          <p className="text-sm font-semibold text-[color:var(--text-primary)]">Próximos feriados</p>
          <button type="button" className="text-xs text-[color:var(--text-muted)] flex items-center gap-1" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Atualizar
          </button>
        </div>
        {suggested.length === 0 && !loading && <p className="text-sm text-[color:var(--text-muted)]" data-testid="holidays-empty">Nenhum feriado sugerido para os próximos meses.</p>}
        <ul className="space-y-2">
          {suggested.map((s) => (
            <li key={s.date + s.name} className={card + ' flex flex-col sm:flex-row sm:items-center gap-3'} data-testid="holiday-suggestion">
              <CalendarDays size={18} className="text-[color:var(--text-muted)] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-[color:var(--text-primary)]">{s.name}</p>
                <p className="text-xs text-[color:var(--text-muted)]">
                  {formatYmd(s.date)} · {weekdayName(s.weekday)} · {scopeLabel(s.scope)}
                  {s.kind === 'optional' ? ' · ponto facultativo' : ''}
                </p>
                {s.kind === 'optional' && <p className="text-xs text-[color:var(--text-faint)]">Muitos comércios abrem nesse dia. Só confirme se você não vai cobrar.</p>}
              </div>
              <button type="button" className={btnPrimary} onClick={() => void openPreview(s.date, s.name)}>Confirmar feriado</button>
            </li>
          ))}
        </ul>

        <div className={card + ' mt-4'}>
          <p className="text-sm font-semibold text-[color:var(--text-primary)] mb-2">Marcar outro dia sem cobrança</p>
          <div className="flex flex-col sm:flex-row gap-3">
            <input type="date" aria-label="Data do feriado" className={input + ' sm:w-48'} value={manualDate} onChange={(e) => setManualDate(e.target.value)} />
            <input aria-label="Nome do feriado" className={input} placeholder="Nome (opcional)" value={manualName} onChange={(e) => setManualName(e.target.value)} />
            <button type="button" className={btnGhost} disabled={!manualDate} onClick={() => void openPreview(manualDate, manualName.trim() || 'Dia sem cobrança')}>Ver o que muda</button>
          </div>
        </div>
      </section>

      <section>
        <p className="text-sm font-semibold text-[color:var(--text-primary)] mb-3">Feriados confirmados</p>
        {confirmed.length === 0 && <p className="text-sm text-[color:var(--text-muted)]" data-testid="holidays-confirmed-empty">Nenhum feriado confirmado ainda.</p>}
        <ul className="space-y-2">
          {confirmed.map((h) => (
            <li key={h.id} className={card + ' flex flex-col sm:flex-row sm:items-center gap-3'} data-testid="holiday-confirmed">
              <CheckCircle2 size={18} className="text-[color:var(--accent-positive)] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-[color:var(--text-primary)]">{h.name}</p>
                <p className="text-xs text-[color:var(--text-muted)]">
                  {formatYmd(h.date)}
                  {typeof h.summary?.installments_moved === 'number' ? ` · ${h.summary.installments_moved} parcelas adiadas` : ''}
                </p>
              </div>
              <button type="button" className={btnGhost + ' flex items-center gap-1'} onClick={() => setDialog({ kind: 'undo', holiday: h })}>
                <Undo2 size={14} /> Desfazer
              </button>
            </li>
          ))}
        </ul>
      </section>

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" data-testid="holiday-dialog">
          <div className="w-full max-w-md rounded-2xl bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h4 className="text-base font-bold text-[color:var(--text-primary)]">
                {dialog.kind === 'preview' ? `Confirmar feriado de ${formatYmd(dialog.date)}?` : `Desfazer o feriado de ${formatYmd(dialog.holiday.date)}?`}
              </h4>
              <button type="button" aria-label="Fechar" onClick={() => setDialog(null)} disabled={busy}><X size={18} /></button>
            </div>

            {dialog.kind === 'preview' && (
              <>
                <p className="text-sm text-[color:var(--text-secondary)]">{dialog.name}</p>
                {dialog.error && <p role="alert" className="text-sm text-[color:var(--accent-danger)]">{dialog.error}</p>}
                {!dialog.preview && !dialog.error && <p className="text-sm text-[color:var(--text-muted)]">Calculando o que muda...</p>}
                {dialog.preview && (
                  <>
                    <ul className="list-disc pl-5 space-y-1 text-sm text-[color:var(--text-secondary)]" data-testid="holiday-preview-lines">
                      {previewLines(dialog.preview).map((l) => <li key={l}>{l}</li>)}
                    </ul>
                    {!!dialog.preview.samples?.length && (
                      <div className="text-xs text-[color:var(--text-muted)]" data-testid="holiday-preview-samples">
                        <p className="font-semibold mb-1">Exemplos (antes → depois)</p>
                        <ul className="space-y-0.5">
                          {dialog.preview.samples.slice(0, 5).map((s) => (
                            <li key={s.investment_id + '-' + s.number}>Contrato {s.investment_id}, parcela {s.number}: {formatYmd(s.old_due)} → {formatYmd(s.new_due)}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {dialog.preview.already_confirmed && <p className="text-sm text-[color:var(--accent-danger)]">Esse dia já está confirmado.</p>}
                  </>
                )}
                <div className="flex justify-end gap-2">
                  <button type="button" className={btnGhost} onClick={() => setDialog(null)} disabled={busy}>Cancelar</button>
                  <button type="button" className={btnPrimary} onClick={confirmHoliday}
                    disabled={busy || !dialog.preview || !!dialog.preview.already_confirmed}>
                    {busy ? 'Confirmando...' : 'Confirmar'}
                  </button>
                </div>
              </>
            )}

            {dialog.kind === 'undo' && (
              <>
                <p className="text-sm text-[color:var(--text-secondary)]">
                  As parcelas voltam para as datas de antes. As que já foram pagas ou editadas depois ficam como estão.
                </p>
                <div className="flex justify-end gap-2">
                  <button type="button" className={btnGhost} onClick={() => setDialog(null)} disabled={busy}>Voltar</button>
                  <button type="button" className={btnPrimary} onClick={undoHoliday} disabled={busy}>{busy ? 'Desfazendo...' : 'Sim, desfazer'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default HolidaysSettings;
