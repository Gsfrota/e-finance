import React, { useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import { UPDATE_EVENT, applyUpdate, getAvailableUpdate } from '../services/autoUpdate';

const subscribe = (onChange: () => void) => {
  window.addEventListener(UPDATE_EVENT, onChange);
  return () => window.removeEventListener(UPDATE_EVENT, onChange);
};

/**
 * Faixa discreta "Nova versão disponível". Só aparece quando o servidor publicou
 * uma versão diferente da que está rodando; nunca recarrega sozinha — o usuário
 * pode estar no meio de uma baixa e toca em "Atualizar" quando quiser.
 */
const UpdateBanner: React.FC = () => {
  const version = useSyncExternalStore(subscribe, getAvailableUpdate, () => null);
  if (!version) return null;

  return (
    <div
      role="status"
      data-testid="update-banner"
      className="flex items-center justify-between gap-3 rounded-2xl bg-[rgba(240,180,41,0.14)] px-4 py-2 text-[color:var(--accent-brass)]"
    >
      <span className="flex min-w-0 items-center gap-2 text-xs font-semibold">
        <RefreshCw size={13} className="shrink-0" />
        <span className="truncate">Nova versão disponível</span>
      </span>
      <button
        type="button"
        onClick={applyUpdate}
        data-testid="update-banner-apply"
        className="type-label shrink-0 rounded-xl bg-[color:var(--accent-brass)] px-3 py-1.5 text-xs font-bold text-[color:var(--bg-base)]"
      >
        Atualizar
      </button>
    </div>
  );
};

export default UpdateBanner;
