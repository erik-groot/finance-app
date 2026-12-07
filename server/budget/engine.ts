// Envelope budget engine (docs/BUDGET.md §2–5, §13): read-only loading from the database plus pure month-chain
// math. Nothing here writes; mutations live in server/budget/store.ts.
//
// loadBudgetData classifies booked category lines (the tx_lines view: a split transaction counts per line,
// docs/SPLITS.md rule 1) on budget accounts dated from the start month up to today, aggregated per
// (month, class, category) in SQL:
//   neutral   is_transfer = 1 and the other account is a budget account      -> ignored
//   income    category in an income group                                    -> Inc(m)
//   expense   category in an expense group                                   -> Act(c, m)
//   U         anything else (no category, transfer category off-budget, ...) -> Act(U, m)
// The opening balance is Σ balanceOn(budget account, day before the start month).
// Balance adjustments: B(e) = Σ balanceOn(budget account, e) at every month end from s-1 to today (snapshot-aware,
// with mirrored savings legs). adj(m) = B(end m) - B(end m-1) - counted(m), counted = every non-neutral row of m.
// It goes into Inc(m), so X(c) + Σ Avail = Σ balanceOn(today) holds by construction (§5).
//
// computeBudget runs the chain (pure, deterministic):
//   Carry(c,s) = 0, Carry(c,m) = max(0, Avail(c,m-1)), Avail = Carry + Asg + Act, CashOverspend = max(0, -Avail)
//   X(m) = X(m-1) + Inc(m) - CashOS(m-1) - A(m)          Inc(m) = income + adj(m) (+ opening balance at s)
//   D(m) = max(0, max over k > m of Σ_{j=m+1..k} A(j))
//   RTA(m) = X(m) - min(D(m), max(0, X(m)))
// and evaluates every target in every month of the chain.
import type {
  BudgetCategoryRow, BudgetGroupRow, BudgetMonthResponse, BudgetSummary, Target,
} from '../../shared/types.ts';
import { addDays, addMonths, firstDayOfMonth, isValidMonth, lastDayOfMonth, monthOf, monthRange } from '../../shared/dates.ts';
import { all, getSetting, get, type Db } from '../db/db.ts';
import { balanceSeries } from '../ledger/balances.ts';
import { ageOfMoney } from './aom.ts';
import { categoryNeed, envelopeHint, envelopeState, evaluateTarget, rowToTarget } from './targets.ts';
import type {
  BudgetCategoryMeta, BudgetComputation, BudgetData, BudgetGroupMeta, CategoryMonth, MonthComputation, UncategorizedMonth,
} from './types.ts';

export type {
  BudgetCategoryMeta, BudgetComputation, BudgetData, BudgetGroupMeta, CategoryMonth, EnvelopeMonth, MonthComputation,
  UncategorizedMonth,
} from './types.ts';

export const START_MONTH_SETTING = 'budget_start_month';

/** Longest chain we compute (guards against absurd month parameters). */
const MAX_CHAIN_MONTHS = 1200;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

// ---------- loading ----------

/** First budget month: the setting, else the earliest month with a non-zero allocation, else null. */
export function getStartMonth(db: Db): string | null {
  const s = getSetting(db, START_MONTH_SETTING);
  if (s !== null && isValidMonth(s)) return s;
  const r = get<{ m: string | null }>(
    db,
    `SELECT MIN(a.month) AS m FROM budget_allocations a
       JOIN categories c ON c.id = a.category_id
       JOIN category_groups g ON g.id = c.group_id
      WHERE a.assigned_cents != 0 AND g.kind = 'expense'`,
  );
  return r?.m && isValidMonth(r.m) ? r.m : null;
}

export function loadBudgetData(db: Db, today: string): BudgetData {
  const currentMonth = monthOf(today);
  const setting = getSetting(db, START_MONTH_SETTING);
  const startMonth = getStartMonth(db);

  const groups: BudgetGroupMeta[] = all<{ id: number; name: string; sort_order: number }>(
    db,
    `SELECT id, name, sort_order FROM category_groups WHERE kind = 'expense' ORDER BY sort_order, name, id`,
  ).map((r) => ({ id: r.id, name: r.name, sortOrder: Number(r.sort_order ?? 0) }));

  const categories: BudgetCategoryMeta[] = all<{
    id: number; group_id: number; name: string; color: string; note: string | null; is_hidden: number; sort_order: number;
  }>(
    db,
    `SELECT c.id, c.group_id, c.name, c.color, c.note, c.is_hidden, c.sort_order
       FROM categories c JOIN category_groups g ON g.id = c.group_id
      WHERE g.kind = 'expense'
      ORDER BY g.sort_order, g.name, g.id, c.sort_order, c.name, c.id`,
  ).map((r) => ({
    id: r.id,
    groupId: r.group_id,
    name: r.name,
    color: r.color,
    note: r.note ?? null,
    hidden: Number(r.is_hidden) === 1,
    sortOrder: Number(r.sort_order ?? 0),
  }));
  const expenseIds = new Set(categories.map((c) => c.id));

  const targets = new Map<number, Target>();
  for (const r of all<Record<string, unknown>>(db, 'SELECT * FROM category_targets')) {
    const t = rowToTarget(r);
    if (expenseIds.has(t.categoryId)) targets.set(t.categoryId, t);
  }
  const snoozes = new Set<string>();
  for (const r of all<{ category_id: number; month: string }>(db, 'SELECT category_id, month FROM target_snoozes')) {
    snoozes.add(`${r.category_id}:${r.month}`);
  }

  const adjustments = new Map<string, number>();
  const data: BudgetData = {
    today,
    currentMonth,
    startMonth,
    startSet: setting !== null && isValidMonth(setting),
    openingBalanceCents: 0,
    groups,
    categories,
    income: new Map(),
    adjustments,
    activity: new Map(),
    uncategorized: new Map(),
    allocations: new Map(),
    targets,
    snoozes,
  };
  if (startMonth === null) return data;

  const from = firstDayOfMonth(startMonth);
  const dayBefore = addDays(from, -1);
  // B(e) at the day before the start month and at every month end of the chain up to today (§4 adjustments).
  const balanceMonths = startMonth <= currentMonth ? monthRange(startMonth, currentMonth) : [];
  const ends = [dayBefore, ...balanceMonths.map((m) => (m === currentMonth ? today : lastDayOfMonth(m)))];
  const balances: number[] = new Array(ends.length).fill(0);
  for (const a of all<{ id: number }>(db, 'SELECT id FROM accounts WHERE on_budget = 1 ORDER BY id')) {
    const series = balanceSeries(db, a.id, ends);
    for (let i = 0; i < ends.length; i++) balances[i] += series[i];
  }
  data.openingBalanceCents = balances[0];
  const counted = new Map<string, number>();

  const rows = all<{ month: string; cls: string; cat: number | null; cents: number; n: number; uncatIn: number }>(
    db,
    `SELECT substr(t.booking_date, 1, 7) AS month,
            CASE WHEN t.is_transfer = 1 AND ta.on_budget = 1 THEN 'N'
                 WHEN g.kind = 'income' THEN 'I'
                 WHEN g.kind = 'expense' THEN 'E'
                 ELSE 'U' END AS cls,
            CASE WHEN g.kind = 'expense' THEN t.category_id END AS cat,
            SUM(t.amount_cents) AS cents, COUNT(DISTINCT t.id) AS n,
            SUM(CASE WHEN t.category_id IS NULL AND t.is_transfer = 0 AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END) AS uncatIn
       FROM tx_lines t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN category_groups g ON g.id = c.group_id
      WHERE a.on_budget = 1 AND t.status = 'booked' AND t.booking_date >= ? AND t.booking_date <= ?
      GROUP BY month, cls, cat`,
    from, today,
  );
  for (const r of rows) {
    const cents = Number(r.cents);
    if (r.cls !== 'N') counted.set(r.month, (counted.get(r.month) ?? 0) + cents);
    if (r.cls === 'I') {
      data.income.set(r.month, (data.income.get(r.month) ?? 0) + cents);
    } else if (r.cls === 'E' && r.cat !== null) {
      let m = data.activity.get(r.month);
      if (!m) data.activity.set(r.month, (m = new Map()));
      m.set(r.cat, (m.get(r.cat) ?? 0) + cents);
    } else if (r.cls === 'U') {
      const u = data.uncategorized.get(r.month) ?? { cents: 0, count: 0, inflow: 0 };
      u.cents += cents;
      u.count += Number(r.n);
      u.inflow += Number(r.uncatIn);
      data.uncategorized.set(r.month, u);
    }
  }
  for (let i = 0; i < balanceMonths.length; i++) {
    const m = balanceMonths[i];
    const adj = balances[i + 1] - balances[i] - (counted.get(m) ?? 0);
    if (adj !== 0) adjustments.set(m, adj);
  }

  const allocs = all<{ month: string; category_id: number; assigned_cents: number }>(
    db,
    `SELECT a.month, a.category_id, a.assigned_cents FROM budget_allocations a
       JOIN categories c ON c.id = a.category_id
       JOIN category_groups g ON g.id = c.group_id
      WHERE g.kind = 'expense' AND a.month >= ? AND a.assigned_cents != 0`,
    startMonth,
  );
  for (const r of allocs) {
    if (!isValidMonth(r.month)) continue;
    let m = data.allocations.get(r.month);
    if (!m) data.allocations.set(r.month, (m = new Map()));
    m.set(r.category_id, (m.get(r.category_id) ?? 0) + Number(r.assigned_cents));
  }
  return data;
}

// ---------- the month chain ----------

export function computeBudget(data: BudgetData, throughMonth: string): BudgetComputation {
  const start = data.startMonth ?? data.currentMonth;
  let furthest: string | null = null;
  for (const [m, cats] of data.allocations) {
    if (m < start) continue;
    let any = false;
    for (const v of cats.values()) if (v !== 0) { any = true; break; }
    if (any && (furthest === null || m > furthest)) furthest = m;
  }
  let end = isValidMonth(throughMonth) && throughMonth > start ? throughMonth : start;
  if (furthest !== null && furthest > end) end = furthest;
  const monthList = monthRange(start, end);
  if (monthList.length > MAX_CHAIN_MONTHS) throw httpError(400, 'Deze maand ligt te ver in de toekomst');

  const cats = data.categories;
  const len = monthList.length;
  // Per category history (aligned with monthList), used for the chain and for target periods.
  const assignedHist = new Map<number, number[]>();
  const carryHist = new Map<number, number[]>();
  for (const c of cats) {
    assignedHist.set(c.id, new Array(len).fill(0));
    carryHist.set(c.id, new Array(len).fill(0));
  }

  const months = new Map<string, MonthComputation>();
  const prevAvail = new Map<number, number>();
  let prevUAvail = 0;
  let prevX = 0;
  let prevCashOS = 0;
  const list: MonthComputation[] = [];

  for (let i = 0; i < len; i++) {
    const m = monthList[i];
    const isStart = i === 0;
    const allocs = data.allocations.get(m);
    const acts = m <= data.currentMonth ? data.activity.get(m) : undefined;
    const categories = new Map<number, CategoryMonth>();
    let a = 0;
    let cashOS = 0;
    for (const c of cats) {
      const carry = isStart ? 0 : Math.max(0, prevAvail.get(c.id) ?? 0);
      const assigned = allocs?.get(c.id) ?? 0;
      const activity = acts?.get(c.id) ?? 0;
      const available = carry + assigned + activity;
      const cashOverspent = Math.max(0, -available);
      categories.set(c.id, { categoryId: c.id, carry, assigned, activity, available, cashOverspent, progress: null, need: 0 });
      assignedHist.get(c.id)![i] = assigned;
      carryHist.get(c.id)![i] = carry;
      prevAvail.set(c.id, available);
      a += assigned;
      cashOS += cashOverspent;
    }
    const u = m <= data.currentMonth ? data.uncategorized.get(m) : undefined;
    const uCarry = isStart ? 0 : Math.max(0, prevUAvail);
    const uAct = u?.cents ?? 0;
    const uAvail = uCarry + uAct;
    const uncategorized: UncategorizedMonth = {
      carry: uCarry, assigned: 0, activity: uAct, available: uAvail, cashOverspent: Math.max(0, -uAvail), count: u?.count ?? 0,
    };
    prevUAvail = uAvail;
    cashOS += uncategorized.cashOverspent;

    const startingBalance = isStart && data.startMonth !== null ? data.openingBalanceCents : 0;
    const adjustment = m <= data.currentMonth ? data.adjustments?.get(m) ?? 0 : 0;
    const inc = (m <= data.currentMonth ? data.income.get(m) ?? 0 : 0) + startingBalance + adjustment;
    const leftover = isStart ? 0 : prevX;
    const cashOSPrev = isStart ? 0 : prevCashOS;
    const x = leftover + inc - cashOSPrev - a;
    const mc: MonthComputation = {
      month: m, categories, uncategorized, inc, startingBalance, adjustment, a, cashOS, leftover, cashOSPrev, x,
      d: 0, assignedInFuture: 0, rta: x,
    };
    months.set(m, mc);
    list.push(mc);
    prevX = x;
    prevCashOS = cashOS;
  }

  // D(m) backwards: P(m) = A(m+1) + max(0, P(m+1)), P(last) = -inf; D(m) = max(0, P(m)).
  let p = Number.NEGATIVE_INFINITY;
  for (let i = len - 1; i >= 0; i--) {
    const mc = list[i];
    mc.d = Math.max(0, p);
    mc.assignedInFuture = Math.min(mc.d, Math.max(0, mc.x));
    mc.rta = mc.x - mc.assignedInFuture;
    p = mc.a + Math.max(0, p);
  }

  // Targets.
  const indexOf = (m: string) => monthsDiff(start, m);
  for (const c of cats) {
    const target = data.targets.get(c.id);
    if (!target) continue;
    const asgH = assignedHist.get(c.id)!;
    const carryH = carryHist.get(c.id)!;
    const prefix = new Array(len + 1).fill(0);
    for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + asgH[i];
    const assignedBetween = (from: string, to: string): number => {
      const lo = Math.max(0, indexOf(from));
      const hi = Math.min(len - 1, indexOf(to));
      return hi < lo ? 0 : prefix[hi + 1] - prefix[lo];
    };
    const carryIn = (m: string): number => {
      const i = indexOf(m);
      return i >= 0 && i < len ? carryH[i] : 0;
    };
    for (let i = 0; i < len; i++) {
      const m = monthList[i];
      const cm = list[i].categories.get(c.id)!;
      cm.progress = evaluateTarget(target, {
        month: m,
        currentMonth: data.currentMonth,
        carry: cm.carry,
        assigned: cm.assigned,
        activity: cm.activity,
        available: cm.available,
        snoozed: data.snoozes.has(`${c.id}:${m}`),
        assignedBetween,
        carryIn,
      });
    }
  }
  for (const mc of list) {
    for (const cm of mc.categories.values()) cm.need = categoryNeed(cm.progress, cm.available);
  }

  return {
    data,
    startMonth: start,
    currentMonth: data.currentMonth,
    today: data.today,
    endMonth: end,
    furthestAllocationMonth: furthest,
    monthList,
    months,
  };
}

function monthsDiff(a: string, b: string): number {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
}

/** The month of the chain, or an all-zero month for months before the start (nothing counts there). */
export function monthOrEmpty(comp: BudgetComputation, month: string): MonthComputation {
  const mc = comp.months.get(month);
  if (mc) return mc;
  if (month > comp.endMonth) {
    // Beyond the chain nothing changes any more except carries; recompute up to the month.
    const longer = computeBudget(comp.data, month);
    return longer.months.get(month)!;
  }
  const categories = new Map<number, CategoryMonth>();
  for (const c of comp.data.categories) {
    const target = comp.data.targets.get(c.id);
    const progress = target
      ? evaluateTarget(target, { month, currentMonth: comp.currentMonth, carry: 0, assigned: 0, activity: 0, available: 0 })
      : null;
    categories.set(c.id, {
      categoryId: c.id, carry: 0, assigned: 0, activity: 0, available: 0, cashOverspent: 0, progress, need: categoryNeed(progress, 0),
    });
  }
  return {
    month,
    categories,
    uncategorized: { carry: 0, assigned: 0, activity: 0, available: 0, cashOverspent: 0, count: 0 },
    inc: 0, startingBalance: 0, adjustment: 0, a: 0, cashOS: 0, leftover: 0, cashOSPrev: 0, x: 0, d: 0, assignedInFuture: 0, rta: 0,
  };
}

// ---------- API responses ----------

export interface BudgetMonthOptions {
  /** Reuse already loaded data (e.g. after a mutation in the same request). */
  data?: BudgetData;
  /** Reuse an existing computation (must come from the same data). */
  comp?: BudgetComputation;
}

export function budgetMonth(db: Db, month: string, today: string, opts: BudgetMonthOptions = {}): BudgetMonthResponse {
  if (!isValidMonth(month)) throw httpError(400, 'Ongeldige maand');
  const data = opts.comp?.data ?? opts.data ?? loadBudgetData(db, today);
  const through = month > data.currentMonth ? month : data.currentMonth;
  const comp = opts.comp && opts.comp.endMonth >= through ? opts.comp : computeBudget(data, through);
  const current = comp.currentMonth;
  const mc = monthOrEmpty(comp, month);

  const groups: BudgetGroupRow[] = [];
  const byGroup = new Map<number, BudgetGroupRow>();
  for (const g of data.groups) {
    const row: BudgetGroupRow = { id: g.id, name: g.name, assignedCents: 0, activityCents: 0, availableCents: 0, categories: [] };
    groups.push(row);
    byGroup.set(g.id, row);
  }
  const totals = { carryCents: 0, assignedCents: 0, activityCents: 0, availableCents: 0 };
  const counts = { overspent: 0, underfunded: 0, overfunded: 0, snoozed: 0, hidden: 0 };
  let underfundedTotalCents = 0;
  let costToBeMeCents = 0;

  for (const c of data.categories) {
    const cm = mc.categories.get(c.id)!;
    const target = data.targets.get(c.id) ?? null;
    const progress = cm.progress;
    const state = envelopeState(cm.available, progress);
    const row: BudgetCategoryRow = {
      id: c.id,
      groupId: c.groupId,
      name: c.name,
      color: c.color,
      note: c.note,
      hidden: c.hidden,
      carryCents: cm.carry,
      assignedCents: cm.assigned,
      activityCents: cm.activity,
      availableCents: cm.available,
      cashOverspentCents: cm.cashOverspent,
      state,
      target,
      progress,
      hint: envelopeHint({ available: cm.available, assigned: cm.assigned, activity: cm.activity, month, target, progress }),
    };
    const g = byGroup.get(c.groupId);
    if (g) {
      g.categories.push(row);
      g.assignedCents += cm.assigned;
      g.activityCents += cm.activity;
      g.availableCents += cm.available;
    }
    totals.carryCents += cm.carry;
    totals.assignedCents += cm.assigned;
    totals.activityCents += cm.activity;
    totals.availableCents += cm.available;
    if (progress) costToBeMeCents += progress.requiredCents;
    if (c.hidden) {
      counts.hidden++;
      continue;
    }
    if (state === 'overspent') counts.overspent++;
    if (state === 'underfunded') counts.underfunded++;
    if (progress && progress.overfundedCents > 0) counts.overfunded++;
    if (progress?.snoozed) counts.snoozed++;
    underfundedTotalCents += cm.need;
  }

  const future: BudgetMonthResponse['future'] = [];
  if (comp.furthestAllocationMonth !== null) {
    for (let k = addMonths(month, 1); k <= comp.furthestAllocationMonth; k = addMonths(k, 1)) {
      const fm = comp.months.get(k);
      if (fm) future.push({ month: k, assignedCents: fm.a, readyToAssignCents: fm.rta });
    }
  }

  // Navigable months: start .. max(current, furthest assigned) + 1 (the current month stays reachable when the
  // start month lies in the future).
  let lastNav = current;
  if (comp.furthestAllocationMonth !== null && comp.furthestAllocationMonth > lastNav) lastNav = comp.furthestAllocationMonth;
  if (comp.startMonth > lastNav) lastNav = comp.startMonth;
  const navStart = comp.startMonth < current ? comp.startMonth : current;
  const months = monthRange(navStart, addMonths(lastNav, 1));

  let ageOfMoneyDays: number | null = null;
  if (data.startMonth !== null && month <= current) {
    ageOfMoneyDays = ageOfMoney(db, month === current ? data.today : lastDayOfMonth(month), data.startMonth);
  }

  return {
    month,
    startMonth: comp.startMonth,
    currentMonth: current,
    // Months before the start month are read-only too: nothing counts there and every write is refused.
    editable: month >= current && month >= comp.startMonth,
    beforeStart: month < comp.startMonth,
    readyToAssignCents: mc.rta,
    rta: {
      leftoverCents: mc.leftover,
      incomeCents: mc.inc - mc.adjustment,
      uncategorizedIncomeCents: month <= current ? data.uncategorized.get(month)?.inflow ?? 0 : 0,
      startingBalanceCents: mc.startingBalance,
      adjustmentCents: mc.adjustment,
      cashOverspentPrevCents: mc.cashOSPrev,
      assignedCents: mc.a,
      assignedInFutureCents: mc.assignedInFuture,
    },
    totals,
    groups,
    uncategorized: { activityCents: mc.uncategorized.activity, availableCents: mc.uncategorized.available, count: mc.uncategorized.count },
    counts,
    underfundedTotalCents,
    costToBeMeCents,
    future,
    ageOfMoneyDays,
    months,
  };
}

export function budgetSummary(db: Db, today: string): BudgetSummary {
  const data = loadBudgetData(db, today);
  // A budget that starts next month is described by its start month (the months before it are all zero).
  const current = data.startMonth !== null && data.startMonth > data.currentMonth ? data.startMonth : data.currentMonth;
  const next = addMonths(current, 1);
  const comp = computeBudget(data, next);
  const mc = monthOrEmpty(comp, current);
  const nm = monthOrEmpty(comp, next);

  let overspentCount = 0;
  let overspentCents = 0;
  let underfundedTotalCents = 0;
  const under: Array<{ categoryId: number; name: string; color: string; underfundedCents: number; order: number }> = [];
  let requiredNext = 0;
  let coveredNext = 0;
  data.categories.forEach((c, order) => {
    if (c.hidden) return;
    const cm = mc.categories.get(c.id)!;
    if (cm.available < 0) {
      overspentCount++;
      overspentCents += -cm.available;
    }
    underfundedTotalCents += cm.need;
    // "Nog nodig" per category = its need (target shortfall plus overspending), like underfundedTotalCents.
    if (cm.need > 0) under.push({ categoryId: c.id, name: c.name, color: c.color, underfundedCents: cm.need, order });
    const np = nm.categories.get(c.id)?.progress;
    if (np && np.requiredCents > 0) {
      requiredNext += np.requiredCents;
      coveredNext += np.requiredCents - Math.min(np.requiredCents, np.underfundedCents);
    }
  });
  under.sort((a, b) => b.underfundedCents - a.underfundedCents || a.order - b.order);

  return {
    started: data.startSet,
    month: current,
    readyToAssignCents: mc.rta,
    overspentCount,
    overspentCents,
    underfundedTotalCents,
    topUnderfunded: under.slice(0, 3).map(({ order: _order, ...rest }) => rest),
    nextMonthFundedPct: requiredNext > 0 ? Math.min(1, Math.max(0, coveredNext / requiredNext)) : null,
    ageOfMoneyDays: data.startMonth !== null ? ageOfMoney(db, today, data.startMonth) : null,
  };
}
