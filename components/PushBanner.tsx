import React, { useCallback, useEffect, useState } from 'react';
import { BellOff, X } from 'lucide-react';
import { collectPushEnv } from '../services/pushNotifications';
import { diagnosePush, shouldShowPushBanner, type PushDiagnosisCode } from '../services/pushDiagnosis';

const keyFor = (profileId: string) => `ef-push-banner-dismissed:${profileId}`;
function readDismissed(profileId: string): number | null {
  try { const v = localStorage.getItem(keyFor(profileId)); return v ? Number(v) : null; } catch { return null; }
}

interface Props { profileId: string; onOpen: () => void }

/**
 * Faixa discreta para administradores: avisa quando os avisos do celular estão
 * bloqueados ou desligados e leva a Ajustes → Avisos. Dá para fechar; volta só depois de 7 dias.
 */
const PushBanner: React.FC<Props> = ({ profileId, onOpen }) => {
  const [code, setCode] = useState<PushDiagnosisCode>('ok');
  const [dismissedAt, setDismissedAt] = useState<number | null>(() => readDismissed(profileId));

  const check = useCallback(async () => {
    try { setCode(diagnosePush(await collectPushEnv()).code); } catch { /* sem diagnóstico, sem faixa */ }
  }, []);

  useEffect(() => {
    check();
    const onBack = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onBack);
    return () => document.removeEventListener('visibilitychange', onBack);
  }, [check]);

  if (!shouldShowPushBanner(code, dismissedAt)) return null;

  const text = code === 'denied'
    ? 'Os avisos de cobrança estão bloqueados neste aparelho.'
    : code === 'ios-needs-install'
      ? 'Para receber avisos no iPhone, abra o app pelo ícone da tela de início.'
      : 'Os avisos de cobrança não estão ligados neste aparelho.';

  const close = () => {
    const now = Date.now();
    try { localStorage.setItem(keyFor(profileId), String(now)); } catch { /* storage indisponível */ }
    setDismissedAt(now);
  };

  return (
    <div role="status" data-testid="push-banner" data-code={code} className="flex items-center justify-between gap-3 rounded-2xl bg-[rgba(202,176,122,0.10)] px-4 py-2 text-[color:var(--text-primary)]">
      <span className="flex min-w-0 items-center gap-2 text-xs font-semibold">
        <BellOff size={13} className="shrink-0 text-[color:var(--accent-brass)]" />
        <span>{text}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <button type="button" onClick={onOpen} data-testid="push-banner-open" className="rounded-xl bg-[color:var(--accent-brass)] px-3 py-1.5 text-[0.625rem] font-semibold uppercase tracking-[0.08em] text-[color:var(--text-on-accent)]">Resolver</button>
        <button type="button" onClick={close} aria-label="Fechar" data-testid="push-banner-close" className="text-[color:var(--text-muted)]"><X size={14} /></button>
      </span>
    </div>
  );
};

export default PushBanner;
