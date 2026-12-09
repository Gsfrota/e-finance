import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeft, Banknote, ChevronRight, CircleHelp, FilePlus, History, Lightbulb, UserPlus, X } from 'lucide-react';
import { Tutorial, TUTORIALS, getTutorial, tutorialAsset } from './tutorials';

const ICONS: Record<Tutorial['icon'], React.ReactNode> = {
  'user-plus': <UserPlus size={22} />,
  history: <History size={22} />,
  'file-plus': <FilePlus size={22} />,
  banknote: <Banknote size={22} />,
  alert: <AlertTriangle size={22} />,
};

/** Troca **texto** por negrito. */
const Rich: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
      i % 2 === 1 ? <strong key={i} className="font-bold text-[color:var(--text-primary)]">{part}</strong> : <React.Fragment key={i}>{part}</React.Fragment>
    )}
  </>
);

const TutorialView: React.FC<{ tutorial: Tutorial }> = ({ tutorial }) => {
  const [videoFailed, setVideoFailed] = useState(false);
  return (
    <div className="space-y-6">
      <div>
        <h2 className="type-heading text-[color:var(--text-primary)]">{tutorial.title}</h2>
        <p className="type-body text-[color:var(--text-secondary)] mt-2">{tutorial.summary}</p>
      </div>

      {!videoFailed && (
        <div className="rounded-3xl overflow-hidden border border-[color:var(--border-subtle)] bg-black">
          <video
            key={tutorial.slug}
            src={tutorialAsset(tutorial.slug, 'video.mp4')}
            poster={tutorial.steps[0]?.image ? tutorialAsset(tutorial.slug, tutorial.steps[0].image) : undefined}
            controls
            playsInline
            preload="metadata"
            className="w-full max-h-[70vh] mx-auto block"
            onError={() => setVideoFailed(true)}
          />
          <p className="type-caption text-[color:var(--text-muted)] px-4 py-2 bg-[color:var(--bg-elevated)]">Vídeo: {tutorial.videoLabel}</p>
        </div>
      )}

      <ol className="space-y-6">
        {tutorial.steps.map((step, i) => (
          <li key={i} className="rounded-3xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] p-4 space-y-3">
            <div className="flex items-start gap-3">
              <span className="shrink-0 w-8 h-8 rounded-full bg-[color:var(--accent-brass)] text-[color:var(--text-on-accent)] flex items-center justify-center font-bold text-sm">
                {i + 1}
              </span>
              <p className="type-body text-[color:var(--text-secondary)] pt-1">
                <Rich text={step.text} />
              </p>
            </div>
            {step.image && (
              <img
                src={tutorialAsset(tutorial.slug, step.image)}
                alt={`Passo ${i + 1}: ${step.text.replace(/\*\*/g, '')}`}
                loading="lazy"
                className="w-full max-w-[320px] mx-auto rounded-2xl border border-[color:var(--border-subtle)]"
              />
            )}
          </li>
        ))}
      </ol>

      {tutorial.tips?.map((tip, i) => (
        <div key={i} className="rounded-3xl border border-[color:var(--accent-brass)]/40 bg-[color:var(--bg-elevated)] p-4 flex gap-3">
          <Lightbulb size={20} className="shrink-0 mt-0.5 text-[color:var(--accent-brass)]" />
          <div>
            <p className="type-label text-[color:var(--text-primary)]">{tip.title}</p>
            <p className="type-body text-[color:var(--text-secondary)] mt-1"><Rich text={tip.text} /></p>
          </div>
        </div>
      ))}
    </div>
  );
};

interface HelpCenterProps {
  /** Abre direto em um tutorial (opcional). */
  initialSlug?: string;
  /** Se informado, mostra o botão de voltar na lista (ex.: voltar ao app). */
  onClose?: () => void;
}

/** Central de ajuda: lista de tutoriais em cards; ao tocar, abre o tutorial (vídeo + passos com print). */
const HelpCenter: React.FC<HelpCenterProps> = ({ initialSlug, onClose }) => {
  const [slug, setSlug] = useState<string | null>(initialSlug && getTutorial(initialSlug) ? initialSlug : null);
  const tutorial = slug ? getTutorial(slug) : undefined;

  useEffect(() => { window.scrollTo?.({ top: 0 }); }, [slug]);

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 space-y-6">
      <div className="flex items-center gap-3">
        {(tutorial || onClose) && (
          <button
            type="button"
            onClick={() => (tutorial ? setSlug(null) : onClose?.())}
            aria-label="Voltar"
            className="p-3 min-h-[44px] min-w-[44px] rounded-2xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] text-[color:var(--text-secondary)] flex items-center justify-center"
          >
            <ArrowLeft size={18} />
          </button>
        )}
        <div>
          <p className="type-label text-[color:var(--text-muted)]">Central de ajuda</p>
          <h1 className="type-heading text-[color:var(--text-primary)]">{tutorial ? 'Passo a passo' : 'Como fazer'}</h1>
        </div>
      </div>

      {tutorial ? (
        <TutorialView tutorial={tutorial} />
      ) : (
        <div className="space-y-3">
          <p className="type-body text-[color:var(--text-secondary)]">Escolha o que você quer fazer. Cada tutorial tem um vídeo curto e o passo a passo com imagens.</p>
          {TUTORIALS.map(t => (
            <button
              key={t.slug}
              type="button"
              onClick={() => setSlug(t.slug)}
              className="w-full text-left rounded-3xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] p-4 min-h-[44px] flex items-center gap-4 transition-all hover:border-[color:var(--accent-brass)]"
            >
              <span className="shrink-0 w-12 h-12 rounded-2xl bg-[color:var(--bg-base)] border border-[color:var(--border-subtle)] text-[color:var(--accent-brass)] flex items-center justify-center">
                {ICONS[t.icon]}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block type-subheading text-[color:var(--text-primary)]">{t.title}</span>
                <span className="block type-caption text-[color:var(--text-muted)] mt-1">{t.summary}</span>
                <span className="block type-caption text-[color:var(--accent-brass)] mt-1">Vídeo de {t.videoLabel} · {t.steps.length} passos</span>
              </span>
              <ChevronRight size={20} className="shrink-0 text-[color:var(--text-muted)]" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * Botão "Como funciona?" para colocar em qualquer tela: abre o tutorial em uma janela por cima da tela atual.
 * Uso: <HelpLink slug="dar-baixa" />
 */
export const HelpLink: React.FC<{ slug: string; label?: string; className?: string }> = ({ slug, label = 'Como funciona?', className }) => {
  const [open, setOpen] = useState(false);
  const tutorial = getTutorial(slug);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!tutorial) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={className || 'inline-flex items-center gap-2 rounded-full border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] px-4 py-2 min-h-[44px] text-sm font-semibold text-[color:var(--accent-brass)]'}
      >
        <CircleHelp size={16} /> {label}
      </button>
      {open && createPortal(
        <div role="dialog" aria-modal="true" aria-label={tutorial.title} className="fixed inset-0 z-[1000] bg-[color:var(--bg-base)] overflow-y-auto">
          <div className="max-w-2xl mx-auto px-4 py-4">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Fechar"
                className="p-3 min-h-[44px] min-w-[44px] rounded-2xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-elevated)] text-[color:var(--text-secondary)] flex items-center justify-center"
              >
                <X size={18} />
              </button>
            </div>
            <div className="pt-2 pb-10">
              <TutorialView tutorial={tutorial} />
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

export default HelpCenter;
