import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, Loader2, Wallet } from 'lucide-react';
import { getSupabase } from '../../services/supabase';
import { useCompanyContext } from '../../services/companyScope';
import { addDaysBR, getBrazilToday } from '../../services/dateUtils';
import {
  aggregateCashDay, dayWindowUTC, METHOD_LABEL,
  type CashDaySummary, type CashMethodKey, type CashTxRow,
} from '../../services/cashDay';

interface Props { tenantId?: string | null }

const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDay = (ymd: string) => { const [y, m, d] = ymd.split('-'); return `${d}/${m}/${y}`; };
const fmtHour = (iso: string) =>
  new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });

const chunk = <T,>(arr: T[], n: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const TYPES = ['payment', 'avulso', 'bullet_interest', 'bullet_settlement', 'surplus_applied', 'reversal'];

export const CashDayView: React.FC<Props> = ({ tenantId }) => {
  const { activeCompanyId } = useCompanyContext();
  const [today, setToday] = useState(() => getBrazilToday());
  const todayRef = useRef(today);
  const yesterday = useMemo(() => addDaysBR(today, -1), [today]);
  const [day, setDay] = useState(today);
  useEffect(() => {
    const refresh = () => {
      const t = getBrazilToday();
      const prev = todayRef.current;
      if (t === prev) return;
      todayRef.current = t;
      setToday(t);
      setDay(d => (d === prev ? t : d));
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    const id = window.setInterval(refresh, 60_000);
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); window.clearInterval(id); };
  }, []);
  const [rows, setRows] = useState<CashTxRow[]>([]);
  const [inv, setInv] = useState<Record<number, { company_id: string | null; payer_id: string | null; name: string }>>({});
  const [instNum, setInstNum] = useState<Record<string, number>>({});
  const [loadingState, setLoading] = useState(true);
  const [loadedDay, setLoadedDay] = useState<string | null>(null);
  // enquanto as linhas na tela forem de outro dia, trata como carregando (evita piscar "R$ 0,00" ao trocar de dia)
  const loading = loadingState || loadedDay !== `${day}|${tenantId ?? ''}`;
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CashMethodKey | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true); setError(null); setFilter(null);
      try {
        const supabase = getSupabase();
        if (!supabase) throw new Error('sem conexão');
        const { startISO, endISO } = dayWindowUTC(day);
        // Pagina de 1000 em 1000: o servidor corta respostas grandes (max-rows) sem avisar.
        const PAGE = 1000;
        const txs: CashTxRow[] = []; const seenIds = new Set<string>();
        for (let from = 0; ; from += PAGE) {
          let q = supabase.from('payment_transactions')
            .select('id,investment_id,installment_id,transaction_type,amount,payment_method,receipt_id,notes,created_at')
            .in('transaction_type', TYPES)
            .gte('created_at', startISO).lt('created_at', endISO)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, from + PAGE - 1);
          if (tenantId) q = q.eq('tenant_id', tenantId);
          const { data, error: e1 } = await q;
          if (e1) throw e1;
          for (const row of (data || []) as CashTxRow[]) {
            // dedup por id: uma baixa inserida entre páginas desloca o offset e repetiria a linha da fronteira
            if (!seenIds.has(row.id)) { seenIds.add(row.id); txs.push(row); }
          }
          if (!data || data.length < PAGE) break;
        }

        const invIds = Array.from(new Set(txs.map(t => t.investment_id)));
        const instIds = Array.from(new Set(txs.map(t => t.installment_id).filter(Boolean) as string[]));
        type InvInfo = { company_id: string | null; payer_id: string | null; name: string };
        const invMap: Record<number, InvInfo> = {};
        const payerIds = new Set<string>();
        for (const ids of chunk(invIds, 150)) {
          const { data: d, error: eInv } = await supabase.from('investments').select('id,company_id,payer_id,asset_name').in('id', ids);
          if (eInv) throw eInv;
          (d || []).forEach((i: any) => { invMap[i.id] = { company_id: i.company_id ?? null, payer_id: i.payer_id ?? null, name: i.asset_name || '' }; if (i.payer_id) payerIds.add(i.payer_id); });
        }
        const names: Record<string, string> = {};
        for (const ids of chunk(Array.from(payerIds), 150)) {
          const { data: d, error: eProf } = await supabase.from('profiles').select('id,full_name').in('id', ids);
          if (eProf) throw eProf;
          (d || []).forEach((p: any) => { names[p.id] = p.full_name; });
        }
        const nums: Record<string, number> = {};
        for (const ids of chunk(instIds, 150)) {
          const { data: d, error: eInst } = await supabase.from('loan_installments').select('id,number').in('id', ids);
          if (eInst) throw eInst;
          (d || []).forEach((i: any) => { nums[i.id] = i.number; });
        }
        (Object.values(invMap) as InvInfo[]).forEach(v => { v.name = (v.payer_id && names[v.payer_id]) || v.name || 'Cliente'; });
        if (cancelled) return;
        setInv(invMap); setInstNum(nums); setRows(txs);
      } catch (err: any) {
        if (!cancelled) { setError(err?.message || 'Não consegui carregar o caixa.'); setRows([]); }
      } finally {
        if (!cancelled) { setLoading(false); setLoadedDay(`${day}|${tenantId ?? ''}`); }
      }
    })();
    return () => { cancelled = true; };
  }, [day, tenantId]);

  // Escopo de empresa: com uma empresa ativa, só contratos dela.
  const scoped = useMemo(
    () => (activeCompanyId ? rows.filter(r => inv[r.investment_id]?.company_id === activeCompanyId) : rows),
    [rows, inv, activeCompanyId],
  );
  const summary: CashDaySummary = useMemo(() => aggregateCashDay(scoped, day), [scoped, day]);
  const list = filter ? summary.entries.filter(e => e.method === filter) : summary.entries;

  const cards: { key: CashMethodKey; show: boolean }[] = [
    { key: 'dinheiro', show: true },
    { key: 'pix', show: true },
    { key: 'outros', show: summary.byMethod.outros.count > 0 },
    { key: 'naoInformado', show: summary.byMethod.naoInformado.count > 0 },
  ];
  const dayBtn = (active: boolean): React.CSSProperties => ({
    background: active ? 'var(--accent-steel)' : 'var(--bg-elevated)',
    color: active ? '#fff' : 'var(--text-primary)',
    border: '1px solid var(--border-subtle)',
  });
  const dayLabel = day === today ? 'hoje' : day === yesterday ? 'ontem' : fmtDay(day);

  return (
    <div className="space-y-4" data-testid="caixa-do-dia">
      <div className="flex items-center gap-2">
        <Wallet size={20} style={{ color: 'var(--text-primary)' }} />
        <h2 className="type-body font-bold" style={{ color: 'var(--text-primary)' }}>Caixa do dia</h2>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <button onClick={() => setDay(today)} className="px-4 py-2 rounded-xl text-sm font-semibold" style={dayBtn(day === today)}>Hoje</button>
        <button onClick={() => setDay(yesterday)} className="px-4 py-2 rounded-xl text-sm font-semibold" style={dayBtn(day === yesterday)}>Ontem</button>
        <input
          type="date" value={day} max={today} aria-label="Escolher data"
          onChange={e => { if (e.target.value) setDay(e.target.value > today ? today : e.target.value); }}
          className="px-3 py-2 rounded-xl text-sm" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }}
        />
      </div>

      <div className="panel-card rounded-[1.6rem] px-5 py-5">
        <p className="type-label" style={{ color: 'var(--text-muted)' }}>Entrou {dayLabel}{dayLabel !== fmtDay(day) ? ` (${fmtDay(day)})` : ''}</p>
        <p className="text-3xl font-black mt-1" style={{ color: 'var(--text-primary)' }} data-testid="caixa-total">{loading || error ? '—' : fmt(summary.total)}</p>
        {!loading && !error && <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{summary.count} pagamento{summary.count !== 1 ? 's' : ''}</p>}
      </div>

      {error && !loading && (
        <div className="rounded-2xl px-4 py-3 text-sm" style={{ background: 'rgba(198,126,105,0.12)', color: 'var(--accent-danger)' }}>
          Não consegui carregar o caixa. Tente de novo em instantes.
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 className="animate-spin" size={22} style={{ color: 'var(--text-muted)' }} /></div>
      ) : error ? null : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {cards.filter(c => c.show).map(c => {
              const b = summary.byMethod[c.key];
              const active = filter === c.key;
              return (
                <button
                  key={c.key} data-testid={`caixa-card-${c.key}`}
                  onClick={() => setFilter(active ? null : c.key)}
                  className="text-left rounded-2xl px-4 py-3 transition-all active:scale-95"
                  style={{ background: 'var(--bg-elevated)', border: active ? '2px solid var(--accent-steel)' : '1px solid var(--border-subtle)' }}
                >
                  <p className="type-label" style={{ color: 'var(--text-muted)' }}>{METHOD_LABEL[c.key]}</p>
                  <p className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{fmt(b.total)}</p>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{b.count} pagamento{b.count !== 1 ? 's' : ''}</p>
                </button>
              );
            })}
          </div>

          {summary.reversalCount > 0 && (
            <p className="text-xs px-1" style={{ color: 'var(--accent-warning)' }}>
              Neste dia houve {summary.reversalCount} estorno{summary.reversalCount !== 1 ? 's' : ''} ({fmt(summary.reversalAmount)}). Esse valor não foi descontado acima.
            </p>
          )}

          {summary.count === 0 ? (
            <div className="panel-card rounded-[1.6rem] px-5 py-8 text-center" data-testid="caixa-vazio">
              <Banknote size={28} className="mx-auto mb-2" style={{ color: 'var(--text-faint)' }} />
              <p className="type-body font-semibold" style={{ color: 'var(--text-primary)' }}>Nenhum pagamento recebido em {fmtDay(day)}.</p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="type-label px-1" style={{ color: 'var(--text-muted)' }}>
                {filter ? `Só ${METHOD_LABEL[filter]} — toque no card de novo para ver tudo` : 'Pagamentos do dia'}
              </p>
              {list.map(e => {
                const i = inv[e.investment_id];
                const n = e.installment_id ? instNum[e.installment_id] : undefined;
                return (
                  <div key={e.id} data-testid="caixa-item" className="rounded-2xl px-4 py-3 flex items-center justify-between gap-3"
                    style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{i?.name || 'Cliente'}</p>
                      <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                        Contrato #{e.investment_id}{n ? ` · parcela ${n}` : e.type === 'avulso' ? ' · avulso' : e.type.startsWith('bullet') ? ' · bullet' : ''} · {fmtHour(e.created_at)}{e.surplus ? ` · inclui sobra de ${fmt(e.surplus)}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{fmt(e.amount)}</p>
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{e.method === 'outros' ? (e.methodRaw || 'Outra forma') : METHOD_LABEL[e.method]}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
