# APP-002 — Aviso de nova versão com botão Atualizar

**Status:** InReview

## Problema
PWA aberto o dia todo no celular continua na versão antiga. A auto-atualização existente (`services/autoUpdate.ts`) só recarregava no boot ou ao esconder o app (podendo perder uma baixa em digitação) e não avisava nada.

## Abordagem
Reaproveita `/version.json` (sem cache, emitido no build) vs `__APP_VERSION__`. O service worker já faz skipWaiting/clients.claim e navegação network-first, então um `location.reload()` já cai no bundle novo; não há SW "waiting" a tratar nem hash a comparar.

## Acceptance Criteria
- [x] AC1 — Checa a cada 5 min e ao voltar/focar o app (throttle 30 s).
- [x] AC2 — Versão diferente: faixa "Nova versão disponível" + botão "Atualizar" (`UpdateBanner`, shell do App).
- [x] AC3 — Nunca recarrega sozinho com o app em uso (só no boot, como antes); removido o reload ao esconder o app.
- [x] AC4 — Sem rede ou dev: silêncio. Anti-loop: após Atualizar, mesma versão-alvo não reaparece.
- [x] AC5 — Nada gravado no banco; entrada no changelog "Novidades".

## File List
- services/autoUpdate.ts
- components/UpdateBanner.tsx
- App.tsx
- components/whatsnew/changelog.ts
- tests/unit/autoUpdate.test.ts
