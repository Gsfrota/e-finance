export interface WhatsNewItem {
  title: string;
  description: string;
  /** Nome do ícone (ver ICONS em WhatsNewModal). */
  icon?: 'history' | 'help' | 'shield' | 'sparkles';
  /** Se informado, mostra o botão "Ver como funciona" abrindo este tutorial da Central de Ajuda. */
  tutorialSlug?: string;
}

export interface WhatsNewRelease {
  /** Data da release no formato AAAA-MM-DD; também serve de ordem (maior = mais nova). */
  id: string;
  date: string;
  title: string;
  items: WhatsNewItem[];
}

/** Mais nova primeiro. Ao publicar novidades, adicione uma release NO TOPO. */
export const CHANGELOG: WhatsNewRelease[] = [
  {
    id: '2026-12-15',
    date: '15/12/2026',
    title: 'Avisos no celular mais fáceis',
    items: [
      {
        title: 'Diagnóstico e aviso de teste',
        description: 'Em Ajustes → Avisos, o app agora confere sozinho se os avisos estão funcionando e explica, em passos simples, o que fazer quando estiverem bloqueados. Há também o botão "Mandar aviso de teste" e uma faixa discreta no topo quando os avisos estão desligados.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-14c',
    date: '14/12/2026',
    title: 'Cobranças sempre começam em "Todos"',
    items: [
      {
        title: 'Abas de Cobranças começam em "Todos"',
        description: 'Ao abrir o app, as abas de Cobranças (Todos · Parceladas · Juros por mês) voltam para "Todos", para você ver todas as cobranças, inclusive as diárias. Dentro da mesma sessão a aba escolhida continua valendo nas telas.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-14b',
    date: '14/12/2026',
    title: 'Aviso de nova versão',
    items: [
      {
        title: 'Aviso quando sai versão nova',
        description: 'Quando houver uma atualização do app, aparece uma faixa "Nova versão disponível" no topo. Toque em "Atualizar" quando puder — o app não recarrega sozinho enquanto você trabalha.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-14',
    date: '14/12/2026',
    title: 'Juros atrasados no lugar certo',
    items: [
      {
        title: 'Juros por mês: o atrasado mostra só o juros',
        description: 'Na cobrança, o contrato de juros por mês atrasado agora mostra o valor do juros do ciclo (mais multa e juros de atraso, se houver). O saldo devedor aparece abaixo, como informação. A Caderneta Bullet do mês atual também lista os juros vencidos em meses anteriores que ainda não foram pagos.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-13',
    date: '13/12/2026',
    title: 'Cobrança separada por tipo',
    items: [
      {
        title: 'Juros por mês separado da diária',
        description: 'Quem tem contratos de diária/semanal e também de juros por mês agora vê abas no topo da cobrança: Todos, Diária e semanal, e Juros por mês. Os totais mudam conforme a aba. O app lembra a sua escolha. Se você só tem um tipo, nada muda.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-10c',
    date: '10/12/2026',
    title: 'Dividir pagamento',
    items: [
      {
        title: 'Dividir pagamento (dinheiro + PIX)',
        description: 'Recebeu parte em dinheiro e parte em PIX? Na baixa, toque em "Dividir pagamento" e informe o valor de cada forma. O Caixa do dia mostra cada parte no lugar certo.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-10b',
    date: '10/12/2026',
    title: 'Caixa do dia',
    items: [
      {
        title: 'Caixa do dia',
        description: 'Na tela inicial, toque em Caixa do dia para ver quanto entrou hoje, ontem ou em outra data, separado em Dinheiro e PIX.',
        icon: 'sparkles',
      },
    ],
  },
  {
    id: '2026-12-10',
    date: '10/12/2026',
    title: 'Feriados',
    items: [
      {
        title: 'Feriados da sua cidade',
        description: 'Em Ajustes → Feriados você vê os próximos feriados e confirma os dias em que não vai cobrar. As parcelas passam para o próximo dia, sem falta. Na véspera, eu te lembro.',
        icon: 'sparkles',
      },
      {
        title: 'Opção "Pular feriado" no contrato',
        description: 'Ao criar um contrato, escolha se ele pula feriados, junto com sábado e domingo.',
        icon: 'shield',
      },
    ],
  },
  {
    id: '2026-12-09b',
    date: '09/12/2026',
    title: 'Avisos no celular',
    items: [
      {
        title: 'Seu cobrador agora avisa no celular',
        description: 'Todo dia às 8h (inclusive sábado e domingo) eu te aviso o que vence e o que está atrasado. Às 18h lembro dos clientes mensais que vencem no dia seguinte. Ative em Ajustes → Avisos no celular.',
        icon: 'sparkles',
      },
      {
        title: 'Feriado de 08/12 ajustado',
        description: 'As parcelas do feriado de Nossa Senhora da Conceição passaram para o próximo dia de cobrança, sem falta e sem multa para ninguém.',
        icon: 'shield',
      },
    ],
  },
  {
    id: '2026-12-09',
    date: '09/12/2026',
    title: 'Novidades de dezembro',
    items: [
      {
        title: 'Lançar empréstimo que já estava em andamento',
        description: 'Agora você lança um empréstimo antigo pelo botão no card do cliente, no perfil dele e logo depois de cadastrar o cliente.',
        icon: 'history',
        tutorialSlug: 'emprestimo-em-andamento',
      },
      {
        title: 'Central de Ajuda com vídeos',
        description: 'Tutoriais curtos, em vídeo e passo a passo. Abra o menu ☰ e toque em Ajuda.',
        icon: 'help',
      },
      {
        title: 'Mais segurança nos lançamentos',
        description: 'O app agora confere valores e datas antes de salvar e marca como quitado quem já pagou tudo.',
        icon: 'shield',
      },
    ],
  },
];
