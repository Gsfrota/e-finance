import { describe, expect, it } from 'vitest';
import {
  addMonthsClampedYMD, countDueUpTo, describeRecurrence, generateLegacyDueDates, weekdayOfYMD,
} from '@/utils/legacyDueDates';

describe('legacyDueDates — espelha a RPC create_legacy_investment', () => {
  it('mensal dia 31 mantém o dia âncora com clamp', () => {
    expect(generateLegacyDueDates(8, { firstDueDate: '2026-08-31', frequency: 'monthly' })).toEqual([
      '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31',
    ]);
    expect(addMonthsClampedYMD('2027-12-29', 2)).toBe('2028-02-29');
  });
  it('semanal soma 7 dias e daily pula fim de semana', () => {
    expect(generateLegacyDueDates(3, { firstDueDate: '2026-12-02', frequency: 'weekly' })).toEqual(['2026-12-02', '2026-12-09', '2026-12-16']);
    // 2026-12-04 é sexta; pula sábado/domingo
    expect(generateLegacyDueDates(3, { firstDueDate: '2026-12-04', frequency: 'daily', skipSaturday: true, skipSunday: true }))
      .toEqual(['2026-12-04', '2026-12-07', '2026-12-08']);
  });
  it('countDueUpTo conta só vencidas (hoje incluso)', () => {
    const o = { firstDueDate: '2026-10-10', frequency: 'monthly' as const };
    expect(countDueUpTo('2026-12-09', 12, o)).toBe(2);
    expect(countDueUpTo('2026-12-10', 12, o)).toBe(3);
    expect(countDueUpTo('2026-10-09', 12, o)).toBe(0);
    expect(countDueUpTo('2030-01-01', 3, o)).toBe(3);
  });
  it('texto derivado da data', () => {
    expect(weekdayOfYMD('2026-12-09')).toBe(3);
    expect(describeRecurrence('monthly', '2026-12-10')).toBe('Vence todo dia 10');
    expect(describeRecurrence('weekly', '2026-12-09')).toBe('Vence toda quarta-feira');
    expect(describeRecurrence('weekly', '2026-12-12')).toBe('Vence todo sábado');
    expect(describeRecurrence('daily', '2026-12-12')).toBeNull();
  });
});
