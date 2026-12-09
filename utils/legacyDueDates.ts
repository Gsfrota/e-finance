/**
 * Vencimentos de um empréstimo em andamento (contrato legado), espelhando o que a RPC
 * create_legacy_investment gera. Usado só para o front saber QUANTAS parcelas já venceram
 * (o slider "parcelas já recebidas" não pode marcar como paga parcela futura — BR-TZ-001:
 * "hoje" sempre em São Paulo, via getBrazilToday).
 */
import { addDaysBR } from '@/services/dateUtils';

export type LegacyFrequency = 'monthly' | 'weekly' | 'daily' | 'freelancer';

export interface LegacyDueOptions {
  firstDueDate: string; // YYYY-MM-DD
  frequency: LegacyFrequency;
  skipSaturday?: boolean;
  skipSunday?: boolean;
  customDates?: string[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 0 = domingo ... 6 = sábado, de uma data YYYY-MM-DD (sem depender de fuso). */
export function weekdayOfYMD(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** first + (n) meses mantendo o dia âncora e limitando ao último dia do mês (31/08 -> 30/09 -> 31/10). */
export function addMonthsClampedYMD(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const total = (m - 1) + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const dim = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, dim))}`;
}

/** Gera os `count` primeiros vencimentos (mesma regra da RPC). */
export function generateLegacyDueDates(count: number, o: LegacyDueOptions): string[] {
  if (!o.firstDueDate || count < 1) return [];
  const out: string[] = [];
  if (o.frequency === 'freelancer') {
    return (o.customDates || []).slice(0, count).filter(Boolean);
  }
  if (o.frequency === 'daily' && (o.skipSaturday || o.skipSunday)) {
    const skip = (ymd: string) => {
      const w = weekdayOfYMD(ymd);
      return (!!o.skipSunday && w === 0) || (!!o.skipSaturday && w === 6);
    };
    let cur = o.firstDueDate;
    while (skip(cur)) cur = addDaysBR(cur, 1);
    out.push(cur);
    while (out.length < count) {
      cur = addDaysBR(cur, 1);
      if (!skip(cur)) out.push(cur);
    }
    return out;
  }
  for (let i = 0; i < count; i++) {
    if (o.frequency === 'monthly') out.push(addMonthsClampedYMD(o.firstDueDate, i));
    else if (o.frequency === 'weekly') out.push(addDaysBR(o.firstDueDate, i * 7));
    else out.push(addDaysBR(o.firstDueDate, i));
  }
  return out;
}

/** Quantas parcelas (em sequência, a partir da 1ª) têm vencimento <= today (YYYY-MM-DD, fuso SP). */
export function countDueUpTo(today: string, count: number, o: LegacyDueOptions): number {
  const dates = generateLegacyDueDates(count, o);
  let n = 0;
  while (n < dates.length && dates[n] <= today) n++;
  return n;
}

const WEEKDAY_LABEL = [
  'todo domingo', 'toda segunda-feira', 'toda terça-feira', 'toda quarta-feira',
  'toda quinta-feira', 'toda sexta-feira', 'todo sábado',
];

/** Texto derivado da data da 1ª parcela: "Vence todo dia 10" / "Vence toda quarta-feira". */
export function describeRecurrence(frequency: LegacyFrequency, firstDueDate: string): string | null {
  if (!firstDueDate) return null;
  if (frequency === 'monthly') return `Vence todo dia ${Number(firstDueDate.split('-')[2])}`;
  if (frequency === 'weekly') return `Vence ${WEEKDAY_LABEL[weekdayOfYMD(firstDueDate)]}`;
  return null;
}
