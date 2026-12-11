# PAG-001 — Dividir pagamento (dinheiro + PIX) na baixa

**Status:** Implementado, aguardando revisão/QA (não verificado em tela) · **Regra:** nova BR "Pagamento dividido por forma" (a registrar em docs/business-rules/e-finance-br.md pelo @po) · **Origem:** pedido de cliente (recebe parte em dinheiro e parte em PIX numa baixa só)

## Decisão
Opção B, sem migration: as mesmas RPCs (`pay_installment`, `apply_remainder_action`, `apply_surplus_action`) com o valor TOTAL; só o ledger (`payment_transactions`) é repartido por forma. Rateio em função pura (`services/paymentSplit.ts`), centavos inteiros. Caixa do dia (`services/cashDay.ts`) não muda.

## Escopo v1
Só `components/InstallmentDetailFlow.tsx` (exato, parcial, excedente next/last/spread/pay_late, falta). Fora: bullet, offline (botão oculto sem conexão; recusa se a rede cair depois de ligar), pagamento avulso, `PaymentModal`, mais de 2 partes.

## Acceptance Criteria
Marcados [x] = implementados e cobertos por teste unitário/tsc/build quando indicado; NENHUM foi exercitado na tela (T7, QA local no preview, pendente). AC7 e AC6 (retentativa) têm cobertura só da camada pura/lote, sem teste de componente.
- [x] AC1 — "Dividir pagamento" na etapa 1 de "Receber": 2 partes (forma + valor), a 2ª é o restante; validação (formas diferentes, cada parte >= R$ 0,01 e < total, soma = total) com mensagem em PT-BR.
- [x] AC2 — Exemplo-alvo: parcela R$ 100, recebido R$ 150 = Dinheiro 75 + PIX 75 → ledger `payment` Dinheiro 75, `payment` PIX 25, `surplus_applied` PIX 50 ("Pago com excedente..."); Caixa do dia: Dinheiro 75, PIX 75, total 150. Dinheiro aplicado às parcelas idêntico a uma baixa única de 150.
- [x] AC3 — Soma por (parcela, tipo) igual à linha única de hoje (preserva `revert_installment_payment`); soma por forma nas linhas contadas = parte digitada; nenhuma linha contada com forma composta; sem `receipt_id`.
- [x] AC4 — Só `loan_installments.payment_method` recebe rótulo composto, em ordem fixa ("Dinheiro + PIX").
- [x] AC5 — Baixa sem dividir segue o caminho antigo, sem alteração de gravação.
- [x] AC6 — Insert em lote único com ids gerados no cliente e `defaultToNull: false`; 1 retentativa; 23505 só da PK conta como já gravado; falha final mostra aviso visível (não silencia).
- [x] AC7 — Falha no meio do pay_late: o ledger registra o que foi de fato aplicado (fila descarregada em `finally`) e a mensagem informa o excedente não aplicado.
- [x] AC8 — Recibo: "Pagamentos realizados" = recebido nesta baixa, "Forma de pagamento" = "Dinheiro R$ 75,00 + PIX R$ 75,00"; recibo sem divisão passa a mostrar a forma real (antes sempre "PIX").
- [x] AC9 — Histórico "Por recebimento": baixa dividida fecha total e partes pela regra do Caixa (`isCashIn`); baixas antigas inalteradas.
- [x] AC10 — Novidade no changelog.

## Casos cobertos em `tests/unit/paymentSplit.test.ts`
Exato 60/40; parcial 30/20 (+ deferred sem forma); excedente 75/75 (exemplo-alvo); sobra atravessando formas (PIX 120 + Dinheiro 30); pay_late sem sobra e com sobra residual; centavos (100,01 = 33,33 + 66,68) e extras; I2 para 5 cenários; regressão forma única; chaves homogêneas no lote; histórico; lote idempotente (mock do Supabase). Cada cenário passa pelo `aggregateCashDay`.

## Fora da v1 (próximos cartões)
Fase 1b `PaymentModal`; fase 2 bullet (RPC nova, migration com aprovação); fase 3 offline (forma/partes na intenção); `SalaryDashboard` agrupa pela string da parcela (rótulo composto vira balde próprio); QA local no preview (T7).

## File List
- services/paymentSplit.ts (novo)
- services/paymentAudit.ts
- components/InstallmentDetailFlow.tsx
- components/ReceiptTemplate.tsx
- components/InstallmentHistory.tsx
- components/whatsnew/changelog.ts
- tests/unit/paymentSplit.test.ts (novo)
- docs/stories/PAG-001-dividir-pagamento.story.md
