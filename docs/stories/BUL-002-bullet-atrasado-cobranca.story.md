# BUL-002 — Bullet atrasado: caderneta e valor devido na cobrança

**Status:** InReview · **Regras:** BR-CNT-013 (bullet) · **Origem:** relato de cliente que usa só contratos de juros por mês

## Causa raiz
1. `CadernetaBullet` filtrava as parcelas só por `due_date` dentro do mês navegado: juros vencido em novembro e não pago sumia do mês corrente (Devedores, Em atraso e aba Atraso zerados).
2. `calcOutstanding` (InstallmentDetailFlow) soma `amount_total` (principal + juros em bullet); as telas de cobrança (`DailyCollectionView`, `CollectionDashboard`) e as listas de Atrasados/Inadimplentes do `AdminHome` usavam esse valor para exibir e somar. O devido no ciclo é só o juros.
3. O título "Cobrança diária" era fixo mesmo com a aba "Juros por mês" ativa.

## Acceptance Criteria
- [x] AC1 — Caderneta Bullet do mês corrente inclui parcelas de meses anteriores ainda em aberto (em atraso), contando em Devedores, Em atraso e aba Atraso; ao navegar para o mês original aparece só por vencimento (sem duplicar); mês futuro não puxa atrasados; contratos quitados/renovados não entram.
- [x] AC2 — Bullet: valor principal do card, totais de Atrasadas/Hoje/Próximos/Carteira e listas do AdminHome usam juros do ciclo + multa + juros de atraso - pago; saldo devedor como informação secundária ("Saldo"). Parcelado inalterado.
- [x] AC3 — Título da tela de cobrança acompanha a aba ("Cobranças", "Cobrança de juros", "Cobrança diária").
- [x] AC4 — Nada muda no que é gravado nem na baixa (`calcOutstanding` e `pay_bullet_interest_only` intactos).

## File List
- services/bulletDue.ts (novo, funções puras)
- services/collectionType.ts (`collectionPageTitle`)
- components/dashboard/CadernetaBullet.tsx
- components/DailyCollectionView.tsx
- components/dashboard/CollectionDashboard.tsx
- components/AdminHome.tsx
- components/whatsnew/changelog.ts
- tests/unit/bulletDue.test.ts, tests/unit/collectionType.test.ts

## Dev Notes
- Se `amount_interest` vier nulo em bullet, o devido cai no `amount_total` (comportamento anterior); juros 0 explícito vale 0.
- Os filtros de inclusão (parcelas a cobrar) continuam usando `calcOutstanding`; só valores exibidos/somados mudam.
- Os tiles de Atrasados/Inadimplentes do AdminHome são contagens (não mudam); o valor aparece nas listas.
