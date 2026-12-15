// Edge Function push-cobrador (Deno) — cobrador por notificação push.
// NÃO publicada. Deploy (manual, após aprovação): 
//   supabase functions deploy push-cobrador --no-verify-jwt
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:...), CRON_SECRET.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY já existem no runtime. service_role vive
// SÓ aqui — nunca no front.
//
// Entradas:
//   POST {mode:'cron'}  + header x-cron-secret   -> processa todos os admins na hora
//   POST {mode:'test'}  + Authorization: Bearer <JWT do admin> -> manda aviso de teste SÓ para
//        as inscrições do próprio admin (id vem do JWT; o corpo nunca define o destinatário).
//        Corpo opcional {endpoint}: só para informar o resultado DESTE aparelho em "device"
//        ('sent' | 'expired' | 'failed' | 'missing'). Resposta: {sent,total,expired,failed,device}.
//
// @ts-nocheck — roda em Deno; o tsc do app não tipa este arquivo.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import {
  spNow, isSendDue, eveTargetDates, overdueWindow, addDaysYmd,
  buildMorningMessage, buildEveMessage, buildHolidayEveMessage, type InstRow, type HolidayItem,
} from './logic.ts';

const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

webpush.setVapidDetails(
  Deno.env.get('VAPID_SUBJECT') ?? 'mailto:contato@juroscerto.com',
  Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
  Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
);

// CORS: o botão de teste chama a função direto do navegador (preflight OPTIONS + Authorization).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Envia para todos os aparelhos ativos do admin; 404/410 = inscrição morta -> remove. */
type DeviceResult = 'sent' | 'expired' | 'failed';
async function sendToProfile(profileId: string, payload: unknown): Promise<{ ok: number; total: number; expired: number; failed: number; byEndpoint: Record<string, DeviceResult> }> {
  const { data: subs } = await supabase.from('push_subscriptions')
    .select('id, endpoint, p256dh, auth, failed_count').eq('profile_id', profileId).eq('enabled', true);
  let ok = 0;
  let expired = 0;
  let failed = 0;
  const byEndpoint: Record<string, DeviceResult> = {};
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload), { TTL: 60 * 60 * 6, urgency: 'high' },
      );
      ok++;
      byEndpoint[s.endpoint] = 'sent';
      await supabase.from('push_subscriptions').update({ last_success_at: new Date().toISOString(), failed_count: 0 }).eq('id', s.id);
    } catch (e) {
      const code = e?.statusCode;
      if (code === 404 || code === 410) {
        expired++;
        byEndpoint[s.endpoint] = 'expired';
        await supabase.from('push_subscriptions').delete().eq('id', s.id);
      } else {
        failed++;
        byEndpoint[s.endpoint] = 'failed';
        const n = (s.failed_count ?? 0) + 1;
        await supabase.from('push_subscriptions').update({ failed_count: n, enabled: n < 10 }).eq('id', s.id);
        console.warn('[push-cobrador] falha', code, s.id);
      }
    }
  }
  return { ok, total: subs?.length ?? 0, expired, failed, byEndpoint };
}

async function personaFor(tenantId: string): Promise<string | null> {
  const { data } = await supabase.from('bot_tenant_config').select('ai_persona_name').eq('tenant_id', tenantId).maybeSingle();
  return data?.ai_persona_name ?? null;
}

/** Parcelas em aberto do tenant entre as datas (inclusive) — mesma consulta do bot, com a frequência do contrato. */
async function loadRows(tenantId: string, start: string, end: string): Promise<InstRow[]> {
  const { data, error } = await supabase.from('loan_installments')
    .select('amount_total, amount_paid, due_date, investments!inner(tenant_id, frequency, debtor:profiles!investments_payer_id_fkey(full_name))')
    .eq('investments.tenant_id', tenantId)
    .in('status', ['pending', 'late', 'partial'])
    .gte('due_date', start).lte('due_date', end);
  if (error) { console.error('[push-cobrador] consulta falhou', error.message); return []; }
  return (data ?? []).map((r: any) => ({
    amount_total: r.amount_total, amount_paid: r.amount_paid, due_date: r.due_date,
    debtor_name: r.investments?.debtor?.full_name ?? null, frequency: r.investments?.frequency ?? null,
  }));
}

/** Feriados sugeridos (não confirmados incluídos no status) das empresas do tenant nos próximos dias.
 *  Usa a RPC da v57b com service_role; se a migration ainda não existe, devolve [] e o resto do push segue. */
async function loadHolidayItems(tenantId: string): Promise<HolidayItem[]> {
  const { data: companies, error } = await supabase.from('companies').select('id').eq('tenant_id', tenantId);
  if (error || !companies?.length) return [];
  const out: HolidayItem[] = [];
  for (const c of companies) {
    const { data, error: e } = await supabase.rpc('upcoming_company_holidays', { p_company_id: c.id, p_days: 5 });
    if (e) { console.warn('[push-cobrador] feriados indisponíveis', e.message); return []; }
    for (const it of (data?.items ?? [])) out.push(it);
  }
  // Sem filtro por empresa: avisa enquanto ALGUMA empresa ainda tiver a data como sugerida
  // (a deduplicação por data+nome e o filtro de status ficam em buildHolidayEveMessage).
  return out;
}

async function runCron() {
  const now = spNow();
  const { data: prefs } = await supabase.from('push_preferences')
    .select('profile_id, tenant_id, morning_time, eve_time, last_morning_sent_on, last_eve_sent_on')
    .eq('enabled', true);
  const summary = { checked: prefs?.length ?? 0, morning: 0, eve: 0, holiday: 0, skipped: 0 };
  const personaCache = new Map<string, string | null>();
  const holidayCache = new Map<string, HolidayItem[]>();

  for (const p of prefs ?? []) {
    const hhmm = (t: string) => String(t).slice(0, 5);
    const morningDue = isSendDue(hhmm(p.morning_time), p.last_morning_sent_on, now);
    const eveDue = isSendDue(hhmm(p.eve_time), p.last_eve_sent_on, now);
    if (!morningDue && !eveDue) continue;

    const { data: prof } = await supabase.from('profiles').select('full_name, role').eq('id', p.profile_id).maybeSingle();
    if (prof?.role !== 'admin') { summary.skipped++; continue; }
    if (!personaCache.has(p.tenant_id)) personaCache.set(p.tenant_id, await personaFor(p.tenant_id));
    const persona = personaCache.get(p.tenant_id);

    if (morningDue) {
      const w = overdueWindow(now.ymd);
      const rows = await loadRows(p.tenant_id, w.start, now.ymd);
      const msg = buildMorningMessage({ adminName: prof.full_name, persona, todayYmd: now.ymd, rows });
      // Trava ANTES de enviar: melhor perder um aviso do que mandar duas vezes.
      await supabase.from('push_preferences').update({ last_morning_sent_on: now.ymd }).eq('profile_id', p.profile_id);
      if ((await sendToProfile(p.profile_id, msg)).ok > 0) summary.morning++;
    }
    if (eveDue) {
      const dates = eveTargetDates(now.ymd, now.weekday);
      const rows = await loadRows(p.tenant_id, dates[0], dates[dates.length - 1]);
      const msg = buildEveMessage({ adminName: prof.full_name, persona, todayYmd: now.ymd, weekday: now.weekday, rows });
      await supabase.from('push_preferences').update({ last_eve_sent_on: now.ymd }).eq('profile_id', p.profile_id);
      if (msg && (await sendToProfile(p.profile_id, msg)).ok > 0) summary.eve++;

      // Véspera de feriado sugerido e ainda não confirmado: oferece pular as cobranças.
      if (!holidayCache.has(p.tenant_id)) holidayCache.set(p.tenant_id, await loadHolidayItems(p.tenant_id));
      const hmsg = buildHolidayEveMessage({
        adminName: prof.full_name, persona, todayYmd: now.ymd, weekday: now.weekday, items: holidayCache.get(p.tenant_id)!,
      });
      if (hmsg && await sendToProfile(p.profile_id, hmsg) > 0) summary.holiday++;
    }
  }
  return summary;
}

async function runTest(jwt: string, endpoint: string | null) {
  const { data: u, error } = await supabase.auth.getUser(jwt);
  if (error || !u?.user) return json({ error: 'Não autorizado' }, 401);
  const { data: prof } = await supabase.from('profiles').select('id, full_name, role, tenant_id').eq('id', u.user.id).maybeSingle();
  if (prof?.role !== 'admin') return json({ error: 'Acesso restrito a administradores' }, 403);
  const persona = await personaFor(prof.tenant_id);
  // Só o próprio usuário (id vem do JWT validado acima; o corpo da requisição é ignorado).
  const r = await sendToProfile(prof.id, {
    title: `${persona || 'Assistente'} · Aviso de teste`,
    body: 'Tudo certo! Os avisos estão funcionando neste aparelho.',
    tag: 'cobrador-teste', url: '/?open=cobrancas',
  });
  // "device" descreve o aparelho que pediu o teste (só leitura; a lista enviada continua sendo a do JWT).
  const device = endpoint ? (r.byEndpoint[endpoint] ?? 'missing') : undefined;
  return json({ sent: r.ok, total: r.total, expired: r.expired, failed: r.failed, device });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS });
  let body: any = {};
  try { body = await req.json(); } catch { /* corpo vazio */ }

  if (body?.mode === 'test') {
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : null;
    return jwt ? await runTest(jwt, endpoint) : json({ error: 'Não autorizado' }, 401);
  }

  const secret = Deno.env.get('CRON_SECRET') ?? '';
  const given = req.headers.get('x-cron-secret') ?? '';
  if (!secret || !timingSafeEqual(secret, given)) return json({ error: 'Não autorizado' }, 401);
  return json(await runCron());
});
