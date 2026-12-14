/**
 * services/collectionType.ts — separa, nas telas de cobrança, o que é parcelado
 * (diária/semanal/etc.) do que é "juros por mês" (calculation_mode='interest_only').
 *
 * Funções PURAS (sem React, sem banco, sem fórmula de dinheiro): só classificam e filtram.
 */
import { isInactiveContract } from '../types';

export type CollectionTypeTab = 'all' | 'installment' | 'interest';

type InstLike = {
  status?: string | null;
  investment?: { calculation_mode?: string | null; frequency?: string | null; status?: string | null } | null;
};

export const isInterestOnlyInstallment = (i: InstLike): boolean =>
  i?.investment?.calculation_mode === 'interest_only';

export interface CollectionTypeInfo {
  hasInstallment: boolean;
  hasInterest: boolean;
  /** As abas só aparecem quando existem os dois tipos. */
  showTabs: boolean;
  /** Rótulo da aba de parcelados. */
  installmentLabel: string;
}

/** Olha as parcelas EM ABERTO (não pagas) de contratos ativos e diz quais tipos existem. */
export function classifyCollectionTypes(installments: InstLike[]): CollectionTypeInfo {
  let hasInterest = false;
  let hasInstallment = false;
  let allDailyWeekly = true;
  for (const i of installments) {
    if ((i as any)?.status === 'paid') continue;
    if (isInactiveContract(i?.investment?.status)) continue;
    if (isInterestOnlyInstallment(i)) {
      hasInterest = true;
    } else {
      hasInstallment = true;
      const f = i?.investment?.frequency;
      if (f !== 'daily' && f !== 'weekly') allDailyWeekly = false;
    }
  }
  return {
    hasInstallment,
    hasInterest,
    showTabs: hasInstallment && hasInterest,
    installmentLabel: hasInstallment && allDailyWeekly ? 'Diária e semanal' : 'Parceladas',
  };
}

/** Filtra pela aba. Sem as duas categorias presentes, devolve tudo (nada muda na tela). */
export function filterByCollectionType<T extends InstLike>(
  installments: T[],
  tab: CollectionTypeTab,
  info: CollectionTypeInfo,
): T[] {
  if (!info.showTabs || tab === 'all') return installments;
  return installments.filter(i => (tab === 'interest') === isInterestOnlyInstallment(i));
}

/** Título da tela de cobrança conforme a aba ativa (BUL-002). Sem mudança quando só há parcelado. */
export function collectionPageTitle(info: CollectionTypeInfo, tab: CollectionTypeTab): string {
  if (info.showTabs) {
    if (tab === 'interest') return 'Cobrança de juros';
    if (tab === 'installment') return info.installmentLabel === 'Diária e semanal' ? 'Cobrança diária' : 'Cobrança parcelada';
    return 'Cobranças';
  }
  return info.hasInterest && !info.hasInstallment ? 'Cobrança de juros' : 'Cobrança diária';
}

export const COLLECTION_TAB_EVENT = 'ef:collection-tab-changed';

export const collectionTabStorageKey = (tenantId?: string | null): string =>
  `ef:collection-type-tab:${tenantId || 'default'}`;

export function parseCollectionTab(raw: unknown): CollectionTypeTab {
  return raw === 'installment' || raw === 'interest' ? raw : 'all';
}

/**
 * COB-003: a aba vale só na sessão (sessionStorage) — ao abrir o app começa sempre em "Todos".
 * O valor antigo em localStorage (versões anteriores) é ignorado e removido.
 */
export function readCollectionTab(tenantId?: string | null): CollectionTypeTab {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(collectionTabStorageKey(tenantId));
  } catch { /* ignora */ }
  try {
    if (typeof sessionStorage === 'undefined') return 'all';
    return parseCollectionTab(sessionStorage.getItem(collectionTabStorageKey(tenantId)));
  } catch { return 'all'; }
}

export function writeCollectionTab(tenantId: string | null | undefined, tab: CollectionTypeTab): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(collectionTabStorageKey(tenantId), tab);
    // Avisa outras telas montadas (ex.: Início e Central de cobrança) para ficarem na mesma aba.
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(COLLECTION_TAB_EVENT));
  } catch { /* storage indisponível: só não lembra */ }
}
