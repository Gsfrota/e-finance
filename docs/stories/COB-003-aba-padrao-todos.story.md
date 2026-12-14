# COB-003 — Abas de Cobranças começam sempre em "Todos"

Status: InReview

## Problema
A aba escolhida (Todos / Parceladas / Juros por mês) era salva em localStorage e restaurada ao abrir o app.
Um usuário que tinha deixado "Juros por mês" selecionado achou que as cobranças diárias tinham sumido.

## Critérios de aceite
- [x] Ao abrir o app (nova sessão/carregamento) as abas começam em "Todos".
- [x] Dentro da mesma sessão a escolha segue sincronizada entre telas (evento `ef:collection-tab-changed`).
- [x] Valor antigo em localStorage (`ef:collection-type-tab:<tenantId>`) é ignorado e removido.
- [x] Sem alteração de fórmulas de dinheiro, gravações ou banco.

## Implementação
Persistência trocada de localStorage para sessionStorage em `readCollectionTab`/`writeCollectionTab`.

## Arquivos
- `services/collectionType.ts`, `hooks/useCollectionTypeFilter.ts`
- `tests/unit/collectionType.test.ts` (sem valor → Todos; localStorage antigo → Todos; sessão respeitada)
- `components/whatsnew/changelog.ts`
