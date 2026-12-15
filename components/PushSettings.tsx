import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Send, RefreshCw, CheckCircle2, AlertTriangle, Settings2, Smartphone } from 'lucide-react';
import {
  collectPushEnv, enablePush, disablePush, resubscribePush, sendTestPush,
  loadPushPrefs, savePushPrefs, DEFAULT_PUSH_PREFS, type PushPrefs,
} from '../services/pushNotifications';
import { diagnosePush, formatHora, PushError, type PushDiagnosis, type PushEnv } from '../services/pushDiagnosis';
import PushGuideModal, { type PushGuideKind } from './PushGuideModal';

const btn = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-colors disabled:opacity-50';
const primary = `${btn} bg-[color:var(--accent-brass)] hover:bg-[color:var(--accent-brass-strong)] text-[color:var(--text-on-accent)]`;
const big = 'w-full sm:w-auto px-6 py-4 text-base';
const ghost = `${btn} border border-[color:var(--border-subtle)] text-[color:var(--text-primary)] hover:bg-white/[0.04]`;

const CARD: Record<PushDiagnosis['severity'], string> = {
  ok: 'border-green-600/30 bg-green-600/10',
  info: 'border-[rgba(202,176,122,0.25)] bg-[rgba(202,176,122,0.08)]',
  warn: 'border-[rgba(240,180,41,0.35)] bg-[rgba(240,180,41,0.10)]',
  error: 'border-red-500/30 bg-red-500/10',
};

type TestStage = 'idle' | 'sent' | 'arrived' | 'missing';

const PushSettings: React.FC = () => {
  const [env, setEnv] = useState<PushEnv | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [prefs, setPrefs] = useState<PushPrefs>(DEFAULT_PUSH_PREFS);
  const [guide, setGuide] = useState<PushGuideKind | null>(null);
  const [msgGuide, setMsgGuide] = useState<PushGuideKind | null>(null);
  const [stage, setStage] = useState<TestStage>('idle');
  const autoTried = useRef(false);

  const diag = env ? diagnosePush({ ...env, autoEnabled: prefs.enabled }) : null;

  const refresh = useCallback(async () => {
    const e = await collectPushEnv().catch(() => null);
    if (e) setEnv(e);
  }, []);

  // Reavalia ao abrir e ao voltar para o app (depois de mexer nos Ajustes do celular).
  useEffect(() => {
    refresh();
    loadPushPrefs().then(setPrefs);
    const onBack = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack); };
  }, [refresh]);

  const run = async (fn: () => Promise<void>, okText: string | null) => {
    setBusy(true); setMsg(null); setMsgGuide(null);
    try { await fn(); if (okText) setMsg({ kind: 'ok', text: okText }); }
    catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Algo deu errado.' });
      setMsgGuide(e instanceof PushError && e.guide ? e.guide : null);
    }
    finally { setBusy(false); await refresh(); }
  };

  // Permitido mas sem inscrição: refaz sozinho, uma vez por abertura da tela.
  useEffect(() => {
    if (diag?.code !== 'needs-resubscribe' || autoTried.current) return;
    autoTried.current = true;
    run(resubscribePush, 'Pronto! Refiz a ligação dos avisos neste aparelho.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diag?.code]);

  const doTest = async () => {
    setBusy(true); setMsg(null); setMsgGuide(null); setStage('idle');
    try {
      const r = await sendTestPush();
      setStage('sent');
      setMsg({ kind: 'ok', text: r.resubscribed
        ? 'A ligação anterior tinha vencido, então refiz tudo e mandei o aviso de novo. Ele deve chegar em instantes.'
        : 'Aviso enviado. Ele deve chegar em alguns segundos.' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Algo deu errado.' });
      setMsgGuide(e instanceof PushError && e.guide ? e.guide : null);
    } finally { setBusy(false); await refresh(); }
  };

  if (!env || !diag) {
    return <p data-testid="push-loading" className="text-sm text-[color:var(--text-muted)]">Verificando os avisos neste aparelho…</p>;
  }

  const setTime = (k: 'morning_time' | 'eve_time', v: string) => setPrefs((p) => ({ ...p, [k]: v }));
  const Icon = diag.severity === 'ok' ? CheckCircle2 : diag.severity === 'info' ? Bell : AlertTriangle;
  const ok = diag.code === 'ok';
  const working = ok || diag.code === 'auto-off';
  const canShowPrefs = working || diag.code === 'disabled' || diag.code === 'needs-resubscribe' || diag.code === 'needs-permission';

  const onMainAction = () => {
    if (diag.action === 'enable') run(enablePush, 'Pronto! Os avisos estão ligados neste aparelho.');
    else if (diag.action === 'resubscribe') run(resubscribePush, 'Pronto! Refiz a ligação dos avisos neste aparelho.');
    else if (diag.action === 'open-settings') setGuide('permission');
    else if (diag.action === 'install-guide') setGuide('install');
  };

  return (
    <div className="space-y-6" data-testid="push-settings">
      <div data-testid="push-diagnosis" data-code={diag.code} className={`rounded-2xl border p-5 space-y-3 ${CARD[diag.severity]}`}>
        <div className="flex items-start gap-3">
          <Icon size={22} className={diag.severity === 'ok' ? 'text-[color:var(--accent-success-text)]' : diag.severity === 'error' ? 'text-red-400' : 'text-[color:var(--accent-brass)]'} />
          <div className="space-y-1">
            <p data-testid="push-status" className="text-base font-bold text-[color:var(--text-primary)]">
              {ok ? 'Avisos ligados ✅' : diag.title}
            </p>
            <p className="text-sm text-[color:var(--text-muted)]">
              {ok
                ? `Tudo certo neste aparelho. Você recebe o resumo do dia às ${formatHora(prefs.morning_time)} e o lembrete da véspera às ${formatHora(prefs.eve_time)}.`
                : diag.message}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          {diag.action !== 'none' && (
            <button type="button" disabled={busy} onClick={onMainAction} data-testid={diag.action === 'open-settings' ? 'push-open-settings' : undefined} className={`${primary} ${diag.action === 'enable' ? big : ''}`}>
              {diag.action === 'enable' ? <Bell size={18} /> : diag.action === 'install-guide' ? <Smartphone size={16} /> : <Settings2 size={16} />}
              {diag.actionLabel}
            </button>
          )}
          {working && (
            <>
              <button type="button" disabled={busy} onClick={doTest} data-testid="push-test" className={primary}>
                {busy ? <RefreshCw className="animate-spin" size={15} /> : <Send size={15} />} Mandar aviso de teste
              </button>
              <button type="button" onClick={() => setGuide('permission')} data-testid="push-open-settings" className={ghost}>
                <Settings2 size={15} /> Abrir configurações
              </button>
              <button type="button" disabled={busy} onClick={() => run(disablePush, 'Avisos desligados neste aparelho.')} className={ghost}>
                <BellOff size={15} /> Desligar
              </button>
            </>
          )}
        </div>
        {diag.code === 'denied' && (
          <p className="text-xs text-[color:var(--text-muted)]">O app não consegue abrir os ajustes do celular sozinho. Siga o passo a passo e volte: esta tela confere de novo quando você retornar.</p>
        )}
      </div>

      {msg && <p data-testid="push-msg" className={`text-sm ${msg.kind === 'ok' ? 'text-[color:var(--accent-success-text)]' : 'text-[color:var(--accent-danger)]'}`}>{msg.text}</p>}
      {msg?.kind === 'err' && msgGuide && (
        <button type="button" data-testid="push-msg-guide" className={ghost} onClick={() => setGuide(msgGuide)}>Ver o passo a passo</button>
      )}

      {stage === 'sent' && (
        <div data-testid="push-arrived-ask" className="rounded-2xl border border-[color:var(--border-subtle)] p-4 space-y-3">
          <p className="text-sm font-semibold text-[color:var(--text-primary)]">Chegou o aviso no celular?</p>
          <div className="flex gap-3">
            <button type="button" className={primary} onClick={() => setStage('arrived')}>Sim, chegou</button>
            <button type="button" className={ghost} onClick={() => { setStage('missing'); setGuide('dnd'); }}>Não chegou</button>
          </div>
        </div>
      )}
      {stage === 'arrived' && <p data-testid="push-arrived-yes" className="text-sm text-[color:var(--accent-success-text)]">Perfeito! Os avisos estão funcionando. ✅</p>}
      {stage === 'missing' && (
        <div data-testid="push-arrived-no" className="rounded-2xl border border-[rgba(240,180,41,0.35)] bg-[rgba(240,180,41,0.10)] p-4 space-y-3">
          <p className="text-sm text-[color:var(--text-primary)]">Sem problema. Confira o Foco/Não perturbe e as notificações do celular e teste de novo.</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className={ghost} onClick={() => setGuide('dnd')}>Ver o que conferir</button>
            <button type="button" disabled={busy} className={primary} onClick={doTest}><Send size={15} /> Testar de novo</button>
          </div>
        </div>
      )}

      {canShowPrefs && (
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
      )}

      {guide && <PushGuideModal kind={guide} platform={env.platform} onClose={() => { setGuide(null); refresh(); }} />}
    </div>
  );
};

export default PushSettings;
