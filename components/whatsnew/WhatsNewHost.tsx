import React, { useEffect, useState, useCallback } from 'react';
import WhatsNewModal from './WhatsNewModal';
import { CHANGELOG, WhatsNewRelease } from './changelog';
import { decideWhatsNew, readSeen, writeSeen } from './whatsNewLogic';

export const OPEN_WHATSNEW_EVENT = 'ef:open-whatsnew';

/** Abre as novidades (histórico completo) de qualquer lugar do app, ex.: item do menu. */
export const openWhatsNew = () => window.dispatchEvent(new Event(OPEN_WHATSNEW_EVENT));

/**
 * Renderize só depois do app carregado (perfil pronto) e dentro do AppLockGate:
 * assim o popup nunca aparece no login nem por cima do bloqueio por PIN.
 */
const WhatsNewHost: React.FC<{ profileId: string; profileCreatedAt?: string | null }> = ({ profileId, profileCreatedAt }) => {
  const [releases, setReleases] = useState<WhatsNewRelease[] | null>(null);

  useEffect(() => {
    const decision = decideWhatsNew(CHANGELOG, readSeen(profileId), profileCreatedAt);
    if (decision.markSeenId) writeSeen(profileId, decision.markSeenId);
    setReleases(decision.show.length ? decision.show : null);
  }, [profileId, profileCreatedAt]);

  useEffect(() => {
    const onOpen = () => setReleases(CHANGELOG);
    window.addEventListener(OPEN_WHATSNEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WHATSNEW_EVENT, onOpen);
  }, []);

  const close = useCallback(() => {
    if (CHANGELOG[0]) writeSeen(profileId, CHANGELOG[0].id);
    setReleases(null);
  }, [profileId]);

  if (!releases) return null;
  return <WhatsNewModal releases={releases} onClose={close} />;
};

export default WhatsNewHost;
