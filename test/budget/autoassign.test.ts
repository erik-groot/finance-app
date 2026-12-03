// Auto-assign (docs/BUDGET.md §7) on hand-built budget data: tiers, partial last category, explicit selection,
// and every SET strategy. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBudget } from '../../server/budget/engine.ts';
import { planAutoAssign, type AutoAssignChange } from '../../server/budget/autoassign.ts';
import type { BudgetData } from '../../server/budget/types.ts';
import type { AutoAssignStrategy } from '../../shared/types.ts';
import { makeData, monthOf, cell, type DataSpec } from './helpers.ts';

const DEC = '2026-12';

function plan(data: BudgetData, month: string, strategy: AutoAssignStrategy, categoryIds?: number[]): AutoAssignChange[] {
  return planAutoAssign(computeBudget(data, month), month, strategy, { categoryIds });
}

/** Copy of the data with the plan applied (Assigned set to toCents). */
function apply(data: BudgetData, month: string, changes: AutoAssignChange[]): BudgetData {
  const allocations = new Map<string, Map<number, number>>();
  for (const [m, cats] of data.allocations) allocations.set(m, new Map(cats));
  const cats = allocations.get(month) ?? new Map<number, number>();
  allocations.set(month, cats);
  for (const c of changes) cats.set(c.categoryId, c.toCents);
  return { ...data, allocations };
}

/** Map categoryId -> toCents (for compact assertions). */
function to(changes: AutoAssignChange[]): Record<number, number> {
  return Object.fromEntries(changes.map((c) => [c.categoryId, c.toCents]));
}

// ---------- Nog nodig: tiers ----------

// YNAB's worked example (cc__auto_assign.md), without scheduled transactions and credit card payment categories.
// Display order is Vakantie, Boodschappen, Nuts, Netflix, Telefoon; the priority order is different.
function tierExample(rta: number): BudgetData {
  return makeData({
    start: DEC,
    categories: [
      { id: 1, name: 'Vakantie' }, { id: 2, name: 'Boodschappen' }, { id: 3, name: 'Nutsvoorzieningen' },
      { id: 4, name: 'Netflix' }, { id: 5, name: 'Telefoon' },
    ],
    income: { [DEC]: rta + 45_000 },
    alloc: { [DEC]: { 2: 40_000, 3: 5_000 } },
    activity: { [DEC]: { 2: -44_000 } },                                         // refill met, but 40 overspent
    targets: [
      { categoryId: 1, cadence: 'custom', amountCents: 180_000, dueDate: '2027-06-30', repeat: false, createdMonth: DEC },
      { categoryId: 2, behavior: 'refill', amountCents: 40_000 },
      { categoryId: 3, amountCents: 15_000 },                                    // end of month
      { categoryId: 4, amountCents: 2_000, day: 23 },
      { categoryId: 5, amountCents: 6_000, day: 18 },
    ],
  });
}

test('underfunded: enough RTA funds every need in full (overspending + targets)', () => {
  const data = tierExample(100_000);
  const comp = computeBudget(data, DEC);
  assert.equal(monthOf(comp, DEC).rta, 100_000);
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => cell(comp, DEC, id).need), [25_715, 4_000, 10_000, 2_000, 6_000]);
  const p = plan(data, DEC, 'underfunded');
  assert.deepEqual(p, [
    { categoryId: 1, fromCents: 0, toCents: 25_715 },
    { categoryId: 2, fromCents: 40_000, toCents: 44_000 },
    { categoryId: 3, fromCents: 5_000, toCents: 15_000 },
    { categoryId: 4, fromCents: 0, toCents: 2_000 },
    { categoryId: 5, fromCents: 0, toCents: 6_000 },
  ]);
  const after = computeBudget(apply(data, DEC, p), DEC);
  assert.equal(monthOf(after, DEC).rta, 100_000 - 47_715);
  for (const id of [1, 2, 3, 4, 5]) assert.equal(cell(after, DEC, id).need, 0);
});

test('underfunded: tiers overspent → dated this month (by date) → end of month → later due; the last one gets a partial amount', () => {
  // 400: Boodschappen 40 (tier 1), Telefoon 60 (18 dec), Netflix 20 (23 dec), Nuts 100 (end of month), Vakantie the rest.
  let p = plan(tierExample(40_000), DEC, 'underfunded');
  assert.deepEqual(to(p), { 1: 18_000, 2: 44_000, 3: 15_000, 4: 2_000, 5: 6_000 });
  assert.equal(monthOf(computeBudget(apply(tierExample(40_000), DEC, p), DEC), DEC).rta, 0);
  // 110: tier 1 and Telefoon in full, Netflix partially, nothing for the later tiers.
  p = plan(tierExample(11_000), DEC, 'underfunded');
  assert.deepEqual(p, [
    { categoryId: 2, fromCents: 40_000, toCents: 44_000 },
    { categoryId: 4, fromCents: 0, toCents: 1_000 },
    { categoryId: 5, fromCents: 0, toCents: 6_000 },
  ]);
  assert.equal(monthOf(computeBudget(apply(tierExample(11_000), DEC, p), DEC), DEC).rta, 0);
  // No RTA: nothing.
  assert.deepEqual(plan(tierExample(0), DEC, 'underfunded'), []);
  assert.deepEqual(plan(tierExample(-5_000), DEC, 'underfunded'), []);
});

test('underfunded: weekly targets are funded week by week, interleaved by due date with other dated targets', () => {
  const spec: DataSpec = {
    start: DEC,
    categories: [{ id: 1, name: 'Boodschappen' }, { id: 2, name: 'Huur' }, { id: 3, name: 'Sport' }],
    income: { [DEC]: 130_000 },
    targets: [
      { categoryId: 1, cadence: 'weekly', amountCents: 12_500, day: 6 },        // Saturdays 5, 12, 19, 26 dec
      { categoryId: 2, amountCents: 100_000, day: 15 },
      { categoryId: 3, amountCents: 3_000, day: 1 },
    ],
  };
  // Sport (1 dec) 30, week 1 (5 dec) 125, week 2 (12 dec) 125, Huur (15 dec) 1.000, week 3 (19 dec) gets the last 20.
  assert.deepEqual(to(plan(makeData(spec), DEC, 'underfunded')), { 1: 27_000, 2: 100_000, 3: 3_000 });
  // With 200 already assigned to Boodschappen, week 1 is covered and week 2 needs only 50.
  const funded = makeData({ ...spec, income: { [DEC]: 130_000 + 20_000 }, alloc: { [DEC]: { 1: 20_000 } } });
  // Sport 30, week 2 50, Huur 1.000, week 3 125, week 4 gets 95.
  assert.deepEqual(to(plan(funded, DEC, 'underfunded')), { 1: 20_000 + 5_000 + 12_500 + 9_500, 2: 100_000, 3: 3_000 });
});

function mixedTiers(rta: number): BudgetData {
  return makeData({
    start: '2026-11',
    categories: [
      { id: 1, name: 'Cadeaus' }, { id: 2, name: 'Verzekering' }, { id: 3, name: 'Auto' }, { id: 4, name: 'Buffer' },
      { id: 5, name: 'Kapper' }, { id: 6, name: 'Oud', hidden: true }, { id: 7, name: 'Diversen' }, { id: 8, name: 'Abonnement' },
    ],
    income: { '2026-11': 50_000 + rta },
    alloc: { '2026-11': { 2: 50_000 } },
    targets: [
      { categoryId: 1, cadence: 'yearly', amountCents: 60_000, dueDate: '2027-03-31', createdMonth: DEC },  // 150 a month, tier 4
      { categoryId: 2, cadence: 'yearly', amountCents: 60_000, dueDate: '2026-12-20', createdMonth: '2026-01' }, // due this month
      { categoryId: 3, type: 'balance', cadence: null, behavior: null, amountCents: 300_000, dueDate: '2027-02-28' }, // 1.000 a month
      { categoryId: 4, type: 'balance', cadence: null, behavior: null, amountCents: 500_000 },             // undated: never asks
      { categoryId: 5, amountCents: 3_000 },                                                                // snoozed
      { categoryId: 6, amountCents: 5_000 },                                                                // hidden
      { categoryId: 8, amountCents: 1_000, day: 5 },
    ],
    snoozes: [`5:${DEC}`],
  });
}

test('underfunded: yearly due this month is dated, later yearly and dated balance targets follow by due date; exclusions', () => {
  const comp = computeBudget(mixedTiers(200_000), DEC);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((id) => cell(comp, DEC, id).need), [15_000, 10_000, 100_000, 0, 0, 5_000, 0, 1_000]);
  // Everything that asks is funded; Buffer (undated balance), Kapper (snoozed), Oud (hidden) and Diversen (no target) are not.
  assert.deepEqual(to(plan(mixedTiers(200_000), DEC, 'underfunded')), { 1: 15_000, 2: 10_000, 3: 100_000, 8: 1_000 });
  // 1.050: Abonnement (5 dec), Verzekering (20 dec), then Auto (feb 2027) before Cadeaus (mrt 2027) despite display order.
  assert.deepEqual(to(plan(mixedTiers(105_000), DEC, 'underfunded')), { 2: 10_000, 3: 94_000, 8: 1_000 });
});

test('underfunded: an overspent category with a target comes first and gets its overspending and its target', () => {
  const data = makeData({
    start: DEC,
    categories: [{ id: 1, name: 'Netflix' }, { id: 2, name: 'Uit eten' }],
    income: { [DEC]: 12_000 },
    activity: { [DEC]: { 2: -3_000 } },
    targets: [{ categoryId: 1, amountCents: 1_500, day: 1 }, { categoryId: 2, amountCents: 10_000 }],
  });
  assert.equal(cell(computeBudget(data, DEC), DEC, 2).need, 13_000);
  assert.deepEqual(to(plan(data, DEC, 'underfunded')), { 2: 12_000 });
});

test('underfunded with explicit categories: funds them in full even beyond RTA, hidden ones included', () => {
  const data = mixedTiers(0);
  const p = plan(data, DEC, 'underfunded', [6, 7, 1]);
  assert.deepEqual(p, [
    { categoryId: 1, fromCents: 0, toCents: 15_000 },
    { categoryId: 6, fromCents: 0, toCents: 5_000 },
  ]);
  assert.equal(monthOf(computeBudget(apply(data, DEC, p), DEC), DEC).rta, -20_000);
  // Ids outside the expense categories are ignored.
  assert.deepEqual(plan(data, DEC, 'underfunded', [999]), []);
});

test('underfunded in a future month uses that month\'s RTA, ignores refill carry, and works beyond the furthest assigned month', () => {
  const data = makeData({
    start: DEC,
    categories: [{ id: 1, name: 'Huur' }, { id: 2, name: 'Uit eten' }],
    income: { [DEC]: 100_000 },
    alloc: { [DEC]: { 1: 30_000, 2: 15_000 } },
    activity: { [DEC]: { 2: -5_000 } },
    targets: [{ categoryId: 1, amountCents: 30_000 }, { categoryId: 2, behavior: 'refill', amountCents: 15_000 }],
  });
  const comp = computeBudget(data, '2027-01');
  assert.equal(monthOf(comp, '2027-01').rta, 55_000);
  assert.equal(cell(comp, '2027-01', 2).carry, 10_000);
  // Uit eten asks the full 150 in January: the 100 carry only counts once January begins.
  assert.deepEqual(to(planAutoAssign(comp, '2027-01', 'underfunded')), { 1: 30_000, 2: 15_000 });
  // March is past the end of the chain: the plan extends it.
  assert.equal(comp.endMonth, '2027-01');
  assert.deepEqual(to(planAutoAssign(comp, '2027-03', 'underfunded')), { 1: 30_000, 2: 15_000 });
  // With January assigned, December keeps its RTA at 0 and February is computed after January.
  const jan = apply(data, '2027-01', [{ categoryId: 1, fromCents: 0, toCents: 30_000 }, { categoryId: 2, fromCents: 0, toCents: 15_000 }]);
  const c2 = computeBudget(jan, '2027-02');
  assert.equal(monthOf(c2, DEC).rta, 10_000);
  assert.equal(monthOf(c2, '2027-02').rta, 10_000);
  assert.deepEqual(to(planAutoAssign(c2, '2027-02', 'underfunded')), { 1: 10_000 });
});

// ---------- the SET strategies ----------

test('assigned last month: sets Assigned to last month\'s value; unchanged categories are left out; hidden excluded', () => {
  const data = makeData({
    categories: [{ id: 1, name: 'Huur' }, { id: 2, name: 'Kleding' }, { id: 3, name: 'Sport' }, { id: 4, name: 'Oud', hidden: true }],
    alloc: { '2026-11': { 1: 120_000, 3: 5_000, 4: 9_000 }, [DEC]: { 2: 7_000, 3: 5_000 } },
  });
  assert.deepEqual(plan(data, DEC, 'assigned_last_month'), [
    { categoryId: 1, fromCents: 0, toCents: 120_000 },
    { categoryId: 2, fromCents: 7_000, toCents: 0 },
  ]);
  assert.deepEqual(plan(data, DEC, 'assigned_last_month', [4]), [{ categoryId: 4, fromCents: 0, toCents: 9_000 }]);
  // In the start month nothing was assigned "last month".
  assert.deepEqual(plan(data, '2026-11', 'assigned_last_month'), [
    { categoryId: 1, fromCents: 120_000, toCents: 0 },
    { categoryId: 3, fromCents: 5_000, toCents: 0 },
  ]);
});

test('spent last month: max(0, -activity), refunds netted', () => {
  const data = makeData({
    categories: [{ id: 1, name: 'Boodschappen' }, { id: 2, name: 'Kleding' }, { id: 3, name: 'Uit eten' }],
    activity: { '2026-11': { 1: -12_000, 2: 3_000, 3: -3_000 } },
    alloc: { [DEC]: { 2: 1_000 } },
  });
  assert.deepEqual(to(plan(data, DEC, 'spent_last_month')), { 1: 12_000, 2: 0, 3: 3_000 });
});

test('average assigned: from the first assigned month (zero months count), at most 12 months, current month excluded', () => {
  // Plan month 4 (december), first assigned in month 2: the average of months 2 and 3 (YNAB's example).
  const data = makeData({
    start: '2026-09',
    categories: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }],
    alloc: { '2026-09': { 2: 30_000 }, '2026-10': { 1: 10_000 }, '2026-11': { 1: 20_000 }, [DEC]: { 1: 99_999, 3: 4_000 } },
  });
  // C was never assigned before: no basis, left alone.
  assert.deepEqual(plan(data, DEC, 'average_assigned'), [
    { categoryId: 1, fromCents: 99_999, toCents: 15_000 },
    { categoryId: 2, fromCents: 0, toCents: 10_000 },
  ]);
  // 18 months of history: only the last 12 count.
  const alloc: Record<string, Record<number, number>> = {};
  for (let i = 0; i < 18; i++) {
    const m = `${2025 + Math.floor((5 + i) / 12)}-${String(((5 + i) % 12) + 1).padStart(2, '0')}`;
    alloc[m] = { 1: m < '2025-12' ? 1_000 : 2_000 };
  }
  assert.equal(Object.keys(alloc)[0], '2025-06');
  assert.equal(Object.keys(alloc)[17], '2026-11');
  const long = makeData({ start: '2025-06', categories: [{ id: 1 }], alloc });
  assert.deepEqual(to(plan(long, DEC, 'average_assigned')), { 1: 2_000 });
  // Rounded to whole cents (half away from zero).
  const odd = makeData({ start: '2026-10', categories: [{ id: 1 }], alloc: { '2026-10': { 1: 1_000 }, '2026-11': { 1: 1_001 } } });
  assert.deepEqual(to(plan(odd, DEC, 'average_assigned')), { 1: 1_001 });
});

test('average spent: from the first month with spending or assigning in the window', () => {
  const data = makeData({
    start: '2026-03',
    categories: [{ id: 1, name: 'Boodschappen' }, { id: 2, name: 'Kleding' }, { id: 3, name: 'Cadeaus' }],
    activity: {
      '2026-08': { 1: -12_000 }, '2026-09': { 1: -8_000 }, '2026-10': { 1: -10_000, 2: -6_000 }, '2026-11': { 1: -10_000, 2: 2_000, 3: -9_000 },
    },
    alloc: { '2026-09': { 3: 5_000 } },
  });
  // Boodschappen: (120 + 80 + 100 + 100) / 4; Kleding: (60 + 0) / 2; Cadeaus: window starts at the September assignment.
  assert.deepEqual(to(plan(data, DEC, 'average_spent')), { 1: 10_000, 2: 3_000, 3: 3_000 });
});

test('reduce overfunding: refill counts the carry, set aside the assigned amount; works on snoozed and yearly targets', () => {
  const data = makeData({
    categories: [
      { id: 1, name: 'Boodschappen' }, { id: 2, name: 'Onderhoud' }, { id: 3, name: 'Kapper' }, { id: 4, name: 'Belasting' },
      { id: 5, name: 'Diversen' }, { id: 6, name: 'Buffer' }, { id: 7, name: 'Precies' },
    ],
    income: { '2026-11': 1_000_000 },
    alloc: {
      '2026-11': { 1: 15_000, 6: 120_000 },
      [DEC]: { 1: 40_000, 2: 16_000, 3: 13_000, 4: 8_000, 5: 50_000, 7: 10_000 },
    },
    targets: [
      { categoryId: 1, behavior: 'refill', amountCents: 40_000 },                                   // carry 150 + 400: 150 too much
      { categoryId: 2, amountCents: 10_000 },                                                       // 160 assigned: 60 too much
      { categoryId: 3, amountCents: 10_000 },                                                       // snoozed, 30 too much
      { categoryId: 4, cadence: 'yearly', amountCents: 60_000, dueDate: '2027-11-30', createdMonth: DEC }, // 50 a month
      { categoryId: 6, type: 'balance', cadence: null, behavior: null, amountCents: 100_000 },     // 1.200 of 1.000
      { categoryId: 7, amountCents: 10_000 },                                                       // exactly funded
    ],
    snoozes: [`3:${DEC}`],
  });
  assert.deepEqual(plan(data, DEC, 'reduce_overfunding'), [
    { categoryId: 1, fromCents: 40_000, toCents: 25_000 },
    { categoryId: 2, fromCents: 16_000, toCents: 10_000 },
    { categoryId: 3, fromCents: 13_000, toCents: 10_000 },
    { categoryId: 4, fromCents: 8_000, toCents: 5_000 },
    { categoryId: 6, fromCents: 0, toCents: -20_000 },
  ]);
});

test('reset available: Assigned minus Available for positive balances only; refused in future months', () => {
  const data = makeData({
    categories: [{ id: 1, name: 'Uit eten' }, { id: 2, name: 'Kleding' }, { id: 3, name: 'Sparen' }, { id: 4, name: 'Leeg' }],
    alloc: { '2026-11': { 3: 5_000 }, [DEC]: { 1: 10_000, 2: 1_000 } },
    activity: { [DEC]: { 1: -2_500, 2: -3_000 } },
  });
  const p = plan(data, DEC, 'reset_available');
  // Uit eten keeps what was spent; Kleding is overspent and untouched; Sparen's carry goes back (Assigned negative).
  assert.deepEqual(p, [
    { categoryId: 1, fromCents: 10_000, toCents: 2_500 },
    { categoryId: 3, fromCents: 0, toCents: -5_000 },
  ]);
  const after = computeBudget(apply(data, DEC, p), DEC);
  assert.deepEqual([1, 2, 3, 4].map((id) => cell(after, DEC, id).available), [0, -2_000, 0, 0]);
  assert.throws(() => plan(data, '2027-01', 'reset_available'), /toekomstige maand/);
  // A past month is allowed.
  assert.deepEqual(plan(data, '2026-11', 'reset_available'), [{ categoryId: 3, fromCents: 5_000, toCents: 0 }]);
});

test('reset assigned: sets Assigned to 0 (spent money becomes overspending); hidden only when selected', () => {
  const data = makeData({
    categories: [{ id: 1, name: 'Uit eten' }, { id: 2, name: 'Oud', hidden: true }],
    alloc: { [DEC]: { 1: 10_000, 2: 4_000 } },
    activity: { [DEC]: { 1: -2_500 } },
  });
  const p = plan(data, DEC, 'reset_assigned');
  assert.deepEqual(p, [{ categoryId: 1, fromCents: 10_000, toCents: 0 }]);
  assert.equal(cell(computeBudget(apply(data, DEC, p), DEC), DEC, 1).available, -2_500);
  assert.deepEqual(plan(data, DEC, 'reset_assigned', [1, 2]), [
    { categoryId: 1, fromCents: 10_000, toCents: 0 },
    { categoryId: 2, fromCents: 4_000, toCents: 0 },
  ]);
});

test('hidden categories are excluded from every plan-wide strategy', () => {
  const data = makeData({
    categories: [{ id: 1, name: 'Oud', hidden: true }],
    income: { '2026-11': 100_000 },
    alloc: { '2026-11': { 1: 9_000 }, [DEC]: { 1: 5_000 } },
    activity: { '2026-11': { 1: -9_000 }, [DEC]: { 1: -1_000 } },
    targets: [{ categoryId: 1, amountCents: 50_000 }],
  });
  const strategies: AutoAssignStrategy[] = [
    'underfunded', 'assigned_last_month', 'spent_last_month', 'average_assigned', 'average_spent',
    'reduce_overfunding', 'reset_available', 'reset_assigned',
  ];
  for (const s of strategies) assert.deepEqual(plan(data, DEC, s), [], s);
  assert.equal(plan(data, DEC, 'assigned_last_month', [1]).length, 1);
});

test('input checks: unknown strategy and invalid month are refused (status 400); months before the start plan nothing', () => {
  const data = makeData({ categories: [{ id: 1 }], alloc: { [DEC]: { 1: 1_000 } } });
  const comp = computeBudget(data, DEC);
  assert.throws(() => planAutoAssign(comp, DEC, 'everything' as AutoAssignStrategy), (e: Error & { status?: number }) => e.status === 400 && /Onbekende/.test(e.message));
  assert.throws(() => planAutoAssign(comp, '2026-13', 'reset_assigned'), /Ongeldige maand/);
  assert.deepEqual(planAutoAssign(comp, '2026-05', 'reset_assigned'), []);
  // The plan is pure: computing it twice gives the same result and leaves the computation untouched.
  const before = JSON.stringify([...comp.months.get(DEC)!.categories]);
  assert.deepEqual(planAutoAssign(comp, DEC, 'reset_assigned'), planAutoAssign(comp, DEC, 'reset_assigned'));
  assert.equal(JSON.stringify([...comp.months.get(DEC)!.categories]), before);
});
