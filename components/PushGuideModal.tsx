import React from 'react';
import { X } from 'lucide-react';
import { guideVariant, type PushPlatform } from '../services/pushDiagnosis';

export type PushGuideKind = 'permission' | 'install' | 'dnd';

interface Props { kind: PushGuideKind; platform: PushPlatform; onClose: () => void }

const APP = 'Juros Certo';

function steps(kind: PushGuideKind, platform: PushPlatform): { title: string; items: React.ReactNode[]; note?: string } {
  if (kind === 'install') {
    return {
      title: 'Colocar o app na tela de início',
      items: [
        <>Abra este site no <b>Safari</b> (o navegador azul do iPhone).</>,
        <>Toque no botão de <b>compartilhar</b> (o quadrado com uma seta para cima).</>,
        <>Role a lista e toque em <b>"Adicionar à Tela de Início"</b>, depois em <b>Adicionar</b>.</>,
        <>Feche o Safari e abra o app pelo <b>ícone novo</b> na tela do iPhone. Depois volte em Ajustes → Avisos.</>,
      ],
      note: 'Precisa do iPhone com iOS 16.4 ou mais novo.',
    };
  }
  if (kind === 'dnd') {
    const variant = guideVariant(platform);
    if (variant === 'generic') {
      return {
        title: 'O aviso não chegou? Confira estes pontos',
        items: [
          <>Clique no <b>cadeado</b> ao lado do endereço, abra as <b>configurações do site</b> e veja se <b>Notificações</b> está em <b>Permitir</b>.</>,
          <>Veja se o <b>Não perturbar</b> / <b>Foco</b> do computador ou do celular está desligado e se as notificações do sistema estão ligadas para o navegador.</>,
          <>Confira se há internet e volte aqui para testar de novo.</>,
        ],
      };
    }
    if (variant === 'android') {
      return {
        title: 'O aviso não chegou? Confira estes pontos',
        items: [
          <>Puxe a barra de cima da tela e veja se o <b>Não perturbe</b> está ligado. Se estiver, desligue.</>,
          <>Em <b>Configurações → Apps → {APP} → Notificações</b>, deixe tudo ligado.</>,
          <>Em <b>Configurações → Bateria</b>, tire o app da <b>economia de bateria</b> (deixe "Sem restrições").</>,
          <>Confira se o celular está com internet e volte aqui para testar de novo.</>,
        ],
      };
    }
    return {
      title: 'O aviso não chegou? Confira estes pontos',
      items: [
        <>Deslize a tela de cima para baixo (canto direito) e veja se <b>Foco</b> ou <b>Não Perturbe</b> (a lua) está ligado. Se estiver, desligue.</>,
        <>Em <b>Ajustes → Foco</b>, abra o foco que usa e, em <b>Apps</b>, permita o <b>{APP}</b>.</>,
        <>Em <b>Ajustes → Notificações → {APP}</b>, ligue <b>Permitir Notificações</b> e marque Tela Bloqueada, Central e Banners.</>,
        <>Em <b>Ajustes → Notificações → Resumo Programado</b>, se estiver ligado, o aviso pode chegar só na hora do resumo. Desligue ou tire o app de lá.</>,
        <>Se estiver no <b>Modo de Pouca Energia</b>, os avisos podem atrasar.</>,
      ],
    };
  }
  // permission
  if (guideVariant(platform) === 'ios') {
    return {
      title: 'Liberar os avisos no iPhone',
      items: [
        <>Abra o app <b>Ajustes</b> do iPhone (a engrenagem cinza).</>,
        <>Toque em <b>Notificações</b>.</>,
        <>Role a lista até achar <b>{APP}</b> e toque nele.</>,
        <>Ligue <b>Permitir Notificações</b>.</>,
        <>Volte para o app. Este aviso some sozinho quando estiver liberado.</>,
      ],
      note: `Não achou "${APP}" na lista? Apague o ícone da tela de início, coloque de novo (Safari → compartilhar → Adicionar à Tela de Início) e toque em "Ativar avisos".`,
    };
  }
  if (guideVariant(platform) === 'android') {
    return {
      title: 'Liberar os avisos no Android',
      items: [
        <>Se abriu pelo Chrome: toque no <b>cadeado</b> (ou nos três pontinhos → <b>Configurações do site</b>) ao lado do endereço.</>,
        <>Toque em <b>Notificações</b> e escolha <b>Permitir</b>.</>,
        <>Se abriu pelo ícone do app: segure o ícone, toque em <b>Informações do app</b> → <b>Notificações</b> e ligue.</>,
        <>Volte para o app. Este aviso some sozinho quando estiver liberado.</>,
      ],
    };
  }
  return {
    title: 'Liberar os avisos no navegador',
    items: [
      <>Clique no <b>cadeado</b> ao lado do endereço do site.</>,
      <>Em <b>Notificações</b>, escolha <b>Permitir</b>.</>,
      <>Recarregue a página.</>,
    ],
  };
}

const PushGuideModal: React.FC<Props> = ({ kind, platform, onClose }) => {
  const s = steps(kind, platform);
  return (
    <div role="dialog" aria-modal="true" data-testid="push-guide" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl border border-[color:var(--border-subtle)] bg-[color:var(--bg-base)] p-5 space-y-4 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h4 className="text-base font-bold text-[color:var(--text-primary)]">{s.title}</h4>
          <button type="button" aria-label="Fechar" onClick={onClose} className="text-[color:var(--text-muted)]"><X size={18} /></button>
        </div>
        <ol className="space-y-3 text-sm text-[color:var(--text-primary)]">
          {s.items.map((it, i) => (
            <li key={i} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[rgba(202,176,122,0.18)] text-xs font-bold text-[color:var(--accent-brass)]">{i + 1}</span>
              <span>{it}</span>
            </li>
          ))}
        </ol>
        {s.note && <p className="text-xs text-[color:var(--text-muted)]">{s.note}</p>}
        <button type="button" onClick={onClose} className="w-full rounded-xl bg-[color:var(--accent-brass)] px-4 py-3 text-sm font-bold text-[color:var(--text-on-accent)]">Entendi</button>
      </div>
    </div>
  );
};

export default PushGuideModal;
