// Lógica PURA do cobrador por push (sem Deno, sem rede, sem banco) — testada em
// tests/unit/pushCobrador.test.ts. O tom e os textos vêm do resumo da manhã do
// bot antigo (e-finance-bot/src/scheduler/morning-briefing.ts).

export const TZ = 'America/Sao_Paulo';
/** Quanto tempo depois do horário combinado ainda vale enviar (cron cai, atrasa). */
export const SEND_GRACE_MINUTES = 180;
/** Atrasados: mesmo lookback do bot (getOverdueDebtors). */
export const OVERDUE_LOOKBACK_DAYS = 90;
export const MAX_NAMES = 3;

export interface SpNow { ymd: string; minutes: number; weekday: number } // weekday: 0=dom … 6=sáb

export function spNow(now: Date = new Date()): SpNow {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  const wd = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[g('weekday')];
  return {
    ymd: `${g('year')}-${g('month')}-${g('day')}`,
    minutes: Number(g('hour')) * 60 + Number(g('minute')),
    weekday: wd,
  };
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = String(hhmm).split(':');
  return Number(h) * 60 + Number(m || 0);
}

/** Chegou a hora E ainda não foi enviado hoje (trava anti-duplicidade). */
export function isSendDue(prefTime: string, lastSentOn: string | null, now: SpNow): boolean {
  if (lastSentOn === now.ymd) return false;
  const target = timeToMinutes(prefTime);
  return now.minutes >= target && now.minutes < target + SEND_GRACE_MINUTES;
}

/** Véspera: sexta cobre sáb/dom/seg (fim de semana + segunda); demais dias, só amanhã. */
export function eveTargetDates(todayYmd: string, weekday: number): string[] {
  if (weekday === 5) return [1, 2, 3].map((n) => addDaysYmd(todayYmd, n));
  return [addDaysYmd(todayYmd, 1)];
}

export function overdueWindow(todayYmd: string): { start: string; end: string } {
  return { start: addDaysYmd(todayYmd, -OVERDUE_LOOKBACK_DAYS), end: addDaysYmd(todayYmd, -1) };
}

export interface InstRow {
  amount_total: number | string;
  amount_paid: number | string | null;
  due_date: string;
  debtor_name: string | null;
  frequency: string | null;
}

const rowValue = (r: InstRow) => Math.max(0, Number(r.amount_total) - Number(r.amount_paid || 0));
const ymdOf = (r: InstRow) => String(r.due_date || '').split('T')[0];

export function brl(v: number): string {
  return 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface Group { name: string; total: number }
function groupByDebtor(rows: InstRow[]): Group[] {
  const m = new Map<string, number>();
  for (const r of rows) {
    const n = r.debtor_name || 'Cliente';
    m.set(n, (m.get(n) || 0) + rowValue(r));
  }
  return [...m.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
}

/** "Ana, Bruno, Carla e mais 2" */
export function nameList(names: string[], max = MAX_NAMES): string {
  if (names.length <= max) {
    return names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1];
  }
  const rest = names.length - max;
  return names.slice(0, max).join(', ') + ` e mais ${rest}`;
}

const plural = (n: number, s: string, p: string) => (n === 1 ? s : p);
const firstName = (full?: string | null) => (full || '').trim().split(/\s+/)[0] || 'Gestor';

export interface PushMessage { title: string; body: string; tag: string; url: string }

export function buildMorningMessage(opts: {
  adminName?: string | null; persona?: string | null; todayYmd: string; rows: InstRow[];
}): PushMessage {
  const persona = opts.persona || 'Assistente';
  const nome = firstName(opts.adminName);
  const hoje = opts.rows.filter((r) => ymdOf(r) === opts.todayYmd);
  const atrasadas = opts.rows.filter((r) => ymdOf(r) < opts.todayYmd);
  const title = `${persona} · Bom dia, ${nome}!`;
  const base = { title, tag: 'cobrador-manha', url: '/?open=cobrancas' };

  if (hoje.length === 0 && atrasadas.length === 0) {
    return { ...base, body: 'Nada a cobrar hoje e nenhum atrasado. Tudo em dia!' };
  }
  const partes: string[] = [];
  const totalHoje = hoje.reduce((s, r) => s + rowValue(r), 0);
  const totalAtraso = atrasadas.reduce((s, r) => s + rowValue(r), 0);
  partes.push(
    hoje.length > 0
      ? `Hoje ${plural(hoje.length, 'vence', 'vencem')} ${hoje.length} ${plural(hoje.length, 'cobrança', 'cobranças')} (${brl(totalHoje)}).`
      : 'Nada vence hoje.',
  );
  if (atrasadas.length > 0) {
    partes.push(`${atrasadas.length} em atraso (${brl(totalAtraso)}).`);
  }
  const mensaisHoje = groupByDebtor(hoje.filter((r) => r.frequency === 'monthly')).map((g) => g.name);
  if (mensaisHoje.length > 0) partes.push(`Mensais hoje: ${nameList(mensaisHoje)}.`);
  return { ...base, body: partes.join(' ') };
}

/** Véspera: só MENSAIS. Retorna null quando não há nada (não envia). */
export function buildEveMessage(opts: {
  adminName?: string | null; persona?: string | null; todayYmd: string; weekday: number; rows: InstRow[];
}): PushMessage | null {
  const alvo = new Set(eveTargetDates(opts.todayYmd, opts.weekday));
  const mensais = opts.rows.filter((r) => r.frequency === 'monthly' && alvo.has(ymdOf(r)));
  if (mensais.length === 0) return null;
  const persona = opts.persona || 'Assistente';
  const nome = firstName(opts.adminName);
  const nomes = groupByDebtor(mensais).map((g) => g.name);
  const total = mensais.reduce((s, r) => s + rowValue(r), 0);
  const quando = opts.weekday === 5 ? 'no fim de semana e na segunda' : 'amanhã';
  return {
    title: `${persona} · Lembrete de cobrança, ${nome}`,
    body: `Vencem ${quando}: ${nameList(nomes)} (${brl(total)}). Que tal já avisar os clientes?`,
    tag: 'cobrador-vespera',
    url: '/?open=cobrancas',
  };
}

/** Item de upcoming_company_holidays (v57b) que o push usa. */
export interface HolidayItem { date: string; name: string; kind: string; status: string }

const WEEKDAY_PT = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const ddmm = (ymd: string) => ymd.slice(8, 10) + '/' + ymd.slice(5, 7);
const weekdayOfYmd = (ymd: string) => new Date(ymd + 'T12:00:00Z').getUTCDay();

/**
 * Véspera de feriado: só feriados SUGERIDOS e NÃO confirmados, nos mesmos dias-alvo da
 * véspera (amanhã; na sexta, sáb/dom/seg). Pontos facultativos (Carnaval, Corpus Christi)
 * ficam só na lista do app — não geram push. Retorna null quando não há nada.
 */
export function buildHolidayEveMessage(opts: {
  adminName?: string | null; persona?: string | null; todayYmd: string; weekday: number; items: HolidayItem[];
}): PushMessage | null {
  const alvo = eveTargetDates(opts.todayYmd, opts.weekday);
  const seen = new Set<string>();
  const pend = opts.items
    .filter((h) => h.status === 'suggested' && h.kind === 'holiday' && alvo.includes(String(h.date).slice(0, 10)))
    .map((h) => ({ date: String(h.date).slice(0, 10), name: h.name }))
    .filter((h) => (seen.has(h.date + h.name) ? false : (seen.add(h.date + h.name), true)))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (pend.length === 0) return null;
  const tomorrow = addDaysYmd(opts.todayYmd, 1);
  const quando = (d: string) => (d === tomorrow ? 'Amanhã' : `${WEEKDAY_PT[weekdayOfYmd(d)]} (${ddmm(d)})`);
  const persona = opts.persona || 'Assistente';
  const nome = firstName(opts.adminName);
  const body = pend.length === 1
    ? `${quando(pend[0].date)} é feriado (${pend[0].name}). Quer pular as cobranças? Toque para confirmar`
    : `Feriados chegando: ${pend.map((h) => `${h.name} (${ddmm(h.date)})`).join(', ')}. Quer pular as cobranças? Toque para confirmar`;
  return {
    title: `${persona} · Feriado, ${nome}`,
    body,
    tag: 'cobrador-feriado',
    url: '/?open=feriados',
  };
}
