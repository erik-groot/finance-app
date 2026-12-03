// Dashboard and reports. All "today" logic uses the configured local time zone.
import type { AppContext } from '../app.ts';
import { netWorthSeries } from '../ledger/networth.ts';
import { categoryReport, dashboard, monthlyTotals, payeeReport, recurringReport } from '../ledger/reports.ts';
import { addDays, addMonths, daysBetween, firstDayOfMonth, monthOf, todayLocal } from '../../shared/dates.ts';
import { bad, dateRange, qDate, qEnum, qInt, type Routes } from './util.ts';

/** Longest range any report accepts (protects against accidental huge day-by-day series). */
const MAX_RANGE_DAYS = 366 * 30;

type Interval = 'day' | 'week' | 'month';

/** Pick a sensible point density when the client does not ask for one. */
export function defaultInterval(from: string, to: string): Interval {
  const days = daysBetween(from, to);
  if (days <= 400) return 'day';
  if (days <= 1500) return 'week';
  return 'month';
}

/** from/to from the query string with defaults; validates order and span. */
export function rangeFromQuery(q: URLSearchParams, defaults: { from: string; to: string }): { from: string; to: string } {
  const from = qDate(q, 'from', 'Van') ?? defaults.from;
  const to = qDate(q, 'to', 'Tot') ?? defaults.to;
  dateRange(from, to);
  if (daysBetween(from, to) > MAX_RANGE_DAYS) bad('De gekozen periode is te lang (maximaal 30 jaar)');
  return { from, to };
}

export function registerReportRoutes(r: Routes, ctx: AppContext): void {
  const { db, config } = ctx;
  const today = () => todayLocal(config.timeZone);
  /** Default report window: the last 12 calendar months including the current one. */
  const last12Months = (t: string) => ({ from: firstDayOfMonth(addMonths(monthOf(t), -11)), to: t });

  r.get('/api/dashboard', () => dashboard(db, today(), config));

  r.get('/api/reports/monthly', ({ query }) => {
    const months = qInt(query, 'months', 'Aantal maanden', 1, 120) ?? 12;
    return monthlyTotals(db, months, today());
  });

  r.get('/api/reports/categories', ({ query }) => {
    const t = today();
    const { from, to } = rangeFromQuery(query, last12Months(t));
    const kind = qEnum(query, 'kind', 'Soort', ['expense', 'income'] as const) ?? 'expense';
    // `today` decides which months are complete (for the averages), in the configured time zone.
    return categoryReport(db, from, to, kind, t);
  });

  r.get('/api/reports/networth', ({ query }) => {
    const t = today();
    const { from, to } = rangeFromQuery(query, { from: addDays(t, -365), to: t });
    const interval = qEnum(query, 'interval', 'Interval', ['day', 'week', 'month'] as const) ?? defaultInterval(from, to);
    return netWorthSeries(db, from, to, interval);
  });

  r.get('/api/reports/payees', ({ query }) => {
    const { from, to } = rangeFromQuery(query, last12Months(today()));
    const limit = qInt(query, 'limit', 'Aantal', 1, 200) ?? 20;
    return payeeReport(db, from, to, limit);
  });

  r.get('/api/reports/recurring', () => recurringReport(db, today()));
}
