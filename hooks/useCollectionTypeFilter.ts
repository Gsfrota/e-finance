import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  COLLECTION_TAB_EVENT, classifyCollectionTypes, filterByCollectionType, readCollectionTab, writeCollectionTab,
  CollectionTypeTab,
} from '../services/collectionType';

/** Aba "Todos / Parcelado / Juros por mês" das telas de cobrança, lembrada por tenant só durante a sessão (COB-003). */
export function useCollectionTypeFilter<T extends { investment?: any }>(
  installments: T[],
  tenantId?: string | null,
) {
  const [stored, setStored] = useState<CollectionTypeTab>(() => readCollectionTab(tenantId));
  const [forTenant, setForTenant] = useState(tenantId);
  if (forTenant !== tenantId) { // tenant mudou: relê a escolha daquele tenant
    setForTenant(tenantId);
    setStored(readCollectionTab(tenantId));
  }
  useEffect(() => {
    const sync = () => setStored(readCollectionTab(tenantId));
    window.addEventListener(COLLECTION_TAB_EVENT, sync);
    return () => window.removeEventListener(COLLECTION_TAB_EVENT, sync);
  }, [tenantId]);
  const info = useMemo(() => classifyCollectionTypes(installments), [installments]);
  const tab: CollectionTypeTab = info.showTabs ? stored : 'all';
  const setTab = useCallback((t: CollectionTypeTab) => {
    setStored(t);
    writeCollectionTab(tenantId, t);
  }, [tenantId]);
  const scoped = useMemo(() => filterByCollectionType(installments, tab, info), [installments, tab, info]);
  return { tab, setTab, info, scoped, showTypeBadge: info.showTabs && tab === 'all' };
}
