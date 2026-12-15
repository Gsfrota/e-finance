// Avisos no celular (Web Push). O envio é feito pela Edge Function push-cobrador;
// aqui só: detectar suporte, pedir permissão, criar a assinatura e guardá-la.
import { getSupabase } from './supabase';
import { detectPlatform, friendlyPushError, PushError, type PushEnv } from './pushDiagnosis';

export type PushSupport = 'ok' | 'ios-needs-install' | 'unsupported' | 'no-key';

export const VAPID_PUBLIC_KEY: string = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined) || 'BKs2AG3kTpGn3NQBRh3J9JlmBFoRyKOAQakwGcGnCPY36_8qRqM4aX8FlPpLmk6pFw-ld3JPUa9ITvuNKdDmfnQ';

export function isIos(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } = navigator): boolean {
  const ua = nav.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1);
}

export function isStandalone(): boolean {
  return (navigator as unknown as { standalone?: boolean }).standalone === true
    || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
}

/** iPhone só aceita push com o app instalado na Tela de Início (iOS 16.4+). */
export function getPushSupport(): PushSupport {
  if (isIos() && !isStandalone()) return 'ios-needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (!VAPID_PUBLIC_KEY) return 'no-key';
  return 'ok';
}

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const b64url = (buf: ArrayBuffer | null): string => {
  if (!buf) return '';
  let s = '';
  new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export async function getCurrentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

const DISABLED_KEY = 'ef-push-disabled';
function readDisabledFlag(): boolean {
  try { return localStorage.getItem(DISABLED_KEY) === '1'; } catch { return false; }
}
function writeDisabledFlag(on: boolean): void {
  try { if (on) localStorage.setItem(DISABLED_KEY, '1'); else localStorage.removeItem(DISABLED_KEY); } catch { /* storage indisponível */ }
}

/** Foto do ambiente para o diagnóstico (função pura em pushDiagnosis.ts). */
export async function collectPushEnv(): Promise<PushEnv> {
  const hasServiceWorker = 'serviceWorker' in navigator;
  const hasPushManager = typeof window !== 'undefined' && 'PushManager' in window;
  const hasNotification = typeof window !== 'undefined' && 'Notification' in window;
  const permission = hasNotification ? Notification.permission : null;
  let hasBrowserSub = false;
  let hasServerSub: boolean | null = null;
  if (hasServiceWorker && hasPushManager && permission === 'granted') {
    const sub = await getCurrentSubscription().catch(() => null);
    hasBrowserSub = !!sub;
    if (sub) hasServerSub = await isSubscriptionSaved(sub.endpoint);
  }
  return {
    platform: detectPlatform(navigator),
    standalone: isStandalone(),
    hasServiceWorker, hasPushManager, hasNotification,
    hasKey: !!VAPID_PUBLIC_KEY,
    permission,
    hasBrowserSub, hasServerSub,
    userDisabled: readDisabledFlag(),
  };
}

/** A inscrição deste aparelho está salva no banco? null = não deu para conferir. */
export async function isSubscriptionSaved(endpoint: string): Promise<boolean | null> {
  try {
    const { data, error } = await getSupabase().from('push_subscriptions')
      .select('id').eq('endpoint', endpoint).eq('enabled', true).limit(1);
    if (error) return null;
    return (data?.length ?? 0) > 0;
  } catch { return null; }
}

async function saveSubscription(sub: PushSubscription): Promise<void> {
  const { error } = await getSupabase().rpc('upsert_push_subscription', {
    p_endpoint: sub.endpoint,
    p_p256dh: b64url(sub.getKey('p256dh')),
    p_auth: b64url(sub.getKey('auth')),
    p_user_agent: navigator.userAgent,
  });
  if (error) {
    await sub.unsubscribe().catch(() => undefined);
    throw new Error('Não consegui salvar a ativação agora. Tente de novo em instantes.');
  }
}

/** Refaz a inscrição do zero (descarta a antiga, cria nova e salva). Exige permissão já concedida. */
export async function resubscribePush(): Promise<void> {
  if (!('Notification' in window) || Notification.permission !== 'granted') {
    throw new Error('Os avisos precisam estar permitidos no celular antes de reativar.');
  }
  let sub: PushSubscription;
  try {
    const reg = await navigator.serviceWorker.ready;
    const old = await reg.pushManager.getSubscription();
    if (old) {
      await getSupabase().rpc('delete_push_subscription', { p_endpoint: old.endpoint });
      await old.unsubscribe().catch(() => undefined);
    }
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
    });
  } catch (e) {
    throw friendlyPushError(e);
  }
  await saveSubscription(sub);
  writeDisabledFlag(false);
}

export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new PushError(permission === 'denied'
      ? 'As notificações estão bloqueadas neste aparelho. Libere nas configurações do navegador e tente de novo.'
      : 'Sem a sua permissão não consigo avisar. Toque em "Ativar avisos" e escolha "Permitir".', 'permission');
  }
  let sub: PushSubscription | null;
  try {
    const reg = await navigator.serviceWorker.ready;
    sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
      });
    }
  } catch (e) {
    throw friendlyPushError(e);
  }
  await saveSubscription(sub);
  writeDisabledFlag(false);
}

export async function disablePush(): Promise<void> {
  writeDisabledFlag(true);
  const sub = await getCurrentSubscription();
  if (!sub) return;
  await getSupabase().rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => undefined);
}

/** Pede ao servidor um aviso de teste. O servidor identifica o usuário pelo JWT da sessão — não enviamos id nenhum. */
/** true = este aparelho recebeu. Com a função antiga (sem "device") cai para "alguém recebeu". */
async function invokeTest(endpoint: string | null): Promise<boolean> {
  const { data, error } = await getSupabase().functions.invoke('push-cobrador', { body: { mode: 'test', endpoint } });
  if (error) throw new Error('Não consegui enviar o aviso de teste agora. Confira a internet e tente de novo.');
  const r = (data ?? {}) as { sent?: number; device?: string };
  if (endpoint && r.device) return r.device === 'sent';
  return (Number(r.sent) || 0) > 0;
}

export interface TestPushResult {
  /** O aviso foi enviado depois de refazer a ativação (a anterior tinha expirado). */
  resubscribed: boolean;
}

/**
 * Envia o aviso de teste só para os aparelhos do próprio usuário. Se nenhum aparelho
 * recebeu (inscrição expirada/ausente), refaz a ativação deste aparelho e tenta mais uma vez.
 */
export async function sendTestPush(): Promise<TestPushResult> {
  // Garante que o aparelho atual está salvo no banco antes de testar.
  const current = await getCurrentSubscription().catch(() => null);
  if (current && Notification.permission === 'granted') {
    const saved = await isSubscriptionSaved(current.endpoint);
    if (saved === false) await saveSubscription(current);
  }
  if (await invokeTest(current?.endpoint ?? null)) return { resubscribed: false };

  await resubscribePush();
  const fresh = await getCurrentSubscription().catch(() => null);
  if (await invokeTest(fresh?.endpoint ?? null)) return { resubscribed: true };
  throw new PushError('O aviso não chegou a nenhum aparelho. Veja se o celular está com internet e tente de novo.', 'dnd');
}

export interface PushPrefs { enabled: boolean; morning_time: string; eve_time: string }
export const DEFAULT_PUSH_PREFS: PushPrefs = { enabled: true, morning_time: '08:00', eve_time: '18:00' };

export async function loadPushPrefs(): Promise<PushPrefs> {
  const { data, error } = await getSupabase().rpc('get_push_preferences');
  if (error) return DEFAULT_PUSH_PREFS;
  const row = Array.isArray(data) ? data[0] : data;
  return row ? { enabled: !!row.enabled, morning_time: row.morning_time, eve_time: row.eve_time } : DEFAULT_PUSH_PREFS;
}

export async function savePushPrefs(p: PushPrefs): Promise<void> {
  const { error } = await getSupabase().rpc('set_push_preferences', {
    p_enabled: p.enabled, p_morning_time: p.morning_time, p_eve_time: p.eve_time,
  });
  if (error) throw new Error('Não consegui salvar os horários agora.');
}
