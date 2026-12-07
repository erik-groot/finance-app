// Account balances on arbitrary dates, computed from balance snapshots + booked transactions.
//
// Algorithm (per account):
//   - Snapshots are end-of-day balances. On one date the source priority is manual > bank > csv > computed.
//   - Balance(D) = anchor snapshot + Σ flows in (anchor date, D]. The anchor is the nearest snapshot at or
//     before D; without one it is the first (nearest later) snapshot, and the same formula subtracts the flows
//     in between. With no snapshots at all the balance is the running sum of flows up to D.
//     Using prefix sums P(d) = Σ flows with date <= d, every case is: snapshot + P(D) - P(snapshot date).
//   - Flows are booked transactions only (pending rows never move a balance).
//   - Savings: Rabobank savings accounts are not in PSD2, so flows also include the mirrored legs of transfers
//     seen on other accounts (transfer_account_id = this account, or counterparty IBAN = this IBAN, sign
//     inverted), but only those dated after the savings account's own newest transaction and not already
//     linked to an own row via transfer_pair_id: own rows already contain those transfers, so this avoids
//     double counting. Points that used mirrored rows are `estimated`.
//   - Investment accounts: snapshots only (manual / computed from prices), carried forward; 0 before the first.
import type { AccountType, SnapshotSource } from '../../shared/types.ts';
import { all, get, type Db } from '../db/db.ts';

export interface BalancePoint {
  cents: number;
  /** Snapshot source when the balance is exactly a snapshot; 'derived' when transactions moved it. */
  source: SnapshotSource | 'derived';
  /** True when mirrored transfers from other accounts contributed (savings roll-forward). */
  estimated: boolean;
  /** Newest data point (snapshot, own or mirrored transaction) on or before the date; null = none. */
  asOf: string | null;
}

/** Same-date snapshot precedence: lower wins. */
export const SNAPSHOT_PRIORITY: Record<SnapshotSource, number> = { manual: 0, bank: 1, csv: 2, computed: 3 };
export const SNAPSHOT_PRIORITY_SQL = `CASE source WHEN 'manual' THEN 0 WHEN 'bank' THEN 1 WHEN 'csv' THEN 2 ELSE 3 END`;

interface Snap { date: string; cents: number; source: SnapshotSource }
/** Daily flow: net amount plus how many own / mirrored rows it contains. */
interface Flow { date: string; sum: number; own: number; mirrored: number }
interface Prefix { sum: number; own: number; mirrored: number; lastDate: string | null }

const EMPTY: BalancePoint = { cents: 0, source: 'derived', estimated: false, asOf: null };

export function balanceOn(db: Db, accountId: number, date: string): BalancePoint {
  return balancePoints(db, accountId, [date])[0];
}

/** Balances (cents) aligned with `dates`. Dates may be in any order; one pass over the data. */
export function balanceSeries(db: Db, accountId: number, dates: string[]): number[] {
  return balancePoints(db, accountId, dates).map((p) => p.cents);
}

/** Like balanceSeries, with source / estimated / asOf per date. */
export function balancePoints(db: Db, accountId: number, dates: string[]): BalancePoint[] {
  if (dates.length === 0) return [];
  const acct = get<{ type: AccountType; iban: string | null }>(db, 'SELECT type, iban FROM accounts WHERE id = ?', accountId);
  if (!acct) return dates.map(() => ({ ...EMPTY }));

  const snaps = loadSnapshots(db, accountId);
  const order = sortedOrder(dates);
  const out: BalancePoint[] = new Array(dates.length);

  if (acct.type === 'investment') {
    let si = -1;
    for (const idx of order) {
      const d = dates[idx];
      while (si + 1 < snaps.length && snaps[si + 1].date <= d) si++;
      out[idx] = si < 0
        ? { ...EMPTY }
        : { cents: snaps[si].cents, source: snaps[si].source, estimated: false, asOf: snaps[si].date };
    }
    return out;
  }

  const flows = loadFlows(db, accountId, acct.type === 'savings', acct.iban);

  // Prefix values at each snapshot date (snapshots are sorted, so one walker suffices).
  const atSnapshot = prefixWalker(flows);
  const snapPrefix = snaps.map((s) => atSnapshot(s.date));

  const atDate = prefixWalker(flows);
  let si = -1; // index of the last snapshot with date <= d
  for (const idx of order) {
    const d = dates[idx];
    while (si + 1 < snaps.length && snaps[si + 1].date <= d) si++;
    const p = atDate(d);

    if (snaps.length === 0) {
      // Card exports have no balance column and start mid-cycle: without a snapshot the opening debt is unknown.
      out[idx] = { cents: p.sum, source: 'derived', estimated: p.mirrored > 0 || acct.type === 'credit_card', asOf: p.lastDate };
    } else if (si >= 0) {
      const s = snaps[si];
      const sp = snapPrefix[si];
      const estimated = p.mirrored > sp.mirrored;
      const moved = estimated || p.own > sp.own;
      out[idx] = {
        cents: s.cents + p.sum - sp.sum,
        source: moved ? 'derived' : s.source,
        estimated,
        asOf: p.lastDate !== null && p.lastDate > s.date ? p.lastDate : s.date,
      };
    } else {
      // Before the first snapshot: walk back from it.
      const s = snaps[0];
      const sp = snapPrefix[0];
      out[idx] = { cents: s.cents - (sp.sum - p.sum), source: 'derived', estimated: sp.mirrored > p.mirrored, asOf: p.lastDate };
    }
  }
  return out;
}

/** The oldest snapshot of an account (the highest-priority source on that date), or null without snapshots. */
export function firstSnapshot(db: Db, accountId: number): { date: string; cents: number } | null {
  const r = get<{ date: string; balance_cents: number }>(
    db,
    `SELECT date, balance_cents FROM balance_snapshots WHERE account_id = ? ORDER BY date, ${SNAPSHOT_PRIORITY_SQL} LIMIT 1`,
    accountId,
  );
  return r ? { date: r.date, cents: Number(r.balance_cents) } : null;
}

/** One snapshot per date, highest-priority source wins. Sorted by date ascending. */
function loadSnapshots(db: Db, accountId: number): Snap[] {
  const rows = all<{ date: string; balance_cents: number; source: SnapshotSource }>(
    db,
    `SELECT date, balance_cents, source FROM balance_snapshots WHERE account_id = ? ORDER BY date, ${SNAPSHOT_PRIORITY_SQL}`,
    accountId,
  );
  const out: Snap[] = [];
  for (const r of rows) {
    if (out.length > 0 && out[out.length - 1].date === r.date) continue;
    out.push({ date: r.date, cents: Number(r.balance_cents), source: r.source });
  }
  return out;
}

/** Daily booked flows of the account, plus mirrored transfer legs for savings accounts. Sorted by date. */
function loadFlows(db: Db, accountId: number, savings: boolean, iban: string | null): Flow[] {
  const own = all<{ d: string; s: number; n: number }>(
    db,
    `SELECT booking_date AS d, SUM(amount_cents) AS s, COUNT(*) AS n
       FROM transactions WHERE account_id = ? AND status = 'booked'
      GROUP BY booking_date ORDER BY booking_date`,
    accountId,
  );
  const ownFlows: Flow[] = own.map((r) => ({ date: r.d, sum: Number(r.s), own: Number(r.n), mirrored: 0 }));
  if (!savings) return ownFlows;

  const lastOwn = own.length > 0 ? own[own.length - 1].d : '';
  // A mirrored leg whose own twin is already linked (transfer_pair_id, either direction) is skipped even when
  // the two legs carry different booking dates (e.g. checking books on the 1st, savings on the 31st).
  const mirrored = all<{ d: string; s: number; n: number }>(
    db,
    `SELECT t.booking_date AS d, -SUM(t.amount_cents) AS s, COUNT(*) AS n
       FROM transactions t
      WHERE t.account_id != ? AND t.status = 'booked' AND t.booking_date > ?
        AND (t.transfer_account_id = ? OR (? IS NOT NULL AND t.counterparty_iban = ?))
        AND NOT EXISTS (SELECT 1 FROM transactions o
                         WHERE o.account_id = ? AND (o.id = t.transfer_pair_id OR o.transfer_pair_id = t.id))
      GROUP BY t.booking_date ORDER BY t.booking_date`,
    accountId, lastOwn, accountId, iban, iban, accountId,
  );
  if (mirrored.length === 0) return ownFlows;
  // All mirrored dates are after the last own date, so concatenation keeps the order.
  return ownFlows.concat(mirrored.map((r) => ({ date: r.d, sum: Number(r.s), own: 0, mirrored: Number(r.n) })));
}

/** Returns a function giving prefix totals up to and including a date. Call with non-decreasing dates. */
function prefixWalker(flows: Flow[]): (date: string) => Prefix {
  let i = 0;
  let sum = 0;
  let own = 0;
  let mirrored = 0;
  let lastDate: string | null = null;
  return (date: string) => {
    while (i < flows.length && flows[i].date <= date) {
      const f = flows[i++];
      sum += f.sum;
      own += f.own;
      mirrored += f.mirrored;
      lastDate = f.date;
    }
    return { sum, own, mirrored, lastDate };
  };
}

/** Indices of `dates` in ascending date order (stable). */
function sortedOrder(dates: string[]): number[] {
  const idx = dates.map((_, i) => i);
  for (let i = 1; i < dates.length; i++) {
    if (dates[i] < dates[i - 1]) {
      idx.sort((a, b) => (dates[a] < dates[b] ? -1 : dates[a] > dates[b] ? 1 : a - b));
      break;
    }
  }
  return idx;
}
