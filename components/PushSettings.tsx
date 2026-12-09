import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Send, Share, PlusSquare, RefreshCw } from 'lucide-react';
import {
  getPushSupport, getCurrentSubscription, enablePush, disablePush, sendTestPush,
  loadPushPrefs, savePushPrefs, DEFAULT_PUSH_PREFS, type PushPrefs,
} from '../services/pushNotifications';

const btn = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-colors disabled:opacity-50';
const primary = `${btn} bg-[color:var(--accent-brass)] hover:bg-[color:var(--accent-brass-strong)] text-[color:var(--text-on-accent)]`;
const ghost = `${btn} border border-[color:var(--border-subtle)] text-[color:var(--text-primary)] hover:bg-white/[0.04]`;

const PushSettings: React.FC = () => {
  const support = getPushSupport();
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [prefs, setPrefs] = useState<PushPrefs>(DEFAULT_PUSH_PREFS);

  const refresh = useCallback(async () => {
    const sub = await getCurrentSubscription().catch(() => null);
    setActive(!!sub && Notification.permission === 'granted');
  }, []);

  useEffect(() => {
    if (support !== 'ok') return;
    refresh();
    loadPushPrefs().then(setPrefs);
  }, [support, refresh]);

  const run = async (fn: () => Promise<void>, okText: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ kind: 'ok', text: okText }); }
    catch (e) { setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Algo deu errado.' }); }
    finally { setBusy(false); await refresh(); }
  };

  if (support === 'ios-needs-install') {
    return (
      <div data-testid="push-ios-install" className="rounded-2xl border border-[rgba(202,176,122,0.25)] bg-[rgba(202,176,122,0.08)] p-5 space-y-3">
        <p className="text-sm font-semibold text-[color:var(--text-primary)]">Para receber avisos no iPhone, primeiro instale o app</p>
        <ol className="text-sm text-[color:var(--text-muted)] space-y-2 list-decimal list-inside">
          <li>Abra este site no <b>Safari</b>.</li>
          <li>Toque no botão de compartilhar <Share size={14} className="inline -mt-0.5" />.</li>
          <li>Escolha <b>"Adicionar à Tela de Início"</b> <PlusSquare size={14} className="inline -mt-0.5" />.</li>
          <li>Abra o app pelo ícone novo e volte aqui para ativar os avisos.</li>
        </ol>
        <p className="text-xs text-[color:var(--text-faint)]">Precisa do iPhone com iOS 16.4 ou mais novo.</p>
      </div>
    );
  }
  if (support === 'unsupported') {
    return <p data-testid="push-unsupported" className="text-sm text-[color:var(--text-muted)]">Este aparelho ou navegador não aceita avisos. Tente pelo Chrome (Android) ou pelo app instalado no iPhone.</p>;
  }
  if (support === 'no-key') {
    return <p data-testid="push-nokey" className="text-sm text-[color:var(--text-muted)]">Os avisos ainda não foram liberados para a sua conta. Fale com o suporte.</p>;
  }

  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  const setTime = (k: 'morning_time' | 'eve_time', v: string) => setPrefs((p) => ({ ...p, [k]: v }));

  return (
    <div className="space-y-6" data-testid="push-settings">
      <div className="flex flex-wrap items-center gap-3">
        <span data-testid="push-status" className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wider ${active ? 'bg-green-600/20 text-green-400' : 'bg-white/5 text-[color:var(--text-muted)]'}`}>
          {active ? <Bell size={13} /> : <BellOff size={13} />}{active ? 'Avisos ativados' : 'Avisos desativados'}
        </span>
        {!active ? (
          <button type="button" disabled={busy || blocked} onClick={() => run(enablePush, 'Pronto! Os avisos estão ativados neste aparelho.')} className={primary}>
            <Bell size={15} /> Ativar avisos
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => run(sendTestPush, 'Aviso de teste enviado. Ele deve chegar em instantes.')} className={primary}>
              <Send size={15} /> Enviar aviso de teste
            </button>
            <button type="button" disabled={busy} onClick={() => run(disablePush, 'Avisos desativados neste aparelho.')} className={ghost}>
              <BellOff size={15} /> Desativar
            </button>
          </>
        )}
      </div>
      {blocked && <p className="text-sm text-[color:var(--accent-danger)]">As notificações estão bloqueadas neste aparelho. Libere nas configurações do navegador para ativar.</p>}
      {msg && <p data-testid="push-msg" className={`text-sm ${msg.kind === 'ok' ? 'text-green-400' : 'text-[color:var(--accent-danger)]'}`}>{msg.text}</p>}

      <div className="border-t border-[color:var(--border-subtle)] pt-5 space-y-4">
        <p className="text-sm text-[color:var(--text-muted)]">
          Todo dia, inclusive sábado e domingo, eu te aviso o que vence e o que está atrasado. No fim da tarde, lembro dos clientes <b>mensais</b> que vencem no dia seguinte (na sexta, do fim de semana e da segunda).
        </p>
        <label className="flex items-center gap-3 text-sm text-[color:var(--text-primary)]">
          <input type="checkbox" checked={prefs.enabled} onChange={(e) => setPrefs((p) => ({ ...p, enabled: e.target.checked }))} />
          Receber os avisos automáticos
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-[color:var(--text-muted)]">Resumo do dia
            <input type="time" value={prefs.morning_time} onChange={(e) => setTime('morning_time', e.target.value)}
              className="mt-1 w-full bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl px-4 py-2.5 text-[color:var(--text-primary)] text-sm" />
          </label>
          <label className="text-sm text-[color:var(--text-muted)]">Lembrete da véspera (clientes mensais)
            <input type="time" value={prefs.eve_time} onChange={(e) => setTime('eve_time', e.target.value)}
              className="mt-1 w-full bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] rounded-xl px-4 py-2.5 text-[color:var(--text-primary)] text-sm" />
          </label>
        </div>
        <button type="button" disabled={busy} onClick={() => run(() => savePushPrefs(prefs), 'Horários salvos.')} className={ghost}>
          {busy ? <RefreshCw className="animate-spin" size={15} /> : null} Salvar horários
        </button>
        <p className="text-xs text-[color:var(--text-faint)]">Horário de Brasília.</p>
      </div>
    </div>
  );
};

export default PushSettings;
