// Target suggestions (docs/BUDGET.md §11) for visible expense categories without a target:
//   - a group named '…Spaarpotjes…' gets no suggestion;
//   - a group name containing 'Jaarlijks' -> yearly need: the total spent over the last 12 complete months (or the
//     total assigned when nothing was spent), due on the next occurrence of the date of the largest outflow (or the
//     end of the month with the most assigned);
//   - otherwise a monthly set-aside need: the median assigned over the last 6 complete months, falling back to the
//     average spent; a due day in the name ('Netflix (27e)') becomes the target's day.
// Amounts are rounded up to whole euros; only suggestions above 0 are returned.
import type { TargetInput, TargetSuggestion } from '../../shared/types.ts';
import { addMonths, firstDayOfMonth, lastDayOfMonth, monthOf, monthRange } from '../../shared/dates.ts';
import { all, type Db } from '../db/db.ts';
import { dayInMonth, formatEuro, MONTH_NAMES_NL } from './targets.ts';

/** Day of the month from a name like 'Netflix (27e)', '📺Netflix (1ste)', 'Huur (1)'; null when absent. */
export function dueDayFromName(name: string): number | null {
  const m = name.match(/\(\s*(\d{1,2})\s*(?:e|ste|de)?\s*\)/i);
  if (!m) return null;
  const d = Number(m[1]);
  return d >= 1 && d <= 31 ? d : null;
}

const roundUpEuro = (cents: number) => Math.ceil(cents / 100) * 100;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

interface Cat { id: number; name: string; group_name: string }

export function suggestTargets(db: Db, today: string): TargetSuggestion[] {
  const current = monthOf(today);
  const last12 = monthRange(addMonths(current, -12), addMonths(current, -1));
  const last6 = last12.slice(-6);
  const from = firstDayOfMonth(last12[0]);
  const to = lastDayOfMonth(last12[last12.length - 1]);

  const cats = all<Cat>(
    db,
    `SELECT c.id, c.name, g.name AS group_name
       FROM categories c JOIN category_groups g ON g.id = c.group_id
      WHERE g.kind = 'expense' AND c.is_hidden = 0
        AND NOT EXISTS (SELECT 1 FROM category_targets t WHERE t.category_id = c.id)
      ORDER BY g.sort_order, g.name, g.id, c.sort_order, c.name, c.id`,
  );
  if (cats.length === 0) return [];

  // Net activity per category per month over the window: booked rows on budget accounts, own-account transfers
  // between budget accounts excluded (the same classification as the budget engine).
  const activity = new Map<number, Map<string, number>>();
  for (const r of all<{ cat: number; month: string; cents: number }>(
    db,
    `SELECT t.category_id AS cat, substr(t.booking_date, 1, 7) AS month, SUM(t.amount_cents) AS cents
       FROM tx_lines t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
      WHERE a.on_budget = 1 AND t.status = 'booked' AND t.category_id IS NOT NULL
        AND t.booking_date >= ? AND t.booking_date <= ?
        AND NOT (t.is_transfer = 1 AND COALESCE(ta.on_budget, 0) = 1)
      GROUP BY t.category_id, month`,
    from, to,
  )) {
    let m = activity.get(r.cat);
    if (!m) activity.set(r.cat, (m = new Map()));
    m.set(r.month, Number(r.cents));
  }
  // Largest single outflow per category in the window (for the due date of yearly targets).
  const largest = new Map<number, { date: string; cents: number }>();
  for (const r of all<{ cat: number; date: string; cents: number }>(
    db,
    `SELECT t.category_id AS cat, t.booking_date AS date, t.amount_cents AS cents
       FROM tx_lines t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
      WHERE a.on_budget = 1 AND t.status = 'booked' AND t.category_id IS NOT NULL AND t.amount_cents < 0
        AND t.booking_date >= ? AND t.booking_date <= ?
        AND NOT (t.is_transfer = 1 AND COALESCE(ta.on_budget, 0) = 1)
      ORDER BY t.amount_cents ASC, t.booking_date DESC, t.id`,
    from, to,
  )) {
    if (!largest.has(r.cat)) largest.set(r.cat, { date: r.date, cents: Number(r.cents) });
  }
  const assigned = new Map<number, Map<string, number>>();
  for (const r of all<{ cat: number; month: string; cents: number }>(
    db,
    'SELECT category_id AS cat, month, assigned_cents AS cents FROM budget_allocations WHERE month >= ? AND month <= ?',
    last12[0], last12[last12.length - 1],
  )) {
    let m = assigned.get(r.cat);
    if (!m) assigned.set(r.cat, (m = new Map()));
    m.set(r.month, Number(r.cents));
  }

  const out: TargetSuggestion[] = [];
  for (const c of cats) {
    const group = c.group_name.toLowerCase();
    if (group.includes('spaarpotjes')) continue;
    const act = activity.get(c.id) ?? new Map<string, number>();
    const asg = assigned.get(c.id) ?? new Map<string, number>();
    const spentIn = (m: string) => Math.max(0, -(act.get(m) ?? 0));

    if (group.includes('jaarlijks')) {
      const s = suggestYearly(c, last12, today, spentIn, (m) => asg.get(m) ?? 0, largest.get(c.id) ?? null);
      if (s) out.push(s);
      continue;
    }

    const day = dueDayFromName(c.name);
    const dayNote = day !== null ? `; vervaldag ${day}e uit de naam` : '';
    let amount = 0;
    let reason = '';
    const asgValues = last6.map((m) => asg.get(m) ?? 0);
    if (asgValues.some((v) => v !== 0)) {
      const med = median(asgValues);
      if (med > 0) {
        amount = roundUpEuro(med);
        reason = `Mediaan ${formatEuro(med)} per maand toegewezen (laatste 6 maanden)`;
      }
    }
    if (amount <= 0) {
      // Average spent from the first month with activity or an assignment in the window.
      const first = last6.findIndex((m) => act.has(m) || asg.has(m));
      if (first >= 0) {
        const window = last6.slice(first);
        const avg = window.reduce((s, m) => s + spentIn(m), 0) / window.length;
        if (avg > 0) {
          amount = roundUpEuro(avg);
          reason = `Gemiddeld ${formatEuro(Math.round(avg))} per maand uitgegeven (${window.length === 1 ? 'vorige maand' : `laatste ${window.length} maanden`})`;
        }
      }
    }
    if (amount <= 0) continue;
    const suggested: TargetInput = {
      type: 'need', cadence: 'monthly', behavior: 'set_aside', amountCents: amount, day, everyN: 1, dueDate: null, repeat: true,
    };
    out.push({ categoryId: c.id, categoryName: c.name, suggested, reason: reason + dayNote });
  }
  return out;
}

function suggestYearly(
  c: Cat,
  months: string[],
  today: string,
  spentIn: (m: string) => number,
  assignedIn: (m: string) => number,
  largest: { date: string; cents: number } | null,
): TargetSuggestion | null {
  const spent = months.reduce((s, m) => s + spentIn(m), 0);
  let total: number;
  let basis: string;
  let dueMonthNumber: number;
  let dueDay: number;
  if (spent > 0) {
    total = spent;
    basis = 'uitgegeven';
    // The month with the largest outflow; the day of the largest single payment in it when there is one.
    let best = months[0];
    for (const m of months) if (spentIn(m) > spentIn(best)) best = m;
    const pay = largest && monthOf(largest.date) === best ? largest.date : null;
    dueMonthNumber = Number(best.slice(5, 7));
    dueDay = pay ? Number(pay.slice(8, 10)) : 31;
  } else {
    total = months.reduce((s, m) => s + assignedIn(m), 0);
    basis = 'toegewezen';
    let best = months[0];
    for (const m of months) if (assignedIn(m) > assignedIn(best)) best = m;
    dueMonthNumber = Number(best.slice(5, 7));
    dueDay = 31;
  }
  const amount = roundUpEuro(total);
  if (amount <= 0) return null;
  // Next occurrence of that date, today included.
  let year = Number(today.slice(0, 4));
  let due = dayInMonth(`${year}-${String(dueMonthNumber).padStart(2, '0')}`, dueDay);
  if (due < today) {
    year++;
    due = dayInMonth(`${year}-${String(dueMonthNumber).padStart(2, '0')}`, dueDay);
  }
  const suggested: TargetInput = {
    type: 'need', cadence: 'yearly', behavior: 'set_aside', amountCents: amount, day: null, everyN: 12, dueDate: due, repeat: true,
  };
  const when = MONTH_NAMES_NL[dueMonthNumber - 1];
  const reason = basis === 'uitgegeven'
    ? `${formatEuro(total)} uitgegeven in de laatste 12 maanden; de grootste uitgave was in ${when}`
    : `${formatEuro(total)} toegewezen in de laatste 12 maanden; het meeste in ${when}`;
  return { categoryId: c.id, categoryName: c.name, suggested, reason };
}

