// Invariants of docs/BUDGET.md §5 on generated scenarios (seeded PRNG, synthetic data only).
// The account side and the classification are recomputed independently from the generated raw rows.
// About a quarter of the non-transfer rows are split (docs/SPLITS.md) into 2-4 lines over expense, income and
// no category, sometimes with mixed signs; the oracle classifies those per line.
// Balance corrections (§4 Saldocorrecties): balance snapshots before and after the start month (several sources
// on one day) and a savings account outside PSD2 that only moves through mirrored transfer legs. The account
// side is then an independent re-implementation of balanceOn (snapshot anchor + flows, mirrored savings legs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBudget, loadBudgetData } from '../../server/budget/engine.ts';
import { run as runSql, type Db } from '../../server/db/db.ts';
import { balanceOn } from '../../server/ledger/balances.ts';
import { setSplits } from '../../server/ledger/splits.ts';
import type { BudgetData } from '../../server/budget/types.ts';
import { addDays, addMonths, firstDayOfMonth, lastDayOfMonth, monthOf as monthOfDate, monthRange } from '../../shared/dates.ts';
import {
  account, addAssigned, budgetDb, category, group, monthOf, prng, randInt, setStart, totalAvailable, tx,
} from './helpers.ts';

const TODAY = '2026-12-17';
const START = '2026-07';
const CURRENT = '2026-12';

type SnapSource = 'manual' | 'bank' | 'csv';
interface RawSnap { accountId: number; date: string; cents: number; source: SnapSource }
const SNAP_PRIORITY: Record<SnapSource, number> = { manual: 0, bank: 1, csv: 2 };

interface RawRow {
  id: number; accountId: number; date: string; cents: number; categoryId: number | null; status: 'booked' | 'pending'; transferAccountId: number | null;
  /** Split lines (Σ = cents), or null for an unsplit row. */
  lines: Array<{ categoryId: number | null; cents: number }> | null;
}

function scenario(seed: number) {
  const rnd = prng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const cash = account(db, { name: 'Contant', type: 'cash' });
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const loan = account(db, { name: 'Hypotheek', type: 'loan' });
  const budgetAccounts = [checking, savings, cash, card];
  const tracking = [invest, loan];
  const onBudget = new Set(budgetAccounts);

  const gi = group(db, 'Inkomsten', 'income', 0);
  const g1 = group(db, 'Vaste lasten', 'expense', 1);
  const g2 = group(db, 'Dagelijks', 'expense', 2);
  const gt = group(db, 'Overboekingen', 'transfer', 9);
  const incomeCats = [category(db, gi, 'Salaris'), category(db, gi, 'Overig inkomen')];
  const expenseCats = [
    category(db, g1, 'Huur'), category(db, g1, 'Energie'), category(db, g2, 'Boodschappen'),
    category(db, g2, 'Uit eten'), category(db, g2, 'Oud', { hidden: true }),
  ];
  const transferCat = category(db, gt, 'Eigen rekening');
  const kind = new Map<number, 'income' | 'expense' | 'transfer'>();
  for (const c of incomeCats) kind.set(c, 'income');
  for (const c of expenseCats) kind.set(c, 'expense');
  kind.set(transferCat, 'transfer');

  const rows: RawRow[] = [];
  const add = (accountId: number, date: string, cents: number, o: { categoryId?: number | null; status?: 'booked' | 'pending'; transferAccountId?: number | null } = {}) => {
    const r: RawRow = { id: 0, accountId, date, cents, categoryId: o.categoryId ?? null, status: o.status ?? 'booked', transferAccountId: o.transferAccountId ?? null, lines: null };
    rows.push(r);
    r.id = tx(db, accountId, date, cents, { categoryId: r.categoryId, status: r.status, transferAccountId: r.transferAccountId });
  };
  const day = (m: string, maxDay?: number) => {
    const last = Number(lastDayOfMonth(m).slice(8, 10));
    return `${m}-${String(randInt(rnd, 1, Math.min(last, maxDay ?? last))).padStart(2, '0')}`;
  };

  // Opening balances (before the start month).
  add(checking, '2026-06-10', randInt(rnd, -50_000, 300_000));
  add(savings, '2026-06-12', randInt(rnd, 0, 500_000));
  add(card, '2026-06-20', -randInt(rnd, 0, 80_000), { categoryId: pick(expenseCats) });

  for (const m of monthRange(START, CURRENT)) {
    const maxDay = m === CURRENT ? Number(TODAY.slice(8, 10)) : undefined;
    const n = randInt(rnd, 10, 24);
    for (let i = 0; i < n; i++) {
      const d = day(m, maxDay);
      const k = rnd();
      if (k < 0.12) add(checking, d, randInt(rnd, 50_000, 400_000), { categoryId: pick(incomeCats) });
      else if (k < 0.45) {
        const sign = rnd() < 0.1 ? 1 : -1;
        add(pick(budgetAccounts), d, sign * randInt(rnd, 100, 60_000), { categoryId: pick(expenseCats) });
      } else if (k < 0.55) add(pick(budgetAccounts), d, randInt(rnd, -20_000, 20_000));                  // uncategorised
      else if (k < 0.65) {
        const from = pick(budgetAccounts);
        let to = pick(budgetAccounts);
        if (to === from) to = from === checking ? savings : checking;
        const amt = randInt(rnd, 1_000, 100_000);
        add(from, d, -amt, { transferAccountId: to, categoryId: rnd() < 0.3 ? transferCat : null });
        add(to, d, amt, { transferAccountId: from });
      } else if (k < 0.75) {
        const amt = randInt(rnd, 1_000, 50_000);
        const to = pick(tracking);
        const r = rnd();
        const cat = r < 0.4 ? pick(expenseCats) : r < 0.6 ? transferCat : r < 0.7 ? pick(incomeCats) : null;
        add(pick(budgetAccounts), d, rnd() < 0.8 ? -amt : amt, { transferAccountId: to, categoryId: cat });
        add(to, d, amt, { transferAccountId: checking });
      } else if (k < 0.82) add(pick(tracking), d, randInt(rnd, -90_000, 90_000), { categoryId: rnd() < 0.5 ? pick(expenseCats) : null });
      else if (k < 0.9) add(pick(budgetAccounts), d, -randInt(rnd, 100, 9_000), { categoryId: pick(expenseCats), status: 'pending' });
      else add(checking, d, -randInt(rnd, 100, 30_000), { categoryId: pick([...expenseCats, ...incomeCats, transferCat]) });
    }
  }
  // Future-dated rows (scheduled): ignored.
  for (let i = 0; i < 4; i++) add(pick(budgetAccounts), `2026-12-${randInt(rnd, 18, 31)}`, randInt(rnd, -50_000, 50_000), { categoryId: pick(expenseCats) });
  add(checking, '2027-01-05', 250_000, { categoryId: incomeCats[0] });

  // Assignments (including future months, negative values and moves).
  for (const m of monthRange(START, '2027-02')) {
    for (const c of expenseCats) if (rnd() < 0.6) addAssigned(db, m, c, randInt(rnd, -5_000, 80_000));
    for (let i = 0; i < 3; i++) {
      const a = pick(expenseCats);
      const b = pick(expenseCats);
      const x = randInt(rnd, 1, 20_000);
      addAssigned(db, m, a, -x);
      addAssigned(db, m, b, x);
    }
  }
  // Splits, from their own PRNG so the scenario above stays the same: about 25% of the non-transfer rows with
  // |amount| >= 4 cents get 2-4 non-zero lines summing to the amount (expense, income or no category).
  const srnd = prng(seed ^ 0x9e3779b9);
  const lineCats: Array<number | null> = [...expenseCats, ...incomeCats, null];
  for (const r of rows) {
    if (r.transferAccountId !== null || Math.abs(r.cents) < 4 || srnd() >= 0.25) continue;
    const n = randInt(srnd, 2, 4);
    let amounts: number[] = [];
    for (let attempt = 0; attempt < 20; attempt++) {
      const abs = Math.abs(r.cents);
      // Mostly same-sign parts; sometimes an opposite-sign line (allowed, like YNAB).
      amounts = Array.from({ length: n - 1 }, () => (srnd() < 0.15 ? -1 : 1) * Math.sign(r.cents) * randInt(srnd, 1, Math.max(1, Math.floor(abs / n))));
      amounts.push(r.cents - amounts.reduce((a, b) => a + b, 0));
      if (amounts.every((a) => a !== 0)) break;
    }
    if (!amounts.every((a) => a !== 0)) continue;
    r.lines = amounts.map((cents) => ({ categoryId: lineCats[Math.floor(srnd() * lineCats.length)], cents }));
    r.categoryId = null;
    setSplits(db, r.id, r.lines.map((l) => ({ categoryId: l.categoryId, amountCents: l.cents })));
  }

  // Balance corrections, from their own PRNG so everything above stays the same.
  const arnd = prng(seed ^ 0x2545f491);
  const apick = <T>(xs: T[]): T => xs[Math.floor(arnd() * xs.length)];
  const aday = (m: string) => `${m}-${String(randInt(arnd, 1, Number(lastDayOfMonth(m).slice(8, 10)))).padStart(2, '0')}`;
  // A savings account outside PSD2: no own rows, an opening snapshot, fed by one-legged transfers. From a budget
  // account they are neutral; from a tracking account only the mirrored leg moves a budget balance.
  const rabo = account(db, { name: 'Spaar Rabo', type: 'savings' });
  onBudget.add(rabo);
  const savingsIds = new Set([savings, rabo]);
  const snaps: RawSnap[] = [];
  const addSnap = (accountId: number, date: string, cents: number, source: SnapSource) => {
    const same = snaps.find((sn) => sn.accountId === accountId && sn.date === date && sn.source === source);
    if (same) same.cents = cents;
    else snaps.push({ accountId, date, cents, source });
    runSql(
      db,
      `INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, date, source) DO UPDATE SET balance_cents = excluded.balance_cents`,
      accountId, date, cents, source,
    );
  };
  addSnap(rabo, '2026-05-31', randInt(arnd, 0, 300_000), 'manual');
  for (let i = randInt(arnd, 4, 9); i > 0; i--) {
    const d = aday(apick(monthRange('2026-06', CURRENT)));
    const amt = randInt(arnd, 1_000, 80_000);
    const k = arnd();
    const status = arnd() < 0.1 ? 'pending' : 'booked';
    if (k < 0.35) add(apick(budgetAccounts), d, -amt, { transferAccountId: rabo, status });          // neutral, mirrored in
    else if (k < 0.8) add(apick(tracking), d, -amt, { transferAccountId: rabo, status });            // only balanceOn sees it
    else add(apick([...budgetAccounts, ...tracking]), d, amt, { transferAccountId: rabo, status });   // money out of Rabo
  }
  // Snapshots: the running balance plus a random correction (sometimes none), before and after the start month,
  // sometimes two sources on one day (manual > bank > csv).
  const sources: SnapSource[] = ['manual', 'bank', 'csv'];
  if (arnd() < 0.5) addSnap(checking, '2026-06-30', flowBalance(rows, savingsIds, checking, '2026-06-30') + randInt(arnd, -30_000, 30_000), apick(sources));
  for (let i = randInt(arnd, 2, 7); i > 0; i--) {
    const acct = apick([...budgetAccounts, rabo]);
    const m = apick(monthRange(START, CURRENT));
    const d = arnd() < 0.3 ? (m === CURRENT ? TODAY : lastDayOfMonth(m)) : aday(m);
    if (d > TODAY) continue;
    const correction = arnd() < 0.25 ? 0 : randInt(arnd, -20_000, 20_000);
    addSnap(acct, d, balanceFrom(rows, snaps, savingsIds, acct, d) + correction, apick(sources));
    if (arnd() < 0.25) addSnap(acct, d, balanceFrom(rows, snaps, savingsIds, acct, d) + randInt(arnd, -5_000, 5_000), apick(sources));
  }
  setStart(db, START);
  return { db, rows, onBudget, kind, expenseCats, snaps, savingsIds };
}

// ---------- independent account side (docs: server/ledger/balances.ts) ----------

/** Booked flows of an account: own rows, plus mirrored legs (sign inverted) after the newest own row for savings. */
function flowsOf(rows: RawRow[], savingsIds: Set<number>, accountId: number): Array<{ date: string; cents: number }> {
  const own = rows.filter((r) => r.accountId === accountId && r.status === 'booked');
  const flows = own.map((r) => ({ date: r.date, cents: r.cents }));
  if (savingsIds.has(accountId)) {
    const lastOwn = own.reduce((m, r) => (r.date > m ? r.date : m), '');
    for (const r of rows) {
      if (r.accountId !== accountId && r.status === 'booked' && r.transferAccountId === accountId && r.date > lastOwn) flows.push({ date: r.date, cents: -r.cents });
    }
  }
  return flows;
}

function flowBalance(rows: RawRow[], savingsIds: Set<number>, accountId: number, date: string): number {
  return flowsOf(rows, savingsIds, accountId).reduce((s, f) => s + (f.date <= date ? f.cents : 0), 0);
}

/** Balance on `date`: nearest snapshot at or before it (else the first later one) plus the flows in between. */
function balanceFrom(rows: RawRow[], snaps: RawSnap[], savingsIds: Set<number>, accountId: number, date: string): number {
  const byDate = new Map<string, RawSnap>();
  for (const sn of snaps) {
    if (sn.accountId !== accountId) continue;
    const cur = byDate.get(sn.date);
    if (!cur || SNAP_PRIORITY[sn.source] < SNAP_PRIORITY[cur.source]) byDate.set(sn.date, sn);
  }
  const flow = (d: string) => flowBalance(rows, savingsIds, accountId, d);
  const dates = [...byDate.keys()].sort();
  if (dates.length === 0) return flow(date);
  const atOrBefore = dates.filter((d) => d <= date);
  const anchor = atOrBefore.length > 0 ? atOrBefore[atOrBefore.length - 1] : dates[0];
  return byDate.get(anchor)!.cents + flow(date) - flow(anchor);
}

type Scenario = ReturnType<typeof scenario>;

/** Σ balances of the budget accounts on `date` (booked, credit cards negative), from the raw rows and snapshots. */
function budgetBalances(s: Scenario, date: string): number {
  let sum = 0;
  for (const id of s.onBudget) sum += balanceFrom(s.rows, s.snaps, s.savingsIds, id, date);
  return sum;
}

/** The same through balanceOn (what the Accounts page shows). */
function balanceOnSum(db: Db, s: Scenario, date: string): number {
  let sum = 0;
  for (const id of s.onBudget) sum += balanceOn(db, id, date).cents;
  return sum;
}

/** Independent classification of the raw rows (§2). */
function expectedFlows(rows: RawRow[], onBudget: Set<number>, kind: Map<number, string>) {
  const income = new Map<string, number>();
  const activity = new Map<string, number>();     // `${month}:${cat}`
  const u = new Map<string, number>();
  const counted = new Map<string, number>();     // every non-neutral row (or line) of the month
  for (const r of rows) {
    if (!onBudget.has(r.accountId) || r.status !== 'booked' || r.date > TODAY) continue;
    const m = monthOfDate(r.date);
    if (m < START) continue;
    if (r.transferAccountId !== null && onBudget.has(r.transferAccountId)) continue;
    for (const line of r.lines ?? [{ categoryId: r.categoryId, cents: r.cents }]) {
      const k = line.categoryId === null ? null : kind.get(line.categoryId);
      if (k === 'income') income.set(m, (income.get(m) ?? 0) + line.cents);
      else if (k === 'expense') activity.set(`${m}:${line.categoryId}`, (activity.get(`${m}:${line.categoryId}`) ?? 0) + line.cents);
      else u.set(m, (u.get(m) ?? 0) + line.cents);
      counted.set(m, (counted.get(m) ?? 0) + line.cents);
    }
  }
  return { income, activity, u, counted };
}

function cloneData(d: BudgetData): BudgetData {
  const allocations = new Map<string, Map<number, number>>();
  for (const [m, cats] of d.allocations) allocations.set(m, new Map(cats));
  return { ...d, income: new Map(d.income), allocations };
}

const SEEDS = Array.from({ length: 30 }, (_, i) => 1000 + i * 7919);

test('random scenarios: classification matches an independent oracle', () => {
  const splitLines = { expense: 0, income: 0, none: 0, mixedSign: 0 };
  for (const seed of SEEDS) {
    const s = scenario(seed);
    const { db, rows, onBudget, kind, expenseCats } = s;
    for (const r of rows) {
      if (!r.lines || r.status !== 'booked' || !onBudget.has(r.accountId) || monthOfDate(r.date) < START || r.date > TODAY) continue;
      for (const l of r.lines) {
        const k = l.categoryId === null ? 'none' : kind.get(l.categoryId);
        if (k === 'expense' || k === 'income' || k === 'none') splitLines[k]++;
        if (Math.sign(l.cents) !== Math.sign(r.cents)) splitLines.mixedSign++;
      }
    }
    const data = loadBudgetData(db, TODAY);
    const exp = expectedFlows(rows, onBudget, kind);
    assert.equal(data.openingBalanceCents, budgetBalances(s, addDays(firstDayOfMonth(START), -1)), `seed ${seed} opening`);
    for (const m of monthRange(START, CURRENT)) {
      assert.equal(data.income.get(m) ?? 0, exp.income.get(m) ?? 0, `seed ${seed} income ${m}`);
      assert.equal(data.uncategorized.get(m)?.cents ?? 0, exp.u.get(m) ?? 0, `seed ${seed} U ${m}`);
      for (const c of expenseCats) {
        assert.equal(data.activity.get(m)?.get(c) ?? 0, exp.activity.get(`${m}:${c}`) ?? 0, `seed ${seed} act ${m} ${c}`);
      }
    }
  }
  // The scenarios must actually exercise split lines of every class.
  for (const [k, v] of Object.entries(splitLines)) assert.ok(v > 0, `scenarios never produced a split line: ${k}`);
});

test('random scenarios: balance adjustments = change of the account balances minus every counted row, per month', () => {
  const seen = { positive: 0, negative: 0, snapshotAfterStart: 0, mirroredFromTracking: 0, quietMonth: 0 };
  for (const seed of SEEDS) {
    const s = scenario(seed);
    const data = loadBudgetData(s.db, TODAY);
    const exp = expectedFlows(s.rows, s.onBudget, s.kind);
    let prev = budgetBalances(s, addDays(firstDayOfMonth(START), -1));
    for (const m of monthRange(START, CURRENT)) {
      const end = m === CURRENT ? TODAY : lastDayOfMonth(m);
      const b = budgetBalances(s, end);
      const adj = b - prev - (exp.counted.get(m) ?? 0);
      assert.equal(data.adjustments?.get(m) ?? 0, adj, `seed ${seed} adjustment ${m}`);
      if (adj > 0) seen.positive++;
      else if (adj < 0) seen.negative++;
      else seen.quietMonth++;
      prev = b;
    }
    // Future months never get one.
    for (const m of data.adjustments?.keys() ?? []) assert.ok(m >= START && m <= CURRENT, `seed ${seed} adjustment outside the chain: ${m}`);
    if (s.snaps.some((sn) => sn.date >= firstDayOfMonth(START))) seen.snapshotAfterStart++;
    if (s.rows.some((r) => s.savingsIds.has(r.transferAccountId ?? -1) && !s.onBudget.has(r.accountId) && r.status === 'booked' && r.date >= firstDayOfMonth(START) && r.date <= TODAY)) seen.mirroredFromTracking++;
  }
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `scenarios never exercised ${k}`);
});

test('random scenarios: both account identities hold and the chain is internally consistent', () => {
  // Coverage of the interesting branches across all seeds (the scenarios must exercise the clamps).
  const seen = { negativeX: 0, positiveXwithFuture: 0, cashOS: 0, uOverspent: 0, clampedFuture: 0 };
  for (const seed of SEEDS) {
    const s = scenario(seed);
    const { db } = s;
    const data = loadBudgetData(db, TODAY);
    const comp = computeBudget(data, CURRENT);
    const balance = budgetBalances(s, TODAY);
    assert.equal(balanceOnSum(db, s, TODAY), balance, `seed ${seed} oracle = balanceOn`);
    const L = comp.furthestAllocationMonth !== null && comp.furthestAllocationMonth > CURRENT ? comp.furthestAllocationMonth : CURRENT;
    assert.equal(L, '2027-02', `seed ${seed}`);
    // Current month: X(c) + Σ Avail + Avail(U) = Σ balances of budget accounts.
    assert.equal(monthOf(comp, CURRENT).x + totalAvailable(comp, CURRENT), balance, `seed ${seed} current identity`);
    // Furthest month: Σ Avail + Avail(U) + RTA(L) = the same.
    assert.equal(totalAvailable(comp, L) + monthOf(comp, L).rta, balance, `seed ${seed} furthest identity`);
    assert.equal(monthOf(comp, L).rta, monthOf(comp, L).x, `seed ${seed} RTA(L) = X(L)`);

    // Recurrences, recomputed month by month.
    let prevX = 0;
    let prevOS = 0;
    const prevAvail = new Map<number, number>();
    let prevU = 0;
    for (const [i, m] of comp.monthList.entries()) {
      const mc = monthOf(comp, m);
      let a = 0;
      let os = 0;
      for (const [id, c] of mc.categories) {
        const carry = i === 0 ? 0 : Math.max(0, prevAvail.get(id) ?? 0);
        assert.equal(c.carry, carry, `seed ${seed} carry ${m}`);
        assert.equal(c.available, c.carry + c.assigned + c.activity);
        assert.equal(c.cashOverspent, Math.max(0, -c.available));
        if (m > CURRENT) assert.equal(c.activity, 0);
        prevAvail.set(id, c.available);
        a += c.assigned;
        os += c.cashOverspent;
      }
      assert.equal(mc.uncategorized.carry, i === 0 ? 0 : Math.max(0, prevU));
      prevU = mc.uncategorized.available;
      os += mc.uncategorized.cashOverspent;
      assert.equal(mc.a, a);
      assert.equal(mc.cashOS, os);
      assert.equal(mc.x, prevX + mc.inc - prevOS - mc.a, `seed ${seed} X ${m}`);
      // D(m) by brute force.
      let best = 0;
      let run = 0;
      for (const k of comp.monthList.slice(i + 1)) {
        run += monthOf(comp, k).a;
        best = Math.max(best, run);
      }
      assert.equal(mc.d, best, `seed ${seed} D ${m}`);
      assert.equal(mc.rta, mc.x - Math.min(mc.d, Math.max(0, mc.x)), `seed ${seed} RTA ${m}`);
      if (mc.x >= 0) assert.ok(mc.rta >= 0 && mc.rta <= mc.x);
      else assert.equal(mc.rta, mc.x);
      if (mc.x < 0) seen.negativeX++;
      if (mc.x > 0 && mc.d > 0) seen.positiveXwithFuture++;
      if (mc.cashOS > 0) seen.cashOS++;
      if (mc.uncategorized.cashOverspent > 0) seen.uOverspent++;
      if (mc.x > 0 && mc.d > mc.x) seen.clampedFuture++;
      prevX = mc.x;
      prevOS = mc.cashOS;
    }
    // Pure and deterministic.
    assert.deepEqual(computeBudget(data, CURRENT).months, comp.months);
  }
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `scenarios never exercised ${k}`);
});

test('random scenarios: moves keep X, assigning from RTA moves X by the amount, income propagates forward only', () => {
  for (const seed of SEEDS) {
    const { db, expenseCats } = scenario(seed);
    const rnd = prng(seed ^ 0x5bd1e995);
    const data = loadBudgetData(db, TODAY);
    const base = computeBudget(data, CURRENT);
    const months = base.monthList;
    const m = months[randInt(rnd, 0, months.length - 1)];
    const [a, b] = [expenseCats[randInt(rnd, 0, 4)], expenseCats[randInt(rnd, 0, 4)]];
    const x = randInt(rnd, 1, 50_000);
    const xs = (c: ReturnType<typeof computeBudget>) => months.map((k) => monthOf(c, k).x);

    // Move x from a to b in month m.
    const moved = cloneData(data);
    const cats = moved.allocations.get(m) ?? new Map<number, number>();
    moved.allocations.set(m, cats);
    cats.set(a, (cats.get(a) ?? 0) - x);
    cats.set(b, (cats.get(b) ?? 0) + x);
    const afterMove = xs(computeBudget(moved, CURRENT));
    const before = xs(base);
    const idx = months.indexOf(m);
    assert.deepEqual(afterMove.slice(0, idx + 1), before.slice(0, idx + 1), `seed ${seed} move ${m}`);

    // Assign x from RTA to a in month m: X(m) drops by x, earlier months unchanged.
    const assigned = cloneData(data);
    const ac = assigned.allocations.get(m) ?? new Map<number, number>();
    assigned.allocations.set(m, ac);
    ac.set(a, (ac.get(a) ?? 0) + x);
    const afterAssign = xs(computeBudget(assigned, CURRENT));
    assert.deepEqual(afterAssign.slice(0, idx), before.slice(0, idx));
    assert.equal(afterAssign[idx], before[idx] - x, `seed ${seed} assign ${m}`);

    // Raise Inc in a month <= current: X(k) rises by the same amount for every k >= m, nothing before.
    const im = months[randInt(rnd, 0, months.indexOf(CURRENT))];
    const richer = cloneData(data);
    richer.income.set(im, (richer.income.get(im) ?? 0) + x);
    const afterInc = xs(computeBudget(richer, CURRENT));
    const ii = months.indexOf(im);
    for (let k = 0; k < months.length; k++) {
      assert.equal(afterInc[k], before[k] + (k >= ii ? x : 0), `seed ${seed} income ${im} -> ${months[k]}`);
    }
  }
});

test('random scenarios: the identity holds for every month as "today" moves through the year', () => {
  for (const seed of SEEDS.slice(0, 10)) {
    const s = scenario(seed);
    const { db } = s;
    for (const today of ['2026-07-31', '2026-09-15', '2026-11-30', TODAY]) {
      const comp = computeBudget(loadBudgetData(db, today), monthOfDate(today));
      const cur = monthOfDate(today);
      const balance = budgetBalances(s, today);
      assert.equal(balanceOnSum(db, s, today), balance, `seed ${seed} today ${today} oracle = balanceOn`);
      assert.equal(monthOf(comp, cur).x + totalAvailable(comp, cur), balance, `seed ${seed} today ${today}`);
      const L = comp.endMonth;
      assert.equal(totalAvailable(comp, L) + monthOf(comp, L).rta, balance, `seed ${seed} today ${today} L`);
      assert.equal(addMonths(L, 0), '2027-02');
    }
  }
});
