// Reports: monthly income/expense, category and payee breakdowns, recurring payments, and the dashboard.
//
// Reportable rows: booked (pending rows are excluded), not an own-account transfer (is_transfer = 0 and not
// in a 'transfer' category), and not on an investment account. Portfolio cash movements are not spending,
// and the money that funds them is already visible on the betaalrekening.
//
// Classification happens per (month, category):
//   - Uncategorised rows are split by sign: positive = income, negative = expense.
//   - A category's rows are netted within the month, so a refund reduces that category's expense. When the
//     net is negative it is expense; when it is positive it is income. Normally that matches the category
//     kind. The exception is a refund larger than that month's spending in the category (or a reversed
//     salary payment): that category is then clamped at 0 on its usual side, and the surplus counts on the
//     other side.
// This keeps three things true: income and expense are never negative; income - expense equals the net
// non-transfer cash flow of the month; and the category report's monthly sums equal the monthly totals.
//
// Everything by category reads the tx_lines view (docs/SPLITS.md rule 1): a split transaction contributes each
// line to its own category (a line without category is uncategorised). Σ lines = the transaction amount, so
// the monthly totals and the cash-flow identity are unchanged by splitting.
import { existsSync } from 'node:fs';
import type {
  CategoryAmount, CategoryReport, DashboardPace, DashboardResponse, MonthlyReport, MonthTotals, PayeeReport, RecurringReport, Transaction,
} from '../../shared/types.ts';
import { addDays, addMonths, firstDayOfMonth, isValidDate, lastDayOfMonth, monthOf, monthRange, todayLocal } from '../../shared/dates.ts';
import type { Config } from '../config.ts';
import { all, get, type Db } from '../db/db.ts';
import { TX_SELECT, attachSplits, rowToTransaction } from '../db/mappers.ts';
import { HttpError } from '../http/router.ts';
import { listAccountSummaries } from './accounts.ts';
import { buildAlerts } from './alerts.ts';
import { ACCOUNT_TYPE_ORDER, netWorthAt } from './networth.ts';
import { netWorthAccountSql } from './settings.ts';
import { detectRecurring } from './recurring.ts';

export const UNCATEGORIZED_NAME = 'Niet gecategoriseerd';
export const UNCATEGORIZED_COLOR = '#9aa0a6';

/** A month counts as covered by data when the history starts at most this many days after the 1st. */
const COVERAGE_GRACE_DAYS = 4;

/** Reportable category lines (tx_lines: one row per category line). */
const REPORT_FROM = `FROM tx_lines t
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id
  LEFT JOIN category_groups g ON g.id = c.group_id
  WHERE t.status = 'booked' AND t.is_transfer = 0 AND a.type != 'investment'
    AND (g.kind IS NULL OR g.kind != 'transfer')`;

// ---------- classification ----------

/** Income / expense of one category (or the uncategorised bucket) in one month. Both are >= 0. */
interface Cell {
  month: string;
  categoryId: number | null;
  name: string | null;
  color: string | null;
  groupName: string | null;
  income: number;
  expense: number;
  incomeCount: number;
  expenseCount: number;
}

/** Classified cells for booked, reportable rows dated within [from, to]. */
function loadCells(db: Db, from: string, to: string): Cell[] {
  const rows = all<{
    month: string; category_id: number | null; name: string | null; color: string | null; group_name: string | null;
    pos: number; neg: number; npos: number; nneg: number;
  }>(
    db,
    `SELECT substr(t.booking_date, 1, 7) AS month, t.category_id, c.name, c.color, g.name AS group_name,
            COALESCE(SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents END), 0) AS pos,
            COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN t.amount_cents END), 0) AS neg,
            COUNT(DISTINCT CASE WHEN t.amount_cents > 0 THEN t.id END) AS npos,
            COUNT(DISTINCT CASE WHEN t.amount_cents < 0 THEN t.id END) AS nneg
       ${REPORT_FROM} AND t.booking_date >= ? AND t.booking_date <= ?
      GROUP BY month, t.category_id`,
    from, to,
  );
  return rows.map((r) => {
    const pos = Number(r.pos);
    const neg = Number(r.neg);
    const npos = Number(r.npos);
    const nneg = Number(r.nneg);
    const base = { month: r.month, categoryId: r.category_id ?? null, name: r.name, color: r.color, groupName: r.group_name };
    if (r.category_id === null) {
      return { ...base, income: pos, expense: -neg, incomeCount: npos, expenseCount: nneg };
    }
    const net = pos + neg;
    const n = npos + nneg;
    return net >= 0
      ? { ...base, income: net, expense: 0, incomeCount: net > 0 ? n : 0, expenseCount: 0 }
      : { ...base, income: 0, expense: -net, incomeCount: 0, expenseCount: n };
  });
}

// ---------- monthly totals ----------

/** The last `months` months including the current one, oldest first. Averages use complete months only. */
export function monthlyTotals(db: Db, months: number, today: string): MonthlyReport {
  const n = Number.isFinite(months) ? Math.min(120, Math.max(1, Math.trunc(months))) : 12;
  const current = monthOf(today);
  const list = monthTotalsRange(db, addMonths(current, -(n - 1)), current);
  const isComplete = completeMonths(db, today);
  const complete = list.filter((m) => isComplete(m.month));
  return {
    months: list,
    averageIncomeCents: average(complete.map((m) => m.incomeCents)),
    averageExpenseCents: average(complete.map((m) => m.expenseCents)),
  };
}

/** Income / expense per month for an inclusive month range, zero-filled. */
export function monthTotalsRange(db: Db, fromMonth: string, toMonth: string): MonthTotals[] {
  const byMonth = new Map<string, { income: number; expense: number }>();
  for (const c of loadCells(db, firstDayOfMonth(fromMonth), lastDayOfMonth(toMonth))) {
    const m = byMonth.get(c.month) ?? { income: 0, expense: 0 };
    m.income += c.income;
    m.expense += c.expense;
    byMonth.set(c.month, m);
  }
  return monthRange(fromMonth, toMonth).map((month) => {
    const m = byMonth.get(month);
    const income = m?.income ?? 0;
    const expense = m?.expense ?? 0;
    return { month, incomeCents: income, expenseCents: expense, netCents: income - expense };
  });
}

/**
 * Predicate for complete months: the month is over (before the current month) and the transaction history
 * covers it, i.e. the oldest booked transaction of a non-investment account is at most a few days after the
 * 1st. Months before the history starts would otherwise drag averages towards 0. One query per call.
 */
function completeMonths(db: Db, today: string): (month: string) => boolean {
  const r = get<{ d: string | null }>(
    db,
    `SELECT MIN(t.booking_date) AS d FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.status = 'booked' AND a.type != 'investment'`,
  );
  const start = r?.d ?? null;
  const current = monthOf(today);
  return (month) => month < current && start !== null && start <= addDays(firstDayOfMonth(month), COVERAGE_GRACE_DAYS);
}

// ---------- categories ----------

/**
 * Per-category totals for [from, to]. `byMonth` is aligned with `months`; `cents` is the sum of `byMonth`.
 * `averageCents` averages the complete months in the range (fully inside [from, to], over, and covered by
 * the history); without any complete month it averages all months of the range.
 */
export function categoryReport(db: Db, from: string, to: string, kind: 'expense' | 'income', today: string = todayLocal()): CategoryReport {
  validateRange(from, to);
  if (kind !== 'expense' && kind !== 'income') throw new HttpError(400, 'Ongeldig soort (uitgaven of inkomsten)');
  const months = monthRange(monthOf(from), monthOf(to));
  const monthIndex = new Map(months.map((m, i) => [m, i]));

  interface Acc { categoryId: number | null; name: string; color: string; groupName: string | null; byMonth: number[]; count: number }
  const cats = new Map<number | null, Acc>();
  for (const c of loadCells(db, from, to)) {
    const cents = kind === 'expense' ? c.expense : c.income;
    if (cents === 0) continue;
    let acc = cats.get(c.categoryId);
    if (!acc) {
      acc = c.categoryId === null
        ? { categoryId: null, name: UNCATEGORIZED_NAME, color: UNCATEGORIZED_COLOR, groupName: null, byMonth: months.map(() => 0), count: 0 }
        : { categoryId: c.categoryId, name: c.name ?? '', color: c.color ?? UNCATEGORIZED_COLOR, groupName: c.groupName, byMonth: months.map(() => 0), count: 0 };
      cats.set(c.categoryId, acc);
    }
    acc.byMonth[monthIndex.get(c.month)!] += cents;
    acc.count += kind === 'expense' ? c.expenseCount : c.incomeCount;
  }

  const isComplete = completeMonths(db, today);
  const completeIdx = months
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => firstDayOfMonth(m) >= from && lastDayOfMonth(m) <= to && isComplete(m))
    .map(({ i }) => i);

  const out: CategoryReport['rows'] = [];
  for (const acc of cats.values()) {
    const cents = acc.byMonth.reduce((a, b) => a + b, 0);
    const averageCents = completeIdx.length > 0
      ? Math.round(completeIdx.reduce((s, i) => s + acc.byMonth[i], 0) / completeIdx.length)
      : Math.round(cents / months.length);
    out.push({ categoryId: acc.categoryId, name: acc.name, color: acc.color, groupName: acc.groupName, cents, count: acc.count, byMonth: acc.byMonth, averageCents });
  }
  out.sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'nl'));
  return { from, to, months, rows: out, totalCents: out.reduce((s, r) => s + r.cents, 0) };
}

// ---------- payees ----------

/**
 * Spending per payee (falling back to merchant key / counterparty / description), largest first.
 * Rows in income categories are ignored; other positive rows (refunds, someone paying you back) reduce the
 * payee's total, and payees that net to 0 or less are left out. `count` is the number of payments out.
 * `categoryName` is the category with the most money out, but only when it covers at least half of the payee's
 * payments (uncategorised ones included); otherwise null, so one small categorised payment does not label a
 * payee whose money mostly went elsewhere.
 */
export function payeeReport(db: Db, from: string, to: string, limit: number): PayeeReport {
  validateRange(from, to);
  const max = Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.trunc(limit))) : 20;
  // One row per category line; `count` counts transactions (a split payment is one payment).
  const rows = all<{ id: number; payee: string; amount: number; category_name: string | null }>(
    db,
    `SELECT t.id, COALESCE(NULLIF(TRIM(t.payee), ''), NULLIF(TRIM(t.merchant_key), ''), NULLIF(TRIM(t.counterparty_name), ''),
                     NULLIF(TRIM(t.description), ''), 'Onbekend') AS payee,
            t.amount_cents AS amount, c.name AS category_name
       ${REPORT_FROM} AND t.booking_date >= ? AND t.booking_date <= ? AND (g.kind IS NULL OR g.kind != 'income')`,
    from, to,
  );

  interface Acc { names: Map<string, number>; cents: number; out: number; paid: Set<number>; cats: Map<string, number> }
  const groups = new Map<string, Acc>();
  for (const r of rows) {
    const key = r.payee.toLocaleLowerCase('nl');
    let g = groups.get(key);
    if (!g) {
      g = { names: new Map(), cents: 0, out: 0, paid: new Set(), cats: new Map() };
      groups.set(key, g);
    }
    const spent = -Number(r.amount);
    g.cents += spent;
    if (spent > 0) {
      g.out += spent;
      if (!g.paid.has(r.id)) {
        g.paid.add(r.id);
        g.names.set(r.payee, (g.names.get(r.payee) ?? 0) + 1);
      }
      if (r.category_name) g.cats.set(r.category_name, (g.cats.get(r.category_name) ?? 0) + spent);
    }
  }

  const out: PayeeReport['rows'] = [];
  for (const g of groups.values()) {
    if (g.cents <= 0 || g.paid.size === 0) continue;
    const category = argmax(g.cats);
    const dominant = category !== null && g.cats.get(category)! * 2 >= g.out;
    out.push({ payee: argmax(g.names)!, cents: g.cents, count: g.paid.size, categoryName: dominant ? category : null });
  }
  out.sort((a, b) => b.cents - a.cents || a.payee.localeCompare(b.payee, 'nl'));
  return { rows: out.slice(0, max) };
}

// ---------- recurring ----------

/** Detected recurring payments. monthlyTotalCents = signed sum of the monthly equivalents of the costs (negative items). */
export function recurringReport(db: Db, today: string): RecurringReport {
  const items = detectRecurring(db, today);
  const monthlyTotalCents = items.filter((i) => i.monthlyEquivalentCents < 0).reduce((s, i) => s + i.monthlyEquivalentCents, 0);
  return { items, monthlyTotalCents };
}

// ---------- dashboard ----------

export interface DashboardConfig { enableBankingConfigured?: boolean }

/** `config` is either the explicit option or the server Config (app id set and key file present). */
export function dashboard(db: Db, today: string, config?: DashboardConfig | Config): DashboardResponse {
  const currentMonth = monthOf(today);

  // Net worth: daily series for the last 365 days (or since the first data point), plus the reference dates
  // for the 30-day and year-to-date change, all computed in one pass per account.
  const firstData = firstNetWorthDate(db);
  let seriesFrom = addDays(today, -364);
  if (firstData === null || firstData >= today) seriesFrom = today;
  else if (firstData > seriesFrom) seriesFrom = firstData;
  const seriesDates: string[] = [];
  for (let d = seriesFrom; d <= today; d = addDays(d, 1)) seriesDates.push(d);
  const d30 = addDays(today, -30);
  const lastYearEnd = `${Number(today.slice(0, 4)) - 1}-12-31`;
  const allDates = [...new Set([...seriesDates, d30, lastYearEnd])].sort();
  const nw = netWorthAt(db, allDates);
  const pointAt = new Map(nw.points.map((p) => [p.date, p]));
  const now = pointAt.get(today)!;
  const inSeries = new Set(seriesDates);
  const netWorthSeries = nw.points
    .filter((p) => inSeries.has(p.date))
    .map(({ date, totalCents, assetsCents, liabilitiesCents, byType }) => ({ date, totalCents, assetsCents, liabilitiesCents, byType }));

  // Months: 6 complete + current, and the expense average of the last 3 complete months.
  const lastMonths = monthlyTotals(db, 7, today).months;
  const cur = lastMonths[lastMonths.length - 1];
  const isComplete = completeMonths(db, today);
  const reference = lastMonths.slice(-4, -1).filter((m) => isComplete(m.month));
  // Like-for-like: compare month-to-date with the same span of days (1st..today's day) of the reference months.
  const dayOfMonth = today.slice(8, 10);
  const sameSpan = (month: string) => {
    const end = `${month}-${dayOfMonth}`;
    const last = lastDayOfMonth(month);
    return categoryReport(db, firstDayOfMonth(month), end < last ? end : last, 'expense', today).totalCents;
  };
  const avgExpense = reference.length > 0 ? average(reference.map((m) => sameSpan(m.month))) : 0;

  const spending = categoryReport(db, firstDayOfMonth(currentMonth), lastDayOfMonth(currentMonth), 'expense', today);
  const spendingByCategory: CategoryAmount[] = spending.rows
    .map(({ categoryId, name, color, groupName, cents, count }) => ({ categoryId, name, color, groupName, cents, count }));

  const recentTransactions: Transaction[] = attachSplits(db, all(db, `${TX_SELECT} ORDER BY t.booking_date DESC, t.id DESC LIMIT 8`).map(rowToTransaction));

  const uncategorizedCount = countUncategorized(db, today);

  const accounts = listAccountSummaries(db, today).filter((a) => !a.isArchived);
  const alerts = buildAlerts(db, today, {
    accounts,
    uncategorizedCount,
    enableBankingConfigured: enableBankingConfigured(config),
  });

  return {
    asOf: today,
    netWorth: {
      totalCents: now.totalCents,
      assetsCents: now.assetsCents,
      liabilitiesCents: now.liabilitiesCents,
      change30dCents: now.totalCents - pointAt.get(d30)!.totalCents,
      changeYtdCents: now.totalCents - pointAt.get(lastYearEnd)!.totalCents,
      byType: ACCOUNT_TYPE_ORDER.filter((t) => now.byType[t] !== undefined).map((type) => ({ type, cents: now.byType[type]! })),
      firstDataDate: firstData,
    },
    netWorthSeries,
    currentMonth: {
      ...cur,
      savingsRate: cur.incomeCents > 0 ? Math.round((cur.netCents / cur.incomeCents) * 10_000) / 10_000 : null,
      // Percent (x100) with one decimal, like the other *Pct fields.
      expenseVsAvgPct: avgExpense > 0 ? Math.round(((cur.expenseCents - avgExpense) / avgExpense) * 1000) / 10 : null,
    },
    lastMonths,
    spendingByCategory,
    recentTransactions,
    uncategorizedCount,
    accounts,
    alerts,
    pace: spendingPace(db, today, isComplete),
  };
}

// ---------- pace (Overzicht month card) ----------

/**
 * Cumulative spending per day of the current month (up to today) and of the whole previous month, classified
 * like monthTotals: per category the rows of the month so far are netted (a refund lowers that category's
 * spending, never below 0) and uncategorised rows count by sign. So the value at today equals the month-to-date
 * expense of categoryReport(1st, today), and the previous month's last value equals its monthly expense.
 * A booked row dated after today (a value date in the future) is not in `current`, while the month totals
 * (dashboard.currentMonth) cover the whole month and do include it.
 * `previous` is null when the transaction history does not cover the previous month.
 */
export function spendingPace(db: Db, today: string, isComplete: (month: string) => boolean = completeMonths(db, today)): DashboardPace {
  const month = monthOf(today);
  const previousMonth = addMonths(month, -1);
  const rows = all<{ date: string; category_id: number | null; pos: number; neg: number }>(
    db,
    `SELECT t.booking_date AS date, t.category_id,
            COALESCE(SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents END), 0) AS pos,
            COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN t.amount_cents END), 0) AS neg
       ${REPORT_FROM} AND t.booking_date >= ? AND t.booking_date <= ?
      GROUP BY t.booking_date, t.category_id`,
    firstDayOfMonth(previousMonth), today,
  );
  const lastOfMonth = lastDayOfMonth(month);
  const lastOfPrevious = lastDayOfMonth(previousMonth);

  // Largest income of the month, per transaction: the sum of its lines with money in that are uncategorised or
  // in an income category. Like every aggregation by category this reads tx_lines (docs/SPLITS.md rule 1): a
  // split parent has no category of its own, so a refund split over expense categories is not income (it lowers
  // that spending instead, like an unsplit refund), and a split salary counts for its income lines only.
  const incomeWhere = `${REPORT_FROM} AND t.amount_cents > 0 AND (t.category_id IS NULL OR g.kind = 'income')
       AND t.booking_date >= ? AND t.booking_date <= ?`;
  const top = get<{ payee: string | null; counterparty_name: string | null; description: string | null; booking_date: string; cents: number }>(
    db,
    `SELECT t.payee, t.counterparty_name, t.description, t.booking_date, SUM(t.amount_cents) AS cents ${incomeWhere}
      GROUP BY t.id ORDER BY cents DESC, t.booking_date DESC, t.id DESC LIMIT 1`,
    firstDayOfMonth(month), lastOfMonth,
  );
  const incomeCount = top
    ? Number(get<{ n: number }>(db, `SELECT COUNT(DISTINCT t.id) AS n ${incomeWhere}`, firstDayOfMonth(month), lastOfMonth)?.n ?? 0)
    : 0;

  return {
    month,
    daysInMonth: Number(lastOfMonth.slice(8, 10)),
    current: cumulativeExpense(rows, month, Number(today.slice(8, 10))),
    previousMonth,
    previous: isComplete(previousMonth) ? cumulativeExpense(rows, previousMonth, Number(lastOfPrevious.slice(8, 10))) : null,
    topIncome: top
      ? {
        payee: top.payee || top.counterparty_name || top.description || '',
        date: top.booking_date,
        cents: Number(top.cents),
        count: incomeCount,
      }
      : null,
  };
}

/** Running month-to-date expense at the end of day 1 … `days` of `month` (rows grouped per date and category). */
function cumulativeExpense(rows: Array<{ date: string; category_id: number | null; pos: number; neg: number }>, month: string, days: number): number[] {
  const byDay: Array<typeof rows> = Array.from({ length: days }, () => []);
  for (const r of rows) {
    if (!r.date.startsWith(`${month}-`)) continue;
    const d = Number(r.date.slice(8, 10));
    if (d >= 1 && d <= days) byDay[d - 1].push(r);
  }
  const net = new Map<number, number>();
  let total = 0;
  return byDay.map((list) => {
    for (const r of list) {
      if (r.category_id === null) {
        total += -Number(r.neg); // uncategorised: money out is expense, money in is income
        continue;
      }
      const before = net.get(r.category_id) ?? 0;
      const after = before + Number(r.pos) + Number(r.neg);
      net.set(r.category_id, after);
      total += Math.max(0, -after) - Math.max(0, -before);
    }
    return total;
  });
}

/**
 * Non-transfer transactions (booked or pending) without a category in the last 90 days: unsplit rows without a
 * category, and split rows with a line without one (counted once). Investment accounts are skipped: their
 * portfolio movements are never categorised. Same definition as the transaction filter `uncategorized`.
 */
export function countUncategorized(db: Db, today: string): number {
  return Number(get<{ n: number }>(
    db,
    `SELECT COUNT(DISTINCT t.id) AS n FROM tx_lines t JOIN accounts a ON a.id = t.account_id
      WHERE t.category_id IS NULL AND t.is_transfer = 0 AND a.type != 'investment'
        AND t.booking_date >= ? AND t.booking_date <= ?`,
    addDays(today, -90), today,
  )?.n ?? 0);
}

/** Oldest snapshot or booked transaction of a net-worth account. */
function firstNetWorthDate(db: Db): string | null {
  const included = netWorthAccountSql(db);
  const r = get<{ d: string | null }>(
    db,
    `SELECT MIN(d) AS d FROM (
       SELECT MIN(t.booking_date) AS d FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE ${included} AND t.status = 'booked'
       UNION ALL
       SELECT MIN(s.date) FROM balance_snapshots s JOIN accounts a ON a.id = s.account_id
        WHERE ${included})`,
  );
  return r?.d ?? null;
}

function enableBankingConfigured(config: DashboardConfig | Config | undefined): boolean {
  if (!config) return false;
  if ('enableBankingConfigured' in config) return config.enableBankingConfigured === true;
  if ('enableBanking' in config && config.enableBanking) {
    return !!config.enableBanking.appId && existsSync(config.enableBanking.keyPath);
  }
  return false;
}

// ---------- helpers ----------

function validateRange(from: string, to: string): void {
  if (!isValidDate(from) || !isValidDate(to)) throw new HttpError(400, 'Ongeldige datum (verwacht JJJJ-MM-DD)');
  if (from > to) throw new HttpError(400, 'De begindatum ligt na de einddatum');
}

function average(xs: number[]): number {
  return xs.length === 0 ? 0 : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
}

function argmax(m: Map<string, number>): string | null {
  let best: string | null = null;
  let bestV = -Infinity;
  for (const [k, v] of m) if (v > bestV) { best = k; bestV = v; }
  return best;
}
