// Avisos no celular (Web Push). O envio é feito pela Edge Function push-cobrador;
// aqui só: detectar suporte, pedir permissão, criar a assinatura e guardá-la.
import { getSupabase } from './supabase';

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

export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'As notificações estão bloqueadas neste aparelho. Libere nas configurações do navegador e tente de novo.'
      : 'Sem a sua permissão não consigo avisar. Toque em "Ativar avisos" e escolha "Permitir".');
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
    });
  }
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

export async function disablePush(): Promise<void> {
  const sub = await getCurrentSubscription();
  if (!sub) return;
  await getSupabase().rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => undefined);
}

export async function sendTestPush(): Promise<void> {
  const { data, error } = await getSupabase().functions.invoke('push-cobrador', { body: { mode: 'test' } });
  if (error) throw new Error('Não consegui enviar o aviso de teste agora.');
  if (!data || !(data as { sent?: number }).sent) throw new Error('O aviso não chegou a nenhum aparelho. Ative os avisos de novo.');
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
