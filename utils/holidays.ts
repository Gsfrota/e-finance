// Feriados por cidade (v57b): regras puras usadas pela tela de Ajustes e pelo cadastro
// de contrato. Sem rede e sem React, para ficar testavel em tests/unit.

export type HolidayScope = 'national' | 'state' | 'city' | 'manual';

export interface HolidaySuggestion {
  date: string;            // YYYY-MM-DD
  weekday: number;         // 0 = domingo
  name: string;
  kind: 'holiday' | 'optional';
  scope: HolidayScope;
  source: string | null;
  status: 'suggested' | 'confirmed';
  holiday_id: string | null;
}

export interface ConfirmedHoliday {
  id: string;
  date: string;
  name: string;
  decided_at: string;
  summary: { installments_moved?: number; contracts_daily?: number; contracts_periodic?: number } | null;
}

export interface ShiftPreviewSample {
  investment_id: number; number: number; old_due: string; new_due: string;
}

export interface ShiftPreview {
  contracts: number;
  installments_to_move: number;
  already_confirmed?: boolean;
  skipped_conflict?: number;
  bullet_not_changed?: { contracts: number; installments: number };
  optout_not_changed?: { contracts: number; installments: number };
  samples?: ShiftPreviewSample[];
}

export const BR_STATES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

/** Padrão do "Pular feriado" no cadastro: contratos comuns pulam, bullet não. */
export function defaultSkipHolidays(isBullet: boolean): boolean {
  return !isBullet;
}

/** override = escolha explícita do admin (null = nunca mexeu, vale o padrão). */
export function effectiveSkipHolidays(override: boolean | null, isBullet: boolean): boolean {
  return override ?? defaultSkipHolidays(isBullet);
}

export function formatYmd(ymd: string): string {
  const [y, m, d] = String(ymd).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function formatYmdShort(ymd: string): string {
  return formatYmd(ymd).slice(0, 5);
}

export function weekdayName(weekday: number): string {
  return WEEKDAYS[weekday] ?? '';
}

export function scopeLabel(scope: HolidayScope): string {
  return ({ national: 'Nacional', state: 'Estadual', city: 'Municipal', manual: 'Marcado por você' } as const)[scope] ?? '';
}

export function normalizeUf(v: string): string {
  return String(v || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
}

/** Frases simples do que vai acontecer ao confirmar (a partir do preview do servidor). */
export function previewLines(p: ShiftPreview): string[] {
  const lines: string[] = [];
  if (!p.installments_to_move) {
    lines.push('Nenhuma parcela em aberto vence nesse dia. Nada será alterado nas datas.');
  } else {
    const c = p.contracts;
    lines.push(
      `${p.installments_to_move} ${p.installments_to_move === 1 ? 'parcela' : 'parcelas'} em ${c} ${c === 1 ? 'contrato' : 'contratos'} ${p.installments_to_move === 1 ? 'vai' : 'vão'} para o próximo dia de cobrança.`,
    );
  }
  const b = p.bullet_not_changed?.installments ?? 0;
  if (b > 0) lines.push(`${b} ${b === 1 ? 'parcela de contrato bullet não muda' : 'parcelas de contratos bullet não mudam'} (bullet só pula feriado quando você marca).`);
  const o = p.optout_not_changed?.installments ?? 0;
  if (o > 0) lines.push(`${o} ${o === 1 ? 'parcela não muda' : 'parcelas não mudam'}, pois o contrato está com "Pular feriado" desmarcado.`);
  const k = p.skipped_conflict ?? 0;
  if (k > 0) lines.push(`${k} ${k === 1 ? 'parcela fica' : 'parcelas ficam'} como está para não passar da parcela seguinte.`);
  lines.push('Nenhuma falta é registrada. Parcelas já pagas nunca mudam. Você pode desfazer depois.');
  return lines;
}

/** Salva a escolha de "Pular feriado" do contrato recém-criado. Nunca lança: falha vira false
 *  (o contrato fica com o padrão, que é seguro). */
export async function saveSkipHolidays(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: unknown }> } | null,
  investmentId: unknown,
  skip: boolean,
): Promise<boolean> {
  const id = Number(investmentId);
  if (!supabase || !Number.isFinite(id)) return false;
  try {
    const { error } = await supabase.rpc('set_investment_skip_holidays', { p_investment_id: id, p_skip: skip });
    return !error;
  } catch {
    return false;
  }
}
