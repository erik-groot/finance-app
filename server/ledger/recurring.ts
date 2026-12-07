// Recurring payment detection (subscriptions, fixed costs, salary).
//
// Booked, non-transfer rows are grouped by the strongest identifier (SEPA creditor id, else counterparty
// IBAN, else normalised merchant key) and by direction. Same-day rows within a group are merged. A group is
// recurring when:
//   - the median interval between occurrences matches a cadence (weekly 6-8, monthly 27-35, quarterly 85-95,
//     yearly 350-380 days) and at least 60% of the intervals fall inside that range;
//   - it has at least 3 occurrences (2 for yearly);
//   - amounts are stable: coefficient of variation < 0.25, or at least 75% of occurrences have the same amount;
//   - it has not stopped: the last occurrence is at most 2 cadence lengths ago.
// Weekly / monthly / quarterly use the last 15 months. Yearly uses 25 months, because a renewal from last
// year is otherwise usually outside the window.
//
// Rows come from the tx_lines view (docs/SPLITS.md rule 1): the lines of a split transaction share its date and
// direction, so they merge back into one occurrence of the full amount; the category shown is the one of the
// largest line of the newest occurrence.
import type { RecurringItem } from '../../shared/types.ts';
import { addDays, addMonths, daysBetween, lastDayOfMonth, monthOf } from '../../shared/dates.ts';
import { all, type Db } from '../db/db.ts';

export type Cadence = RecurringItem['cadence'];

interface CadenceSpec {
  cadence: Cadence;
  min: number;
  max: number;
  minOccurrences: number;
  days: number;            // nominal length, for the "stopped" check
  perMonth: number;        // occurrences per month, for the monthly equivalent
  months: number;          // calendar step for the next expected date (0 = use days)
}

const CADENCES: readonly CadenceSpec[] = [
  { cadence: 'weekly', min: 6, max: 8, minOccurrences: 3, days: 7, perMonth: 52 / 12, months: 0 },
  { cadence: 'monthly', min: 27, max: 35, minOccurrences: 3, days: 30.44, perMonth: 1, months: 1 },
  { cadence: 'quarterly', min: 85, max: 95, minOccurrences: 3, days: 91.31, perMonth: 1 / 3, months: 3 },
  { cadence: 'yearly', min: 350, max: 380, minOccurrences: 2, days: 365.25, perMonth: 1 / 12, months: 12 },
];

const SHORT_WINDOW_DAYS = 457; // ~15 months
const LONG_WINDOW_DAYS = 761;  // ~25 months
const MAX_CV = 0.25;
const MIN_MODE_SHARE = 0.75;
const MIN_INTERVAL_SHARE = 0.6;

interface Row {
  date: string;
  amount: number;
  /** The whole transaction's amount (= amount for unsplit rows): decides the direction. */
  tx_amount: number;
  creditor_id: string | null;
  counterparty_iban: string | null;
  merchant_key: string | null;
  payee: string | null;
  counterparty_name: string | null;
  description: string | null;
  category_name: string | null;
}

interface Occurrence { date: string; amount: number }

interface Group {
  key: string;
  occurrences: Occurrence[];   // merged per date, ascending
  payee: string;               // from the newest row
  categoryName: string | null; // newest non-null category
}

export function detectRecurring(db: Db, today: string): RecurringItem[] {
  const ownIbans = new Set(
    all<{ iban: string }>(db, 'SELECT iban FROM accounts WHERE iban IS NOT NULL').map((r) => r.iban.toUpperCase()),
  );
  const rows = all<Row>(
    db,
    `SELECT t.booking_date AS date, t.amount_cents AS amount, t.transaction_amount_cents AS tx_amount, t.creditor_id,
            t.counterparty_iban, t.merchant_key, t.payee, t.counterparty_name, t.description, c.name AS category_name
       FROM tx_lines t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN category_groups g ON g.id = c.group_id
      WHERE t.status = 'booked' AND t.is_transfer = 0 AND a.type != 'investment'
        AND (g.kind IS NULL OR g.kind != 'transfer')
        AND t.amount_cents != 0
        AND t.booking_date >= ? AND t.booking_date <= ?
      ORDER BY t.booking_date, t.id, abs(t.amount_cents), t.split_id`,
    addDays(today, -LONG_WINDOW_DAYS), today,
  );

  const groups = groupRows(rows, ownIbans);
  const shortStart = addDays(today, -SHORT_WINDOW_DAYS);
  const items: RecurringItem[] = [];

  for (const g of groups.values()) {
    const recent = g.occurrences.filter((o) => o.date >= shortStart);
    const spec = matchCadence(recent, CADENCES.filter((c) => c.cadence !== 'yearly'))
      ?? matchCadence(g.occurrences, CADENCES.filter((c) => c.cadence === 'yearly'));
    if (!spec) continue;
    const occ = spec.cadence === 'yearly' ? g.occurrences : recent;
    const last = occ[occ.length - 1];
    if (daysBetween(last.date, today) > 2 * spec.days) continue; // stopped / cancelled

    const amounts = occ.map((o) => o.amount);
    const current = currentAmount(amounts);
    items.push({
      key: g.key,
      payee: g.payee,
      categoryName: g.categoryName,
      cadence: spec.cadence,
      averageCents: Math.round(mean(amounts)),
      // The amount every screen shows for one charge: the mean lags behind after a price change.
      currentCents: Math.round(current),
      lastDate: last.date,
      nextExpectedDate: nextDate(last.date, spec),
      occurrences: occ.length,
      monthlyEquivalentCents: Math.round(current * spec.perMonth),
      priceChangePct: priceChangePct(amounts),
    });
  }

  items.sort((a, b) => Math.abs(b.monthlyEquivalentCents) - Math.abs(a.monthlyEquivalentCents) || a.payee.localeCompare(b.payee));
  return items;
}

function groupRows(rows: Row[], ownIbans: Set<string>): Map<string, Group> {
  const groups = new Map<string, Group & { byDate: Map<string, Occurrence> }>();
  for (const r of rows) {
    const id = identify(r, ownIbans);
    if (!id) continue;
    const gk = `${id.kind}:${id.value}:${Number(r.tx_amount) < 0 ? '-' : '+'}`;
    let g = groups.get(gk);
    if (!g) {
      g = { key: id.value, occurrences: [], payee: '', categoryName: null, byDate: new Map() };
      groups.set(gk, g);
    }
    const o = g.byDate.get(r.date);
    if (o) o.amount += r.amount;
    else {
      const occ = { date: r.date, amount: r.amount };
      g.byDate.set(r.date, occ);
      g.occurrences.push(occ); // rows are date-ordered, so occurrences stay sorted
    }
    // Rows arrive oldest first: the newest row wins for display fields.
    g.payee = displayName(r) || g.payee;
    if (r.category_name) g.categoryName = r.category_name;
  }
  return groups;
}

function identify(r: Row, ownIbans: Set<string>): { kind: string; value: string } | null {
  const creditor = r.creditor_id?.trim();
  if (creditor) return { kind: 'c', value: creditor.toUpperCase() };
  const iban = r.counterparty_iban?.replace(/\s+/g, '').toUpperCase();
  if (iban) return ownIbans.has(iban) ? null : { kind: 'i', value: iban };
  const mk = r.merchant_key?.trim();
  if (mk) return { kind: 'm', value: mk };
  return null;
}

function displayName(r: Row): string {
  return (r.payee || r.counterparty_name || r.merchant_key || r.description || '').trim();
}

function matchCadence(occ: Occurrence[], specs: readonly CadenceSpec[]): CadenceSpec | null {
  if (occ.length < 2) return null;
  const intervals: number[] = [];
  for (let i = 1; i < occ.length; i++) intervals.push(daysBetween(occ[i - 1].date, occ[i].date));
  const med = median(intervals);
  const spec = specs.find((s) => med >= s.min && med <= s.max);
  if (!spec || occ.length < spec.minOccurrences) return null;
  const inRange = intervals.filter((d) => d >= spec.min && d <= spec.max).length;
  if (inRange < Math.ceil(intervals.length * MIN_INTERVAL_SHARE)) return null;
  return isStable(occ.map((o) => o.amount)) ? spec : null;
}

/** CV below the limit, or one fixed amount for most occurrences. */
export function isStable(amounts: number[]): boolean {
  const m = mean(amounts);
  if (m === 0) return false;
  const variance = amounts.reduce((acc, a) => acc + (a - m) ** 2, 0) / amounts.length;
  if (Math.sqrt(variance) / Math.abs(m) < MAX_CV) return true;
  const counts = new Map<number, number>();
  for (const a of amounts) counts.set(a, (counts.get(a) ?? 0) + 1);
  return Math.max(...counts.values()) / amounts.length >= MIN_MODE_SHARE;
}

/**
 * Best guess of the amount going forward: the last amount when the price looks fixed (last two equal, or the
 * previous ones constant, i.e. a price change just happened); otherwise the mean of the last three.
 */
export function currentAmount(amounts: number[]): number {
  const n = amounts.length;
  const last = amounts[n - 1];
  if (n === 1) return last;
  if (Math.abs(last - amounts[n - 2]) <= Math.abs(last) * 0.01) return last;
  const before = amounts.slice(Math.max(0, n - 4), n - 1);
  if (before.every((a) => a === before[0])) return last;
  return mean(amounts.slice(-3));
}

/**
 * Change of the last amount versus the previous, different amount within the window, in percent with one
 * decimal (positive = more money moves, e.g. a subscription got more expensive). Null when the amount never
 * changed. Comparing with the previous *different* amount keeps a price increase visible after the second
 * payment at the new price, instead of only for one period.
 */
export function priceChangePct(amounts: number[]): number | null {
  const last = amounts[amounts.length - 1];
  for (let i = amounts.length - 2; i >= 0; i--) {
    const prev = amounts[i];
    if (prev === last) continue;
    if (prev === 0) return null;
    return Math.round(((Math.abs(last) - Math.abs(prev)) / Math.abs(prev)) * 1000) / 10;
  }
  return null;
}

function nextDate(last: string, spec: CadenceSpec): string {
  if (spec.months === 0) return addDays(last, spec.days);
  const month = addMonths(monthOf(last), spec.months);
  const end = lastDayOfMonth(month);
  const day = `${month}-${last.slice(8, 10)}`;
  return day > end ? end : day;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
