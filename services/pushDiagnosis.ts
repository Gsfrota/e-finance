// Diagnóstico dos avisos no celular — função pura (sem acesso a navegador/banco),
// para poder testar todas as combinações. Os textos são para leigos (PT-BR simples).

export type PushPlatform = 'ios' | 'android' | 'other';

export type PushDiagnosisCode =
  | 'unsupported'        // navegador não sabe fazer avisos
  | 'no-key'             // app sem chave de avisos (config do servidor)
  | 'ios-needs-install'  // iPhone aberto pelo Safari, não pelo ícone
  | 'denied'             // usuário bloqueou
  | 'disabled'           // permitido, mas o próprio usuário desligou neste aparelho
  | 'needs-permission'   // ainda não pediu / não decidiu
  | 'needs-resubscribe'  // permitido, mas sem inscrição (aparelho ou servidor)
  | 'auto-off'           // tudo ligado no aparelho, mas os avisos automáticos estão desligados
  | 'ok';

export interface PushEnv {
  platform: PushPlatform;
  /** Aberto pelo ícone da tela de início (display-mode standalone / navigator.standalone). */
  standalone: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  hasKey: boolean;
  /** Notification.permission; null quando a API não existe. */
  permission: 'default' | 'granted' | 'denied' | null;
  /** O navegador tem uma inscrição ativa (pushManager.getSubscription). */
  hasBrowserSub: boolean;
  /** A inscrição está salva no banco. null = não deu para conferir (sem rede). */
  hasServerSub: boolean | null;
  /** O usuário tocou em "Desativar" neste aparelho (não reinscrever sozinho). */
  userDisabled?: boolean;
  /** Preferência "Receber os avisos automáticos" (push_preferences.enabled). Omitido = ligado. */
  autoEnabled?: boolean;
}

export type PushSeverity = 'ok' | 'warn' | 'error' | 'info';
export type PushAction = 'enable' | 'resubscribe' | 'open-settings' | 'install-guide' | 'none';

export interface PushDiagnosis {
  code: PushDiagnosisCode;
  severity: PushSeverity;
  title: string;
  message: string;
  action: PushAction;
  actionLabel?: string;
}

export function detectPlatform(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number }): PushPlatform {
  const ua = nav.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

/** Qual roteiro do guia "Não chegou?" usar: iPhone só no iOS, Android só no Android, o resto genérico. */
export type PushGuideVariant = 'ios' | 'android' | 'generic';
export function guideVariant(platform: PushPlatform): PushGuideVariant {
  return platform === 'ios' ? 'ios' : platform === 'android' ? 'android' : 'generic';
}

/** Erro já em PT-BR para mostrar ao usuário; `guide` indica qual passo a passo oferecer. */
export class PushError extends Error {
  guide?: 'permission' | 'dnd';
  constructor(message: string, guide?: 'permission' | 'dnd') {
    super(message);
    this.name = 'PushError';
    this.guide = guide;
  }
}

/** Traduz falhas cruas do navegador (inglês) em texto amigável. Nunca devolve a mensagem original. */
export function friendlyPushError(err: unknown): PushError {
  if (err instanceof PushError) return err;
  const name = (err && typeof err === 'object' && 'name' in err) ? String((err as { name: unknown }).name) : '';
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (name === 'NotAllowedError' || /permission|denied|not allowed/i.test(raw)) {
    return new PushError('Este aparelho não deixou ativar os avisos. Libere as notificações deste app nas configurações e tente de novo.', 'permission');
  }
  if (name === 'AbortError' || name === 'NetworkError' || /push service|network|offline|failed to fetch/i.test(raw)) {
    return new PushError('Não consegui falar com o serviço de avisos do celular. Confira a internet e tente de novo em instantes.', 'dnd');
  }
  if (name === 'InvalidStateError' || name === 'NotSupportedError' || /not supported|invalid state/i.test(raw)) {
    return new PushError('Este navegador não conseguiu ativar os avisos. Feche e abra o app de novo e tente outra vez.');
  }
  return new PushError('Não consegui ativar os avisos agora. Tente de novo; se continuar, veja o passo a passo.', 'permission');
}

export function diagnosePush(env: PushEnv): PushDiagnosis {
  // 1) iPhone só aceita avisos pelo ícone da tela de início. No Safari comum a própria
  //    API de notificação nem existe, então isso vem antes de "sem suporte".
  if (env.platform === 'ios' && !env.standalone) {
    return {
      code: 'ios-needs-install', severity: 'warn',
      title: 'Abra o app pelo ícone da tela de início',
      message: 'No iPhone, os avisos só funcionam quando o app é aberto pelo ícone que fica na tela inicial, e não pelo Safari. Veja como colocar o ícone.',
      action: 'install-guide', actionLabel: 'Ver como fazer',
    };
  }
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) {
    return {
      code: 'unsupported', severity: 'error',
      title: 'Este navegador não faz avisos',
      message: env.platform === 'ios'
        ? 'Seu iPhone precisa estar com o iOS 16.4 ou mais novo. Atualize o iPhone em Ajustes → Geral → Atualização de Software.'
        : 'Abra o app pelo Chrome (no Android) ou pelo ícone instalado no iPhone.',
      action: 'none',
    };
  }
  if (!env.hasKey) {
    return {
      code: 'no-key', severity: 'error',
      title: 'Avisos ainda não liberados',
      message: 'Os avisos ainda não foram liberados para a sua conta. Fale com o suporte.',
      action: 'none',
    };
  }
  if (env.permission === 'denied') {
    return {
      code: 'denied', severity: 'error',
      title: 'Avisos bloqueados no celular',
      message: 'O celular está impedindo o app de avisar você. É preciso liberar nas configurações do aparelho — eu mostro o passo a passo.',
      action: 'open-settings', actionLabel: 'Abrir configurações',
    };
  }
  if (env.permission === 'granted' && env.userDisabled && !env.hasBrowserSub) {
    return {
      code: 'disabled', severity: 'info',
      title: 'Avisos desligados neste aparelho',
      message: 'Você desligou os avisos neste celular. Quando quiser, é só ligar de novo.',
      action: 'enable', actionLabel: 'Ligar avisos',
    };
  }
  if (env.permission !== 'granted') {
    return {
      code: 'needs-permission', severity: 'info',
      title: 'Os avisos estão desligados',
      message: 'Ligue os avisos para o celular lembrar você de cobrar, mesmo com o app fechado. Vai aparecer uma pergunta: escolha "Permitir".',
      action: 'enable', actionLabel: 'Ativar avisos',
    };
  }
  if (!env.hasBrowserSub || env.hasServerSub === false) {
    return {
      code: 'needs-resubscribe', severity: 'warn',
      title: 'Preciso reativar os avisos',
      message: 'Os avisos estão permitidos, mas a ligação com este aparelho se perdeu. Vou refazer sozinho.',
      action: 'resubscribe', actionLabel: 'Reativar agora',
    };
  }
  if (env.autoEnabled === false) {
    return {
      code: 'auto-off', severity: 'warn',
      title: 'Avisos automáticos desligados',
      message: 'O celular está pronto, mas você desligou os avisos automáticos mais abaixo. Ligue "Receber os avisos automáticos" e salve para receber o resumo do dia.',
      action: 'none',
    };
  }
  return {
    code: 'ok', severity: 'ok',
    title: 'Avisos ligados',
    message: 'Tudo certo neste aparelho.',
    action: 'none',
  };
}

/** Mostra a faixa no app só quando há algo que o usuário pode resolver. */
export function bannerCodeNeedsAttention(code: PushDiagnosisCode): boolean {
  return code === 'denied' || code === 'needs-permission' || code === 'needs-resubscribe' || code === 'ios-needs-install';
}

export const PUSH_BANNER_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

/** Faixa dispensável: depois de fechada, some por 7 dias. */
export function shouldShowPushBanner(
  code: PushDiagnosisCode, dismissedAt: number | null, now: number = Date.now(),
): boolean {
  if (!bannerCodeNeedsAttention(code)) return false;
  if (dismissedAt != null && now - dismissedAt < PUSH_BANNER_SNOOZE_MS) return false;
  return true;
}

/** "08:00" -> "8h", "18:30" -> "18h30" (texto para leigo). */
export function formatHora(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  if (!m) return hhmm;
  const h = String(parseInt(m[1], 10));
  return m[2] === '00' ? `${h}h` : `${h}h${m[2]}`;
}
