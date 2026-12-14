import React from 'react';
import { CollectionTypeInfo, CollectionTypeTab } from '../../services/collectionType';

/** Abas "Todos · Parcelado · Juros por mês". Só renderiza quando existem os dois tipos. */
export const CollectionTypeTabs: React.FC<{
  info: CollectionTypeInfo;
  tab: CollectionTypeTab;
  onChange: (t: CollectionTypeTab) => void;
  /** 'light' = tela de Cobranças (fundo claro); 'dark' = Central de cobrança. */
  variant?: 'light' | 'dark';
}> = ({ info, tab, onChange, variant = 'dark' }) => {
  if (!info.showTabs) return null;
  const light = variant === 'light';
  const opts: { v: CollectionTypeTab; label: string }[] = [
    { v: 'all', label: 'Todos' },
    { v: 'installment', label: info.installmentLabel },
    { v: 'interest', label: 'Juros por mês' },
  ];
  return (
    <div
      data-testid="collection-type-tabs"
      role="tablist"
      className="-mx-5 px-5 overflow-x-auto"
      style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' as any }}
    >
      <div className="flex items-center gap-1.5" style={{ minWidth: 'max-content' }}>
        {opts.map(o => {
          const active = tab === o.v;
          return (
            <button
              key={o.v}
              role="tab"
              aria-selected={active}
              data-testid={`collection-type-tab-${o.v}`}
              onClick={() => onChange(o.v)}
              className="type-caption shrink-0 transition-all active:scale-95"
              style={{
                background: active ? (light ? '#0E1F35' : 'var(--accent-brass)') : (light ? '#FFFFFF' : 'transparent'),
                color: active ? (light ? '#FFFFFF' : '#1a1a1a') : (light ? '#5D6B82' : 'var(--text-secondary)'),
                border: `1px solid ${active ? (light ? '#0E1F35' : 'var(--accent-brass)') : (light ? '#D7E0EC' : 'rgba(255,255,255,0.12)')}`,
                borderRadius: 999,
                padding: '6px 14px',
                fontWeight: 700,
                whiteSpace: 'nowrap',
              }}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
