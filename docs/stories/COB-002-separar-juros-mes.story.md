# COB-002 — Separar "juros por mês" da diária/semanal nas telas de cobrança

Status: InReview

## Problema
Quem trabalha com contratos parcelados (diária/semanal) e também com "juros por mês"
(`calculation_mode='interest_only'`) via tudo misturado em Cobranças e na Central de cobrança.
O sistema deve se adaptar sozinho, sem configuração nem troca de empresa.

## Critérios de aceite
- [x] Abas "Todos · Diária e semanal (ou Parceladas) · Juros por mês" no topo das listas, só quando existem os dois tipos (contratos ativos).
- [x] Com um só tipo, a tela não muda.
- [x] Contadores e totais (atrasadas, hoje, recebidas, carteira, buckets) refletem a aba.
- [x] Escolha lembrada em localStorage por tenant; padrão "Todos".
- [x] Selo "Juros por mês" nos cards quando a aba é "Todos".
- [x] Sem alteração de fórmulas de dinheiro, gravações ou banco.

## Fora de escopo (decisão)
- Dashboard Visão geral (KPICards/OverviewCharts) e Assistente: continuam com totais gerais, sem filtro de tipo.
- As abas só consideram parcelas em aberto de contratos ativos.

## Telas
- `components/AdminHome.tsx` (Início: tiles Vencendo/Atrasados/Inadimplentes e subtelas, com as mesmas abas)
- `components/DailyCollectionView.tsx` (Cobranças)
- `components/dashboard/CollectionDashboard.tsx` (Central de cobrança: Dashboard, AdminHome e lista de inadimplentes)

## Arquivos
- `services/collectionType.ts` (puro) + `tests/unit/collectionType.test.ts`
- `hooks/useCollectionTypeFilter.ts`, `components/dashboard/CollectionTypeTabs.tsx`
- `components/whatsnew/changelog.ts`

## File List
Ver acima.
