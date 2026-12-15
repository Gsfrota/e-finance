import { describe, it, expect } from 'vitest';
import {
  diagnosePush, detectPlatform, guideVariant, friendlyPushError, PushError, shouldShowPushBanner, formatHora, PUSH_BANNER_SNOOZE_MS,
  type PushEnv,
} from '../../services/pushDiagnosis';

const base: PushEnv = {
  platform: 'android', standalone: false, hasServiceWorker: true, hasPushManager: true, hasNotification: true,
  hasKey: true, permission: 'granted', hasBrowserSub: true, hasServerSub: true,
};
const d = (o: Partial<PushEnv>) => diagnosePush({ ...base, ...o });

describe('diagnosePush', () => {
  it('tudo certo', () => {
    const r = d({});
    expect(r.code).toBe('ok');
    expect(r.severity).toBe('ok');
  });
  it('servidor não conferido (sem rede) não reclama', () => {
    expect(d({ hasServerSub: null }).code).toBe('ok');
  });
  it('iPhone no Safari (sem Notification) pede para instalar, antes de "sem suporte"', () => {
    const r = d({ platform: 'ios', standalone: false, hasPushManager: false, hasNotification: false, permission: null });
    expect(r.code).toBe('ios-needs-install');
    expect(r.action).toBe('install-guide');
  });
  it('iPhone pelo ícone, mas iOS antigo (sem PushManager) = sem suporte com dica de atualizar', () => {
    const r = d({ platform: 'ios', standalone: true, hasPushManager: false, hasNotification: false, permission: null });
    expect(r.code).toBe('unsupported');
    expect(r.message).toContain('iOS 16.4');
  });
  it('Android no navegador sem service worker = sem suporte', () => {
    expect(d({ hasServiceWorker: false }).code).toBe('unsupported');
    expect(d({ hasNotification: false, permission: null }).code).toBe('unsupported');
    expect(d({ platform: 'other', hasPushManager: false }).code).toBe('unsupported');
  });
  it('Android/PC fora do ícone instalado funcionam normalmente (standalone só importa no iPhone)', () => {
    expect(d({ platform: 'android', standalone: false }).code).toBe('ok');
    expect(d({ platform: 'other', standalone: false }).code).toBe('ok');
  });
  it('desligado de propósito: não reinscreve sozinho nem enche a faixa', () => {
    const r = d({ userDisabled: true, hasBrowserSub: false, hasServerSub: null });
    expect(r.code).toBe('disabled');
    expect(r.action).toBe('enable');
    expect(shouldShowPushBanner(r.code, null)).toBe(false);
  });
  it('desligado mas o bloqueio do celular vence', () => {
    expect(d({ userDisabled: true, permission: 'denied', hasBrowserSub: false }).code).toBe('denied');
  });
  it('flag de desligado é ignorada se há inscrição ativa', () => {
    expect(d({ userDisabled: true }).code).toBe('ok');
  });
  it('sem chave = no-key', () => {
    expect(d({ hasKey: false }).code).toBe('no-key');
  });
  it('bloqueado', () => {
    const r = d({ permission: 'denied', hasBrowserSub: false, hasServerSub: false });
    expect(r.code).toBe('denied');
    expect(r.title).toBe('Avisos bloqueados no celular');
    expect(r.action).toBe('open-settings');
  });
  it('bloqueado vale também no iPhone instalado', () => {
    expect(d({ platform: 'ios', standalone: true, permission: 'denied' }).code).toBe('denied');
  });
  it('ainda não perguntou = botão Ativar avisos', () => {
    const r = d({ permission: 'default', hasBrowserSub: false, hasServerSub: false });
    expect(r.code).toBe('needs-permission');
    expect(r.actionLabel).toBe('Ativar avisos');
  });
  it('permissão null com API presente é tratada como não decidida', () => {
    expect(d({ permission: null }).code).toBe('needs-permission');
  });
  it('permitido mas sem inscrição no aparelho = reinscrever', () => {
    expect(d({ hasBrowserSub: false, hasServerSub: false }).code).toBe('needs-resubscribe');
    expect(d({ hasBrowserSub: false, hasServerSub: null }).code).toBe('needs-resubscribe');
  });
  it('permitido, inscrito no aparelho mas ausente no banco = reinscrever', () => {
    expect(d({ hasBrowserSub: true, hasServerSub: false }).action).toBe('resubscribe');
  });
  it('nenhum texto usa jargão', () => {
    const cases: Partial<PushEnv>[] = [
      {}, { permission: 'denied' }, { permission: 'default' }, { hasBrowserSub: false },
      { platform: 'ios' }, { hasPushManager: false }, { hasKey: false },
    ];
    for (const c of cases) {
      const r = d(c);
      expect(`${r.title} ${r.message}`).not.toMatch(/endpoint|VAPID|service worker|subscription|push\b|JWT|RPC/i);
    }
  });
});

describe('diagnosePush — todas as combinações', () => {
  it('invariantes valem em todo o produto cartesiano', () => {
    const bool = [true, false];
    let n = 0;
    for (const platform of ['ios', 'android', 'other'] as const)
    for (const standalone of bool)
    for (const hasServiceWorker of bool)
    for (const hasPushManager of bool)
    for (const hasNotification of bool)
    for (const hasKey of bool)
    for (const permission of ['default', 'granted', 'denied', null] as const)
    for (const hasBrowserSub of bool)
    for (const hasServerSub of [true, false, null] as const)
    for (const userDisabled of bool)
    for (const autoEnabled of bool) {
      const env: PushEnv = { platform, standalone, hasServiceWorker, hasPushManager, hasNotification, hasKey, permission, hasBrowserSub, hasServerSub, userDisabled, autoEnabled };
      const r = diagnosePush(env);
      n++;
      const supported = hasServiceWorker && hasPushManager && hasNotification;
      if (platform === 'ios' && !standalone) expect(r.code).toBe('ios-needs-install');
      else if (!supported) expect(r.code).toBe('unsupported');
      else if (!hasKey) expect(r.code).toBe('no-key');
      else if (permission === 'denied') expect(r.code).toBe('denied');
      if (r.code === 'ok' || r.code === 'auto-off') {
        expect(permission).toBe('granted');
        expect(supported && hasKey && hasBrowserSub && hasServerSub !== false).toBe(true);
        expect(r.code === 'auto-off').toBe(!autoEnabled);
      }
      if (r.code === 'needs-resubscribe') expect(permission).toBe('granted');
      if (r.code === 'needs-permission') expect(permission).not.toBe('granted');
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.message.length).toBeGreaterThan(0);
    }
    expect(n).toBe(3 * 4 * 3 * 2 ** 8);
  });
  it('avisos automáticos desligados com tudo ok', () => {
    expect(d({ autoEnabled: false }).code).toBe('auto-off');
    expect(shouldShowPushBanner('auto-off', null)).toBe(false);
  });
});

describe('detectPlatform', () => {
  it('iPhone, iPad moderno, Android, desktop', () => {
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' })).toBe('ios');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe('other');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)' })).toBe('android');
    expect(detectPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)' })).toBe('other');
  });
});

describe('guideVariant', () => {
  it('iOS só iPhone, Android só Android, resto genérico', () => {
    expect(guideVariant('ios')).toBe('ios');
    expect(guideVariant('android')).toBe('android');
    expect(guideVariant('other')).toBe('generic');
  });
});

describe('friendlyPushError', () => {
  it('não vaza mensagem crua em inglês', () => {
    const raw = Object.assign(new Error('Registration failed - permission denied'), { name: 'NotAllowedError' });
    const e = friendlyPushError(raw);
    expect(e.message).not.toMatch(/Registration|permission denied/i);
    expect(e.message).toMatch(/aparelho/);
    expect(e.guide).toBe('permission');
  });
  it('rede/serviço de push e genérico', () => {
    expect(friendlyPushError(Object.assign(new Error('Registration failed - push service error'), { name: 'AbortError' })).guide).toBe('dnd');
    const g = friendlyPushError(new Error('Something weird'));
    expect(g.message).not.toMatch(/weird/);
    expect(g.guide).toBe('permission');
  });
  it('preserva PushError já amigável', () => {
    const p = new PushError('texto', 'dnd');
    expect(friendlyPushError(p)).toBe(p);
  });
});

describe('shouldShowPushBanner', () => {
  const now = 1_800_000_000_000;
  it('só para estados que o usuário pode resolver', () => {
    expect(shouldShowPushBanner('denied', null, now)).toBe(true);
    expect(shouldShowPushBanner('needs-permission', null, now)).toBe(true);
    expect(shouldShowPushBanner('needs-resubscribe', null, now)).toBe(true);
    expect(shouldShowPushBanner('ios-needs-install', null, now)).toBe(true);
    expect(shouldShowPushBanner('ok', null, now)).toBe(false);
    expect(shouldShowPushBanner('unsupported', null, now)).toBe(false);
    expect(shouldShowPushBanner('no-key', null, now)).toBe(false);
  });
  it('depois de fechar, some por 7 dias e volta', () => {
    expect(shouldShowPushBanner('denied', now - 1000, now)).toBe(false);
    expect(shouldShowPushBanner('denied', now - PUSH_BANNER_SNOOZE_MS + 1, now)).toBe(false);
    expect(shouldShowPushBanner('denied', now - PUSH_BANNER_SNOOZE_MS, now)).toBe(true);
  });
});

describe('formatHora', () => {
  it('formata para leigo', () => {
    expect(formatHora('08:00')).toBe('8h');
    expect(formatHora('18:00:00')).toBe('18h');
    expect(formatHora('18:30')).toBe('18h30');
    expect(formatHora('')).toBe('');
  });
});
