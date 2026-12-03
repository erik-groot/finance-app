// Age of money (Leeftijd van je geld, docs/BUDGET.md §9).
//
// FIFO over the budget *cash* accounts (checking, savings, cash), pooled:
//   - Buckets: positive non-neutral rows (income, refunds, uncategorised inflows, transfers in from tracking
//     accounts), in date order, plus the opening balance of the cash accounts as one bucket on the first day of
//     the start month. Transfers in from other budget accounts (cash or card) are not buckets.
//   - Outflows: negative non-neutral rows (spending, transfers to tracking accounts) and credit card payments
//     (a transfer from a cash account to a budget credit card). Transfers between cash accounts are skipped,
//     and card purchases never appear (the card is not a cash account).
//   - An outflow consumes the oldest buckets first; its age is the amount-weighted average of the days since
//     each bucket slice it used. Spending beyond all buckets (overdraft) has age 0 and is repaid by the next
//     inflow before that inflow becomes a bucket.
//   - Same-day order: inflows first, then outflows, each by id.
//   - Balance adjustments (docs/BUDGET.md §2: later snapshot corrections, mirrored savings legs) are ignored:
//     they are not rows on a cash account, so they neither add a bucket nor consume one. Only the opening
//     bucket uses balanceOn (on the day before the start month).
// Age of money = round(mean age of the last 10 outflows up to `asOf`); null with fewer than 10 outflows.
import { addDays, daysBetween, firstDayOfMonth } from '../../shared/dates.ts';
import { all, type Db } from '../db/db.ts';
import { balanceOn } from '../ledger/balances.ts';

const CASH_TYPES = new Set(['checking', 'savings', 'cash']);
const WINDOW = 10;

export function ageOfMoney(db: Db, asOf: string, startMonth: string | null): number | null {
  const accounts = all<{ id: number; type: string; on_budget: number }>(db, 'SELECT id, type, on_budget FROM accounts');
  const budget = new Set<number>();
  const cash: number[] = [];
  const cards = new Set<number>();
  for (const a of accounts) {
    if (Number(a.on_budget) !== 1) continue;
    budget.add(a.id);
    if (CASH_TYPES.has(a.type)) cash.push(a.id);
    else if (a.type === 'credit_card') cards.add(a.id);
  }
  if (cash.length === 0) return null;

  const from = startMonth ? firstDayOfMonth(startMonth) : null;
  if (from !== null && asOf < from) return null;

  const rows = all<{ id: number; booking_date: string; amount_cents: number; is_transfer: number; transfer_account_id: number | null }>(
    db,
    `SELECT t.id, t.booking_date, t.amount_cents, t.is_transfer, t.transfer_account_id
       FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE a.on_budget = 1 AND a.type IN ('checking', 'savings', 'cash')
        AND t.status = 'booked' AND t.amount_cents != 0 AND t.booking_date <= ? AND t.booking_date >= ?
      ORDER BY t.booking_date, CASE WHEN t.amount_cents > 0 THEN 0 ELSE 1 END, t.id`,
    asOf, from ?? '0000-00-00',
  );

  const buckets: Array<{ date: string; left: number }> = [];
  let head = 0;
  let deficit = 0;
  const ages: number[] = [];

  const addBucket = (date: string, cents: number) => {
    let amount = cents;
    if (deficit > 0) {
      const repay = Math.min(deficit, amount);
      deficit -= repay;
      amount -= repay;
    }
    if (amount > 0) buckets.push({ date, left: amount });
  };

  if (from !== null) {
    const dayBefore = addDays(from, -1);
    let opening = 0;
    for (const id of cash) opening += balanceOn(db, id, dayBefore).cents;
    if (opening > 0) buckets.push({ date: from, left: opening });
    else deficit = -opening;
  }

  for (const r of rows) {
    const cents = Number(r.amount_cents);
    const neutral = Number(r.is_transfer) === 1 && r.transfer_account_id !== null && budget.has(r.transfer_account_id);
    if (cents > 0) {
      if (!neutral) addBucket(r.booking_date, cents);
      continue;
    }
    const isCardPayment = neutral && cards.has(r.transfer_account_id as number);
    if (neutral && !isCardPayment) continue;
    const amount = -cents;
    let remaining = amount;
    let weighted = 0;
    while (remaining > 0 && head < buckets.length) {
      const b = buckets[head];
      const take = Math.min(b.left, remaining);
      weighted += take * Math.max(0, daysBetween(b.date, r.booking_date));
      b.left -= take;
      remaining -= take;
      if (b.left === 0) head++;
    }
    if (remaining > 0) deficit += remaining;
    ages.push(weighted / amount);
  }

  if (ages.length < WINDOW) return null;
  const last = ages.slice(-WINDOW);
  return Math.round(last.reduce((s, a) => s + a, 0) / WINDOW);
}
