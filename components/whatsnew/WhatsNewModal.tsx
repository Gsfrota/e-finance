import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, History, CircleHelp, ShieldCheck } from 'lucide-react';
import type { WhatsNewRelease, WhatsNewItem } from './changelog';
import { HelpLink } from '../help/HelpCenter';

const ICONS: Record<NonNullable<WhatsNewItem['icon']>, React.ReactNode> = {
  history: <History size={20} />,
  help: <CircleHelp size={20} />,
  shield: <ShieldCheck size={20} />,
  sparkles: <Sparkles size={20} />,
};

interface WhatsNewModalProps {
  releases: WhatsNewRelease[];
  onClose: () => void;
}

/** Janela de novidades: folha deslizante no celular, centralizada no computador. */
const WhatsNewModal: React.FC<WhatsNewModalProps> = ({ releases, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[900] flex items-end sm:items-center justify-center bg-black/60 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Novidades"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-base)] shadow-2xl"
      >
        <div className="px-5 pt-5 pb-3 flex items-center gap-3">
          <span className="shrink-0 w-11 h-11 rounded-2xl bg-[color:var(--bg-elevated)] border border-[color:var(--border-subtle)] text-[color:var(--accent-brass)] flex items-center justify-center">
            <Sparkles size={20} />
          </span>
          <div>
            <p className="type-label text-[color:var(--text-muted)]">O que mudou no app</p>
            <h2 className="type-heading text-[color:var(--text-primary)]">Novidades</h2>
          </div>
        </div>

        <div className="px-5 pb-3 overflow-y-auto space-y-5">
          {releases.map(release => (
            <section key={release.id} className="space-y-3">
              {releases.length > 1 && (
                <p className="type-label text-[color:var(--text-muted)]">{release.title} · {release.date}</p>
              )}
              {release.items.map(item => (
                <div key={item.title} className="rounded-3xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] p-4 flex gap-3">
                  <span className="shrink-0 w-10 h-10 rounded-2xl bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] text-[color:var(--accent-brass)] flex items-center justify-center">
                    {ICONS[item.icon || 'sparkles']}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="type-subheading text-[color:var(--text-primary)]">{item.title}</h3>
                    <p className="type-body text-[color:var(--text-secondary)] mt-1">{item.description}</p>
                    {item.tutorialSlug && (
                      <div className="mt-3">
                        <HelpLink slug={item.tutorialSlug} label="Ver como funciona" />
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </section>
          ))}
        </div>

        <div className="px-5 pt-3 pb-5" style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[48px] rounded-2xl bg-[color:var(--accent-brass)] text-[color:var(--bg-base)] font-bold text-base"
          >
            Entendi
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default WhatsNewModal;
