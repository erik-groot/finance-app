// Net worth over time: sum of account balances (see balances.ts) on a set of point dates.
//
// Included accounts: include_in_net_worth = 1. Archived accounts are included too, except when their balance
// is 0 on every point of the requested range. That keeps history correct (a closed account still held money
// before it was closed) while a closed, empty account does not clutter the legend; dropping an all-zero
// series never changes a total.
import type { AccountType, NetWorthPoint, NetWorthReport } from '../../shared/types.ts';
import { addDays, daysBetween, isValidDate, lastDayOfMonth, monthOf, monthRange } from '../../shared/dates.ts';
import { all, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { balanceSeries } from './balances.ts';

export type NetWorthInterval = 'day' | 'week' | 'month';

export const ACCOUNT_TYPE_ORDER: readonly AccountType[] = ['checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other'];

const MAX_POINTS = 10_000;

export function netWorthSeries(db: Db, from: string, to: string, interval: NetWorthInterval): NetWorthReport {
  if (!isValidDate(from) || !isValidDate(to)) throw new HttpError(400, 'Ongeldige datum (verwacht JJJJ-MM-DD)');
  if (from > to) throw new HttpError(400, 'De begindatum ligt na de einddatum');
  if (interval !== 'day' && interval !== 'week' && interval !== 'month') throw new HttpError(400, 'Ongeldig interval (dag, week of maand)');
  if (interval === 'day' && daysBetween(from, to) + 1 > MAX_POINTS) throw new HttpError(400, 'Periode is te lang voor dagelijkse punten');
  return netWorthAt(db, pointDates(from, to, interval));
}

/**
 * Point dates for a range: every day; every week end (Sunday); or every month end. The last point is `to`
 * when the last period is partial.
 */
export function pointDates(from: string, to: string, interval: NetWorthInterval): string[] {
  const out: string[] = [];
  if (from > to) return out;
  if (interval === 'day') {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }
  if (interval === 'week') {
    for (let d = addDays(from, (7 - dayOfWeek(from)) % 7); d <= to; d = addDays(d, 7)) out.push(d);
    if (out[out.length - 1] !== to) out.push(to);
    return out;
  }
  for (const m of monthRange(monthOf(from), monthOf(to))) {
    const end = lastDayOfMonth(m);
    out.push(end < to ? end : to);
  }
  return out;
}

/** Net worth on arbitrary (sorted, unique) dates. */
export function netWorthAt(db: Db, dates: string[]): NetWorthReport {
  const accounts = all<{ id: number; name: string; type: AccountType; color: string | null; is_archived: number }>(
    db,
    `SELECT id, name, type, color, is_archived FROM accounts WHERE include_in_net_worth = 1
      ORDER BY is_archived, sort_order, id`,
  );
  const included: Array<{ id: number; name: string; type: AccountType; color: string | null; series: number[] }> = [];
  for (const a of accounts) {
    const series = balanceSeries(db, a.id, dates);
    if (a.is_archived && series.every((c) => c === 0)) continue;
    included.push({ id: a.id, name: a.name, type: a.type, color: a.color ?? null, series });
  }
  const types = ACCOUNT_TYPE_ORDER.filter((t) => included.some((a) => a.type === t));

  const points = dates.map((date, i) => {
    let assets = 0;
    let liabilities = 0;
    const byType: Partial<Record<AccountType, number>> = {};
    for (const t of types) byType[t] = 0;
    const byAccount: Record<string, number> = {};
    for (const a of included) {
      const c = a.series[i];
      byAccount[String(a.id)] = c;
      byType[a.type] = (byType[a.type] ?? 0) + c;
      if (c > 0) assets += c;
      else liabilities += c;
    }
    const point: NetWorthPoint & { byAccount: Record<string, number> } = {
      date,
      totalCents: assets + liabilities,
      assetsCents: assets,
      liabilitiesCents: liabilities,
      byType,
      byAccount,
    };
    return point;
  });

  return {
    accounts: included.map(({ id, name, type, color }) => ({ id, name, type, color })),
    points,
  };
}

/** 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
