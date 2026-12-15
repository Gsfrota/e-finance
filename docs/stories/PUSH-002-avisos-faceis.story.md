# PUSH-002 — Avisos no celular fáceis de ligar e testar

**Status:** InReview · **Origem:** usuário leigo de iPhone (app na tela de início) não sabia se os avisos funcionavam nem como configurar · **Depende de:** PUSH-001 (avisos do cobrador)

## Acceptance Criteria
- [x] AC1 — Ajustes → Avisos mostra diagnóstico automático em PT-BR simples: sem suporte; iPhone fora do ícone da tela de início (instruções de instalação); permissão bloqueada (passo a passo por plataforma); permissão não decidida (botão grande "Ativar avisos"); permitido sem inscrição no aparelho/banco (reinscrição automática); tudo certo ("Avisos ligados" + horário do resumo diário).
- [x] AC2 — O diagnóstico é reavaliado ao voltar ao app (visibilitychange/focus).
- [x] AC3 — "Abrir configurações" abre um passo a passo visual (modal) por plataforma. Não há link confiável para os Ajustes do iPhone nem para as configurações de notificação do Chrome no Android, então nada é prometido além do passo a passo.
- [x] AC4 — "Mandar aviso de teste" envia push real só às inscrições do próprio usuário (identidade pelo JWT na Edge Function, sem aceitar id do cliente). Depois pergunta "Chegou? Sim / Não"; "Não" mostra o passo a passo de Foco/Não perturbe e notificações. Inscrição expirada (404/410) ou ausente: reinscreve e tenta de novo, avisando o usuário.
- [x] AC5 — Faixa discreta no app (administradores) quando os avisos estão bloqueados/desligados/sem inscrição ou o iPhone está fora do ícone; fecha e some por 7 dias; não aparece em Ajustes; não aparece se o usuário desligou de propósito.
- [x] AC6 — Testes unitários da função pura de diagnóstico, cobrindo as combinações.

## Notas técnicas
- Função pura: `services/pushDiagnosis.ts` (testes em `tests/unit/pushDiagnosis.test.ts`).
- A Edge Function `push-cobrador` (modo `test`) passou a responder `{sent,total,expired,failed}`. Também passou a tratar CORS/OPTIONS (o botão chama a função direto do navegador) e aceita `endpoint` opcional só para reportar o resultado do aparelho que pediu (`device`). O destinatário continua sendo só o dono do JWT. **Exige redeploy da função** (`supabase functions deploy push-cobrador --no-verify-jwt`); o front tolera a função antiga, mas sem CORS o teste pode falhar no navegador. Sem migration e sem mudança de banco.
- Deep-link para Ajustes: pesquisa em fontes públicas (fóruns Apple Developer sobre `App-Prefs:`, issue Chromium 40258440 sobre `intent://` em TWA) indica que não há link documentado/confiável para páginas web; por isso só há passo a passo. Não validado em aparelho real.
- O botão "Desligar" grava um sinal local (`ef-push-disabled`) para o app não religar sozinho.

## File List
- services/pushDiagnosis.ts
- services/pushNotifications.ts
- components/PushSettings.tsx
- components/PushGuideModal.tsx
- components/PushBanner.tsx
- App.tsx
- supabase/functions/push-cobrador/index.ts
- components/whatsnew/changelog.ts
- tests/unit/pushDiagnosis.test.ts

## Verificação
Ver resultado dos gates no commit (tsc, test:unit, build). Teste em aparelho real (iPhone na tela de início e Android) ainda é necessário após o deploy da função.
