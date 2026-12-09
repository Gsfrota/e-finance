// Conteúdo da Central de Ajuda (tutoriais). Texto em PT-BR, voz "você", frases curtas.
// Prints: /tutorials/<slug>/NN.webp — o número do print é o MESMO número do passo (o círculo vermelho no print).
// Vídeo: /tutorials/<slug>/video.mp4

export interface TutorialStep {
  /** Frase curta. Use **negrito** para o nome do botão. */
  text: string;
  /** Nome do arquivo do print dentro de /tutorials/<slug>/ (ex.: '01.webp'). Opcional. */
  image?: string;
}

export interface TutorialTip {
  title: string;
  text: string;
}

export interface Tutorial {
  slug: string;
  title: string;
  summary: string;
  /** Duração aproximada do vídeo, só para exibir. */
  videoLabel: string;
  icon: 'user-plus' | 'history' | 'file-plus' | 'banknote' | 'alert';
  steps: TutorialStep[];
  tips?: TutorialTip[];
}

const img = (n: number) => `${String(n).padStart(2, '0')}.webp`;
const steps = (texts: string[]): TutorialStep[] => texts.map((text, i) => ({ text, image: img(i + 1) }));

export const TUTORIALS: Tutorial[] = [
  {
    slug: 'cadastrar-cliente',
    title: 'Cadastrar um cliente',
    summary: 'Crie o cadastro de quem vai pegar dinheiro emprestado com você.',
    videoLabel: '20 segundos',
    icon: 'user-plus',
    steps: steps([
      'No menu, abra **Usuários** e toque em **Novo**.',
      'Digite o **nome completo** do cliente.',
      'Se quiser, digite o **telefone**. E-mail e CPF são opcionais.',
      'Toque em **Cadastrar Cliente** para salvar.',
      'Pronto! O cliente foi criado. Se ele já tinha um empréstimo com você, toque em **Já emprestei para ele** para lançar o que ele já pagou.',
    ]),
    tips: [
      { title: 'Tipo do cadastro', text: 'Já vem como **Devedor** (quem paga). Não precisa mexer.' },
    ],
  },
  {
    slug: 'emprestimo-em-andamento',
    title: 'Lançar um empréstimo que já estava em andamento',
    summary: 'O cliente já pagou algumas parcelas? Lance o empréstimo e marque o que já foi recebido.',
    videoLabel: '27 segundos',
    icon: 'history',
    steps: steps([
      'Em **Usuários**, ache o cliente e toque em **Lançar empréstimo em andamento**. (Também dá para fazer pelo perfil do cliente ou pelo botão **Empréstimo em andamento** em Contratos.)',
      'Digite o **valor que você emprestou**.',
      'Digite em **quantas parcelas** foi combinado.',
      'Toque em **Taxa (%)** e digite os juros. Exemplo: 5 em um empréstimo de R$ 1.000 dá R$ 50 de juros no total. Se você já sabe o valor da parcela, use **Fixo (R$)**.',
      'Escolha a **data da 1ª parcela**: a primeira que venceu, mesmo que o cliente já tenha pago.',
      'Arraste a barrinha **Parcelas já recebidas** até quantas parcelas o cliente já pagou. Exemplo: 3 de 12 deixa as parcelas 1 a 3 como pagas e o resto como pendente.',
      'Toque em **Confirmar e Criar Contrato**.',
      'Pronto! As parcelas foram criadas e as que já foram pagas aparecem como pagas.',
      'Se o empréstimo é **Bullet**, toque em **Bullet** em Modo de cálculo e preencha **Ciclos de juros já recebidos**. Esses meses ficam como juros pagos e o próximo fica em aberto.',
    ]),
    tips: [
      {
        title: 'O que é Bullet?',
        text: 'Bullet é quando o cliente paga só os juros todo mês e devolve o valor emprestado no final.',
      },
      {
        title: 'Só parcelas inteiras',
        text: 'A barrinha só marca parcelas **inteiras** como pagas. Se o cliente pagou só uma parte de uma parcela, lance o empréstimo normalmente e depois registre esse pagamento parcial na própria parcela (veja o tutorial **Dar baixa em uma parcela**).',
      },
    ],
  },
  {
    slug: 'novo-contrato',
    title: 'Criar um empréstimo novo',
    summary: 'Você vai emprestar dinheiro agora. Crie o contrato e as parcelas saem prontas.',
    videoLabel: '32 segundos',
    icon: 'file-plus',
    steps: steps([
      'No menu, abra **Contratos** e toque em **Novo Contrato**.',
      'Escolha o **cliente**: digite o nome e toque nele. Se ele ainda não tem cadastro, use **Novo Cadastro**.',
      'Toque em **Próximo**.',
      'Digite o **valor que você vai emprestar**. Se quiser, dê um nome ao contrato.',
      'Digite o **número de parcelas**. Ajuste a frequência (mensal, semanal...) e o dia de vencimento se precisar.',
      'Toque em **Definir taxa %** e digite os juros. Exemplo: 5 em R$ 2.000 dá R$ 100 de juros no total. Se já sabe o valor da parcela, use **Definir parcela**.',
      'Toque em **Próximo** e confira o resumo: total a receber, número e valor das parcelas.',
      'Estando tudo certo, toque em **Criar Contrato**.',
      'Pronto! O contrato aparece no topo da lista em **Contratos**.',
    ]),
    tips: [
      {
        title: 'Só juros (Bullet)',
        text: 'Em **Tipo de contrato**, escolha **Juros simples** se o cliente vai pagar só os juros todo mês e devolver o valor no final (isso se chama Bullet).',
      },
    ],
  },
  {
    slug: 'dar-baixa',
    title: 'Dar baixa em uma parcela',
    summary: 'O cliente pagou? Registre o recebimento, inclusive quando ele paga só uma parte.',
    videoLabel: '37 segundos',
    icon: 'banknote',
    steps: steps([
      'Em **Cobranças**, digite o nome do cliente na busca.',
      'Toque na **parcela** que ele pagou.',
      'Toque em **Receber**.',
      'Confira o **valor recebido**. Já vem o valor total da parcela.',
      'Escolha **como o cliente pagou** (PIX, dinheiro, cartão...).',
      'Toque em **Confirmar Recebimento**. A parcela passa para Recebida.',
      'Se o cliente pagou **menos** que a parcela, digite o valor que ele pagou. O app mostra quanto falta. Isso é um pagamento parcial.',
      'Toque em **Próximo**.',
      'Escolha **onde somar o que faltou**: na última parcela, na próxima parcela ou em uma nova parcela extra.',
      'Toque em **Confirmar tudo**.',
    ]),
    tips: [
      {
        title: 'Dica',
        text: 'No passo 9 você também escolhe se vai cobrar **juros sobre o restante** ou não.',
      },
    ],
  },
  {
    slug: 'quem-esta-atrasado',
    title: 'Ver quem está atrasado e cobrar',
    summary: 'Veja as parcelas vencidas e decida o que fazer com cada uma.',
    videoLabel: '20 segundos',
    icon: 'alert',
    steps: steps([
      'Em **Cobranças**, olhe o quadro **Atrasadas**: ele mostra quantas parcelas venceram e quanto você tem a receber.',
      'Toque na aba **Atrasadas** para ver só elas.',
      'Para achar um cliente, digite o **nome** na busca.',
      'Toque na **parcela** para abrir os detalhes.',
      'O cliente pagou? Toque em **Receber**.',
      'O cliente não pagou? Toque em **Não Recebido** para registrar isso.',
      'O cliente pediu mais prazo? Toque em **Agendar**.',
    ]),
    tips: [
      {
        title: 'Cobrar o cliente',
        text: 'O app mostra quem está atrasado e quanto. A mensagem de cobrança (por exemplo, no WhatsApp) você envia por fora.',
      },
    ],
  },
];

export const getTutorial = (slug: string): Tutorial | undefined => TUTORIALS.find(t => t.slug === slug);
export const tutorialAsset = (slug: string, file: string) => `/tutorials/${slug}/${file}`;
