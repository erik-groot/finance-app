// Period presets used by filters and reports. Pure.
import { addDays, addMonths, firstDayOfMonth, lastDayOfMonth, monthOf } from '../../../shared/dates.ts';

export type PeriodKey = 'this-month' | 'last-month' | '3m' | '6m' | '12m' | 'ytd' | 'last-year' | 'all';

export const PERIOD_LABELS: Record<PeriodKey, string> = {
  'this-month': 'Deze maand',
  'last-month': 'Vorige maand',
  '3m': 'Laatste 3 maanden',
  '6m': 'Laatste 6 maanden',
  '12m': 'Laatste 12 maanden',
  ytd: 'Dit jaar',
  'last-year': 'Vorig jaar',
  all: 'Alles',
};

/** Inclusive date range for a preset. Month-based presets are whole calendar months ending with the current one. */
export function periodRange(key: PeriodKey, today: string): { from: string | null; to: string | null } {
  const m = monthOf(today);
  switch (key) {
    case 'this-month': return { from: firstDayOfMonth(m), to: today };
    case 'last-month': {
      const pm = addMonths(m, -1);
      return { from: firstDayOfMonth(pm), to: lastDayOfMonth(pm) };
    }
    case '3m': return { from: firstDayOfMonth(addMonths(m, -2)), to: today };
    case '6m': return { from: firstDayOfMonth(addMonths(m, -5)), to: today };
    case '12m': return { from: firstDayOfMonth(addMonths(m, -11)), to: today };
    case 'ytd': return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'last-year': {
      const y = Number(today.slice(0, 4)) - 1;
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    case 'all': return { from: null, to: null };
  }
}

/** Find the preset that exactly matches a from/to pair (for showing the active chip label). */
export function matchPeriod(from: string | null | undefined, to: string | null | undefined, today: string): PeriodKey | null {
  const f = from || null;
  const t = to || null;
  for (const key of Object.keys(PERIOD_LABELS) as PeriodKey[]) {
    const r = periodRange(key, today);
    if (r.from === f && r.to === t) return key;
  }
  return null;
}

/** Range for one calendar month ('YYYY-MM'). */
export function monthRangeOf(month: string): { from: string; to: string } {
  return { from: firstDayOfMonth(month), to: lastDayOfMonth(month) };
}

/** Chart range presets (net worth / balance charts): number of days back, or null = everything. */
export type ChartRange = '3M' | '6M' | '1J' | '3J' | 'Alles';
export const CHART_RANGE_DAYS: Record<ChartRange, number | null> = { '3M': 91, '6M': 182, '1J': 365, '3J': 1096, Alles: null };

export function chartRangeFrom(range: ChartRange, today: string): string | null {
  const days = CHART_RANGE_DAYS[range];
  return days == null ? null : addDays(today, -days);
}
