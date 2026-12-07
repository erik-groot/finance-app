import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetMonth, budgetSummary, computeBudget, getStartMonth, loadBudgetData } from '../../server/budget/engine.ts';
import { planAutoAssign } from '../../server/budget/autoassign.ts';
import {
  TODAY, account, assign, budgetBalance, budgetDb, category, cell, group, monthOf, setStart, setTarget, totalAvailable, transfer, tx,
} from './helpers.ts';
import type { Db } from '../../server/db/db.ts';
import { run } from '../../server/db/db.ts';
import { balanceOn } from '../../server/ledger/balances.ts';
import type { BudgetMonthResponse } from '../../shared/types.ts';

function findRow(r: BudgetMonthResponse, id: number) {
  for (const g of r.groups) for (const c of g.categories) if (c.id === id) return c;
  throw new Error(`no row ${id}`);
}

function rowsSum(r: BudgetMonthResponse): number {
  let s = r.uncategorized.availableCents;
  for (const g of r.groups) for (const c of g.categories) s += c.availableCents;
  return s;
}

// ---------- worked example (ux__design_recommendations_for_clone.md) ----------

function workedExample() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const income = group(db, 'Inkomsten', 'income', 0);
  const fixed = group(db, 'Vaste lasten', 'expense', 1);
  const daily = group(db, 'Dagelijks', 'expense', 2);
  const saving = group(db, 'Sparen', 'expense', 3);
  const salaris = category(db, income, 'Salaris');
  const huur = category(db, fixed, 'Huur');
  const boodschappen = category(db, daily, 'Boodschappen', { sortOrder: 0 });
  const uitEten = category(db, daily, 'Uit eten', { sortOrder: 1 });
  const vakantie = category(db, saving, 'Vakantie');

  tx(db, checking, '2026-10-31', 100_000);                                   // opening balance (before the start)
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-24', 300_000, { categoryId: salaris });
  assign(db, '2026-11', huur, 120_000);
  assign(db, '2026-11', boodschappen, 50_000);
  assign(db, '2026-11', uitEten, 15_000);
  assign(db, '2026-11', vakantie, 20_000);
  tx(db, checking, '2026-11-01', -120_000, { categoryId: huur });
  tx(db, checking, '2026-11-07', -20_000, { categoryId: boodschappen });
  tx(db, checking, '2026-11-14', -20_000, { categoryId: boodschappen });
  tx(db, checking, '2026-11-21', -16_000, { categoryId: boodschappen });
  tx(db, checking, '2026-11-12', -9_000, { categoryId: uitEten });
  tx(db, checking, '2026-12-01', 300_000, { categoryId: salaris });
  return { db, checking, salaris, huur, boodschappen, uitEten, vakantie };
}

function addExampleTargets(db: Db, ids: { huur: number; boodschappen: number; uitEten: number; vakantie: number }) {
  setTarget(db, ids.huur, { type: 'need', cadence: 'monthly', behavior: 'set_aside', amountCents: 120_000 });
  setTarget(db, ids.boodschappen, { type: 'need', cadence: 'weekly', behavior: 'refill', amountCents: 12_500, day: 6 });
  setTarget(db, ids.uitEten, { type: 'need', cadence: 'monthly', behavior: 'refill', amountCents: 15_000 });
  setTarget(db, ids.vakantie, { type: 'need', cadence: 'monthly', behavior: 'set_aside', amountCents: 20_000 });
}

function applyPlan(db: Db, month: string, plan: Array<{ categoryId: number; toCents: number }>) {
  for (const p of plan) assign(db, month, p.categoryId, p.toCents);
}

test('worked example: November start month (opening balance, overspending left uncovered)', () => {
  const { db, huur, boodschappen, uitEten, vakantie } = workedExample();
  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.startMonth, '2026-11');
  assert.equal(nov.currentMonth, '2026-12');
  assert.equal(nov.editable, false);
  assert.equal(nov.beforeStart, false);
  assert.deepEqual(nov.rta, {
    leftoverCents: 0,
    incomeCents: 400_000,
    startingBalanceCents: 100_000,
    adjustmentCents: 0,
    cashOverspentPrevCents: 0,
    assignedCents: 205_000,
    assignedInFutureCents: 0,
    uncategorizedIncomeCents: 0,
  });
  assert.equal(nov.readyToAssignCents, 195_000);
  const h = findRow(nov, huur);
  const b = findRow(nov, boodschappen);
  const u = findRow(nov, uitEten);
  const v = findRow(nov, vakantie);
  assert.deepEqual([h.availableCents, b.availableCents, u.availableCents, v.availableCents], [0, -6_000, 6_000, 20_000]);
  assert.deepEqual([h.state, b.state, u.state, v.state], ['zero', 'overspent', 'funded', 'funded']);
  assert.equal(b.cashOverspentCents, 6_000);
  assert.equal(b.hint, '€ 60 te veel uitgegeven');
  assert.equal(h.hint, 'Toegewezen € 1.200 · besteed € 1.200');
  assert.equal(u.hint, 'Toegewezen € 150 · besteed € 90');
  assert.equal(nov.counts.overspent, 1);
  assert.deepEqual(nov.totals, { carryCents: 0, assignedCents: 205_000, activityCents: -185_000, availableCents: 20_000 });
});

test('worked example: December rollover, targets, Nog nodig and the account identity', () => {
  const ex = workedExample();
  const { db, huur, boodschappen, uitEten, vakantie } = ex;
  addExampleTargets(db, ex);

  const dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.editable, true);
  assert.deepEqual(
    [huur, boodschappen, uitEten, vakantie].map((id) => findRow(dec, id).carryCents),
    [0, 0, 6_000, 20_000],                                                       // -60 shows as 0, positives roll over
  );
  assert.equal(dec.rta.leftoverCents, 195_000);
  assert.equal(dec.rta.incomeCents, 300_000);
  assert.equal(dec.rta.startingBalanceCents, 0);
  assert.equal(dec.rta.cashOverspentPrevCents, 6_000);
  assert.equal(dec.readyToAssignCents, 489_000);
  assert.deepEqual(
    [huur, boodschappen, uitEten, vakantie].map((id) => findRow(dec, id).progress?.underfundedCents),
    [120_000, 50_000, 9_000, 20_000],
  );
  assert.equal(dec.underfundedTotalCents, 199_000);
  assert.equal(dec.costToBeMeCents, 205_000);
  assert.equal(findRow(dec, boodschappen).hint, '€ 500 nodig voor 5 dec');     // first Saturday
  assert.equal(findRow(dec, huur).hint, '€ 1.200 nodig');                      // end of month: no date
  assert.equal(findRow(dec, uitEten).hint, '€ 90 nodig');
  assert.equal(findRow(dec, vakantie).hint, '€ 200 nodig');
  assert.equal(findRow(dec, uitEten).state, 'underfunded');
  assert.equal(dec.counts.underfunded, 4);

  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  const plan = planAutoAssign(comp, '2026-12', 'underfunded');
  assert.deepEqual(plan, [
    { categoryId: huur, fromCents: 0, toCents: 120_000 },
    { categoryId: boodschappen, fromCents: 0, toCents: 50_000 },
    { categoryId: uitEten, fromCents: 0, toCents: 9_000 },
    { categoryId: vakantie, fromCents: 0, toCents: 20_000 },
  ]);
  applyPlan(db, '2026-12', plan);

  const after = budgetMonth(db, '2026-12', TODAY);
  assert.equal(after.readyToAssignCents, 290_000);
  assert.equal(after.underfundedTotalCents, 0);
  assert.equal(after.totals.availableCents, 225_000);
  assert.equal(budgetBalance(db, TODAY), 515_000);
  assert.equal(after.totals.availableCents + after.readyToAssignCents, 515_000);
  for (const id of [huur, boodschappen, uitEten, vakantie]) {
    assert.equal(findRow(after, id).state, 'funded');
    assert.equal(findRow(after, id).hint, 'Doel gehaald');
  }
});

test('worked example: Nog nodig with too little RTA funds by tier and gives the last category a partial amount', () => {
  const ex = workedExample();
  const { db, huur, boodschappen } = ex;
  addExampleTargets(db, ex);
  assign(db, '2027-01', huur, 429_000);                                        // leaves 600 in December
  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  assert.equal(monthOf(comp, '2026-12').rta, 60_000);
  const plan = planAutoAssign(comp, '2026-12', 'underfunded');
  // Tier 2: the weekly Boodschappen (Saturdays 5, 12, 19, 26) first, then tier 3 in display order: Huur gets the rest.
  assert.deepEqual(plan, [
    { categoryId: huur, fromCents: 0, toCents: 10_000 },
    { categoryId: boodschappen, fromCents: 0, toCents: 50_000 },
  ]);
});

test('worked example: assigning ahead into January, then overspending in December shows only in January', () => {
  const ex = workedExample();
  const { db, huur, boodschappen, uitEten, vakantie, checking } = ex;
  addExampleTargets(db, ex);
  applyPlan(db, '2026-12', planAutoAssign(computeBudget(loadBudgetData(db, TODAY), '2026-12'), '2026-12', 'underfunded'));
  assign(db, '2027-01', huur, 120_000);
  assign(db, '2027-01', vakantie, 170_000);

  let dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.readyToAssignCents, 0);                                      // "Alles toegewezen"
  assert.equal(dec.rta.assignedInFutureCents, 290_000);
  assert.deepEqual(dec.future, [{ month: '2027-01', assignedCents: 290_000, readyToAssignCents: 0 }]);
  assert.deepEqual(dec.months, ['2026-11', '2026-12', '2027-01', '2027-02']);
  let jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(jan.readyToAssignCents, 0);
  assert.equal(jan.ageOfMoneyDays, null);                                       // future month
  assert.deepEqual(jan.future, []);
  // Viewed from a future month a refill target ignores the carry: Uit eten asks the full 150 again.
  assert.equal(findRow(jan, uitEten).carryCents, 15_000);
  assert.equal(findRow(jan, uitEten).progress?.underfundedCents, 15_000);

  // Boodschappen spends 40 more than it has.
  tx(db, checking, '2026-12-02', -54_000, { categoryId: boodschappen });
  dec = budgetMonth(db, '2026-12', TODAY);
  jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(findRow(dec, boodschappen).availableCents, -4_000);
  assert.equal(findRow(dec, boodschappen).state, 'overspent');
  assert.equal(dec.readyToAssignCents, 0);                                      // December stays at 0
  assert.equal(jan.readyToAssignCents, -4_000);                                 // January goes red
  assert.equal(jan.rta.cashOverspentPrevCents, 4_000);
  assert.deepEqual(dec.future, [{ month: '2027-01', assignedCents: 290_000, readyToAssignCents: -4_000 }]);

  const balance = budgetBalance(db, TODAY);
  assert.equal(balance, 461_000);
  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  assert.equal(monthOf(comp, '2026-12').x + totalAvailable(comp, '2026-12'), balance);
  assert.equal(totalAvailable(comp, '2027-01') + monthOf(comp, '2027-01').rta, balance);
  assert.equal(rowsSum(jan) + jan.readyToAssignCents, balance);
});

// ---------- classification (§2) ----------

function classificationFixture() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const loan = account(db, { name: 'Lening', type: 'loan' });
  const income = group(db, 'Inkomsten', 'income');
  const daily = group(db, 'Dagelijks', 'expense', 1);
  const own = group(db, 'Overboekingen', 'transfer', 9);
  const salaris = category(db, income, 'Salaris');
  const boodschappen = category(db, daily, 'Boodschappen');
  const sparen = category(db, daily, 'Sparen & beleggen');
  const eigen = category(db, own, 'Eigen rekening');

  // Before the start: only the opening balance.
  tx(db, checking, '2026-11-15', 100_000);
  tx(db, card, '2026-11-20', -2_000, { categoryId: boodschappen });
  setStart(db, '2026-12');

  tx(db, checking, '2026-12-01', 300_000, { categoryId: salaris });                      // income
  tx(db, checking, '2026-12-01', -5_000, { categoryId: boodschappen });                  // activity
  tx(db, checking, '2026-12-02', 1_000, { categoryId: boodschappen });                   // refund: positive activity
  transfer(db, checking, savings, '2026-12-01', 50_000);                                 // neutral
  transfer(db, checking, card, '2026-12-01', 20_000);                                    // card settlement: neutral
  tx(db, card, '2026-12-01', -3_000, { categoryId: boodschappen });                      // card purchase: activity
  tx(db, checking, '2026-12-01', -10_000, { categoryId: sparen, transferAccountId: invest }); // to tracking, categorised
  tx(db, checking, '2026-12-01', -7_000, { transferAccountId: invest });                // to tracking, no category: U
  tx(db, checking, '2026-12-01', -2_000, { categoryId: eigen, transferAccountId: loan }); // transfer category off-budget: U
  tx(db, checking, '2026-12-02', 1_500);                                                 // uncategorised inflow: U
  tx(db, checking, '2026-12-02', -800);                                                  // uncategorised outflow: U
  tx(db, checking, '2026-12-01', -300, { categoryId: boodschappen, isTransfer: true });  // transfer, unknown side: activity
  tx(db, savings, '2026-12-01', -4_000, { transferAccountId: checking });               // own transfer with an income
  tx(db, checking, '2026-12-01', 4_000, { categoryId: salaris, transferAccountId: savings }); // category: still neutral
  tx(db, checking, '2026-12-02', -999, { categoryId: boodschappen, status: 'pending' }); // pending: ignored
  tx(db, checking, '2026-12-10', -5_000, { categoryId: boodschappen });                  // future-dated: ignored
  tx(db, invest, '2026-12-01', 10_000, { transferAccountId: checking });                 // tracking side: ignored
  tx(db, invest, '2026-12-01', -100_000, { description: 'Aankoop fonds' });              // tracking: ignored
  tx(db, invest, '2026-12-01', 5_000, { categoryId: salaris, description: 'Dividend' }); // tracking, income cat: ignored
  return { db, checking, savings, card, invest, salaris, boodschappen, sparen, eigen };
}

test('classification: income, activity, U, neutral transfers and ignored rows', () => {
  const { db, boodschappen, sparen } = classificationFixture();
  const data = loadBudgetData(db, TODAY);
  assert.equal(data.openingBalanceCents, 98_000);
  assert.equal(data.income.get('2026-12'), 300_000);
  assert.equal(data.activity.get('2026-12')?.get(boodschappen), -7_300);
  assert.equal(data.activity.get('2026-12')?.get(sparen), -10_000);
  assert.deepEqual(data.uncategorized.get('2026-12'), { cents: -8_300, count: 4, inflow: 1_500 }); // inflow: only the uncategorised € 15 (no transfers)

  const dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.rta.incomeCents, 398_000);
  assert.equal(dec.rta.startingBalanceCents, 98_000);
  assert.deepEqual(dec.uncategorized, { activityCents: -8_300, availableCents: -8_300, count: 4 });
  assert.equal(dec.readyToAssignCents, 398_000);
  // Only the expense group is listed.
  assert.deepEqual(dec.groups.map((g) => g.name), ['Dagelijks']);

  const balance = budgetBalance(db, TODAY);
  assert.equal(balance, 372_400);
  assert.equal(dec.readyToAssignCents + rowsSum(dec), balance);

  // Next month: all December overspending (including U) is deducted from RTA.
  const jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(jan.rta.cashOverspentPrevCents, 7_300 + 10_000 + 8_300);
  assert.equal(jan.readyToAssignCents, 372_400);
  assert.deepEqual(jan.uncategorized, { activityCents: 0, availableCents: 0, count: 0 });
});

test('uncategorised inflow sits in U and rolls over instead of entering RTA', () => {
  const db = budgetDb();
  const checking = account(db);
  const g = group(db, 'Dagelijks');
  category(db, g, 'Boodschappen');
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-10', 2_500, { description: 'Tikkie' });
  const comp = computeBudget(loadBudgetData(db, TODAY), '2027-01');
  assert.equal(monthOf(comp, '2026-11').rta, 0);
  assert.deepEqual(monthOf(comp, '2026-11').uncategorized, { carry: 0, assigned: 0, activity: 2_500, available: 2_500, cashOverspent: 0, count: 1 });
  assert.equal(monthOf(comp, '2026-12').uncategorized.carry, 2_500);
  assert.equal(monthOf(comp, '2026-12').uncategorized.available, 2_500);
  assert.equal(monthOf(comp, '2027-01').uncategorized.available, 2_500);
  assert.equal(monthOf(comp, '2026-12').rta, 0);
  // An uncategorised outflow later eats into it; beyond zero it is cash overspending.
  tx(db, checking, '2026-12-01', -4_000);
  const c2 = computeBudget(loadBudgetData(db, TODAY), '2027-01');
  assert.equal(monthOf(c2, '2026-12').uncategorized.available, -1_500);
  assert.equal(monthOf(c2, '2026-12').cashOS, 1_500);
  assert.equal(monthOf(c2, '2027-01').uncategorized.carry, 0);
  assert.equal(monthOf(c2, '2027-01').rta, -1_500);
});

test('tracking accounts, pending, future-dated rows and transfers between budget accounts change nothing', () => {
  const { db, checking, savings, card, invest, boodschappen } = classificationFixture();
  const before = computeBudget(loadBudgetData(db, TODAY), '2027-02');
  transfer(db, checking, savings, '2026-12-02', 12_345);
  transfer(db, savings, card, '2026-12-02', 1_000);
  tx(db, checking, '2026-12-02', -7_777, { categoryId: boodschappen, status: 'pending' });
  tx(db, checking, '2026-12-03', -8_888, { categoryId: boodschappen });
  tx(db, checking, '2027-01-15', 99_999);
  tx(db, invest, '2026-12-02', -55_555, { categoryId: boodschappen });
  const loan = account(db, { type: 'loan' });
  tx(db, loan, '2026-12-02', -66_666);
  const after = computeBudget(loadBudgetData(db, TODAY), '2027-02');
  assert.deepEqual(after.months, before.months);
});

test('a transfer to a tracking account with an expense category is activity; a start month later moves the opening balance', () => {
  const { db, sparen, checking } = classificationFixture();
  const dec = budgetMonth(db, '2026-12', TODAY);
  const row = findRow(dec, sparen);
  assert.equal(row.activityCents, -10_000);
  assert.equal(row.state, 'overspent');
  assert.equal(row.hint, '€ 100 te veel uitgegeven');
  // Opening balance = balances on the day before the start month (here: everything before December).
  setStart(db, '2026-11');
  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.rta.startingBalanceCents, 0);
  assert.equal(nov.rta.incomeCents, 0);
  assert.equal(nov.uncategorized.activityCents, 100_000);                       // the uncategorised November inflow
  void checking;
});

test('opening balance from balance snapshots (credit card negative); the identity holds against balanceOn', () => {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const income = group(db, 'Inkomsten', 'income');
  const daily = group(db, 'Dagelijks', 'expense', 1);
  const salaris = category(db, income, 'Salaris');
  const boodschappen = category(db, daily, 'Boodschappen');
  const snap = (acct: number, date: string, cents: number) =>
    run(db, `INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, 'bank')`, acct, date, cents);
  snap(checking, '2026-10-31', 150_000);
  snap(savings, '2026-10-31', 400_000);
  snap(card, '2026-10-31', -50_000);                                           // card debt at the start
  snap(invest, '2026-10-31', 900_000);                                         // tracking: not in the budget
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-24', 300_000, { categoryId: salaris });
  tx(db, card, '2026-11-10', -20_000, { categoryId: boodschappen });
  transfer(db, checking, card, '2026-11-28', 70_000);                          // card settled in full: neutral
  transfer(db, checking, savings, '2026-12-01', 100_000);
  tx(db, checking, '2026-12-02', -5_000, { categoryId: boodschappen });
  assign(db, '2026-11', boodschappen, 30_000);

  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.rta.startingBalanceCents, 150_000 + 400_000 - 50_000);
  assert.equal(nov.rta.incomeCents, 500_000 + 300_000);
  const balances = [checking, savings, card].reduce((s, a) => s + balanceOn(db, a, TODAY).cents, 0);
  assert.equal(balanceOn(db, card, TODAY).cents, 0);
  assert.equal(balances, 150_000 + 400_000 - 50_000 + 300_000 - 20_000 - 5_000);
  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  assert.equal(monthOf(comp, '2026-12').x + totalAvailable(comp, '2026-12'), balances);
  const dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.readyToAssignCents + rowsSum(dec), balances);
});

// ---------- YNAB behaviours (§4) ----------

function simple(start = '2026-12') {
  const db = budgetDb();
  const checking = account(db);
  const inc = group(db, 'Inkomsten', 'income');
  const g = group(db, 'Uitgaven', 'expense', 1);
  const salaris = category(db, inc, 'Salaris');
  const a = category(db, g, 'A', { sortOrder: 0 });
  const b = category(db, g, 'B', { sortOrder: 1 });
  setStart(db, start);
  const comp = (through = '2027-03') => computeBudget(loadBudgetData(db, TODAY), through);
  return { db, checking, salaris, a, b, comp };
}

test('future assignment keeps the current month at 0; the shortfall shows in the future month', () => {
  const { db, checking, salaris, a, comp } = simple();
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2026-12', a, 20_000);
  assign(db, '2027-01', a, 100_000);
  const c = comp();
  assert.equal(monthOf(c, '2026-12').x, 80_000);
  assert.equal(monthOf(c, '2026-12').d, 100_000);
  assert.equal(monthOf(c, '2026-12').assignedInFuture, 80_000);
  assert.equal(monthOf(c, '2026-12').rta, 0);
  assert.equal(monthOf(c, '2027-01').rta, -20_000);
  const r = budgetMonth(db, '2026-12', TODAY);
  assert.equal(r.readyToAssignCents, 0);
  assert.equal(r.rta.assignedInFutureCents, 80_000);
  assert.deepEqual(r.future, [{ month: '2027-01', assignedCents: 100_000, readyToAssignCents: -20_000 }]);
});

test('assigning more now while RTA is 0 because of future assignments lowers the future month', () => {
  const { db, checking, salaris, a, b, comp } = simple();
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2027-01', a, 100_000);
  assert.equal(monthOf(comp(), '2026-12').rta, 0);
  assign(db, '2026-12', b, 10_000);
  const c = comp();
  assert.equal(monthOf(c, '2026-12').rta, 0);
  assert.equal(monthOf(c, '2027-01').rta, -10_000);
});

test('new income fills a negative future month first, then shows in the current month', () => {
  const { db, checking, salaris, a, comp } = simple();
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2026-12', a, 30_000);
  assign(db, '2027-01', a, 100_000);
  let c = comp();
  assert.deepEqual([monthOf(c, '2026-12').rta, monthOf(c, '2027-01').rta], [0, -30_000]);
  tx(db, checking, '2026-12-02', 25_000, { categoryId: salaris });
  c = comp();
  assert.deepEqual([monthOf(c, '2026-12').rta, monthOf(c, '2027-01').rta], [0, -5_000]);
  tx(db, checking, '2026-12-02', 15_000, { categoryId: salaris });
  c = comp();
  assert.deepEqual([monthOf(c, '2026-12').rta, monthOf(c, '2027-01').rta], [10_000, 10_000]);
});

test('see-saw: uncovered current-month overspending lowers next month only; covering fixes both', () => {
  const { db, checking, salaris, a, b, comp } = simple();
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2026-12', a, 30_000);
  tx(db, checking, '2026-12-02', -50_000, { categoryId: a });
  let c = comp();
  assert.equal(cell(c, '2026-12', a).available, -20_000);
  assert.equal(monthOf(c, '2026-12').rta, 70_000);                             // not lowered this month
  assert.equal(monthOf(c, '2027-01').rta, 50_000);                             // lowered next month
  assert.equal(monthOf(c, '2027-01').cashOSPrev, 20_000);
  assert.equal(cell(c, '2027-01', a).carry, 0);
  // Assign everything this month: next month goes negative.
  assign(db, '2026-12', b, 70_000);
  c = comp();
  assert.deepEqual([monthOf(c, '2026-12').rta, monthOf(c, '2027-01').rta], [0, -20_000]);
  // Cover the overspending from B: both months at 0.
  assign(db, '2026-12', b, 50_000);
  assign(db, '2026-12', a, 50_000);
  c = comp();
  assert.deepEqual([monthOf(c, '2026-12').rta, monthOf(c, '2027-01').rta], [0, 0]);
});

test('RTA(L) = X(L) in the furthest assigned month, and stays X afterwards', () => {
  const { db, checking, salaris, a, b, comp } = simple();
  tx(db, checking, '2026-12-01', 500_000, { categoryId: salaris });
  assign(db, '2026-12', a, 100_000);
  assign(db, '2027-01', a, 100_000);
  assign(db, '2027-02', b, 50_000);
  assign(db, '2027-03', a, 120_000);
  const c = comp('2027-06');
  assert.equal(c.furthestAllocationMonth, '2027-03');
  assert.equal(monthOf(c, '2027-03').rta, monthOf(c, '2027-03').x);
  assert.equal(monthOf(c, '2027-03').rta, 130_000);
  for (const m of ['2027-04', '2027-05', '2027-06']) assert.equal(monthOf(c, m).rta, 130_000);
  assert.equal(monthOf(c, '2026-12').rta, 130_000);                            // 400k left, 270k assigned ahead
  assert.equal(monthOf(c, '2026-12').assignedInFuture, 270_000);
});

test('negative RTA is allowed', () => {
  const { db, checking, salaris, a, comp } = simple();
  tx(db, checking, '2026-12-01', 10_000, { categoryId: salaris });
  assign(db, '2026-12', a, 16_000);
  const c = comp();
  assert.equal(monthOf(c, '2026-12').rta, -6_000);
  assert.equal(budgetMonth(db, '2026-12', TODAY).readyToAssignCents, -6_000);
});

test('D is the prefix maximum of future assignments (a negative future month does not hide an earlier one)', () => {
  const { db, checking, salaris, a, comp } = simple();
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2027-01', a, 50_000);
  assign(db, '2027-02', a, -20_000);
  const c = comp();
  assert.equal(monthOf(c, '2026-12').d, 50_000);
  assert.equal(monthOf(c, '2026-12').rta, 50_000);
  assert.equal(monthOf(c, '2027-01').d, 0);
  assert.equal(monthOf(c, '2027-01').rta, 50_000);
  assert.equal(monthOf(c, '2027-02').rta, 70_000);
});

test('a change in a past month flows through X into every later month, never earlier', () => {
  const { db, checking, salaris, a, comp } = simple('2026-09');
  tx(db, checking, '2026-09-25', 100_000, { categoryId: salaris });
  assign(db, '2026-10', a, 20_000);
  const before = comp();
  tx(db, checking, '2026-10-20', -30_000, { categoryId: a });               // forgotten October expense
  const after = comp();
  assert.equal(monthOf(after, '2026-09').x, monthOf(before, '2026-09').x);
  assert.equal(monthOf(after, '2026-10').x, monthOf(before, '2026-10').x);  // overspending hits the next month
  for (const m of ['2026-11', '2026-12', '2027-01']) {
    assert.equal(monthOf(after, m).x, monthOf(before, m).x - 10_000, m);
  }
});

// ---------- start month, onboarding, response details ----------

test('not started: everything zero, startMonth = current month, onboarding flag', () => {
  const db = budgetDb();
  const checking = account(db);
  const g = group(db, 'Dagelijks');
  const c = category(db, g, 'Boodschappen');
  tx(db, checking, '2026-11-02', 50_000);
  tx(db, checking, '2026-12-01', -1_000, { categoryId: c });
  assert.equal(getStartMonth(db), null);
  const r = budgetMonth(db, '2026-12', TODAY);
  assert.equal(r.startMonth, '2026-12');
  assert.equal(r.readyToAssignCents, 0);
  assert.equal(r.rta.incomeCents, 0);
  assert.equal(findRow(r, c).activityCents, 0);
  assert.equal(findRow(r, c).state, 'zero');
  assert.equal(r.uncategorized.count, 0);
  assert.deepEqual(r.months, ['2026-12', '2027-01']);
  assert.equal(r.ageOfMoneyDays, null);
  assert.equal(r.editable, true);
  assert.equal(r.beforeStart, false);
  const s = budgetSummary(db, TODAY);
  assert.equal(s.started, false);
  assert.equal(s.readyToAssignCents, 0);
  assert.equal(s.nextMonthFundedPct, null);
});

test('getStartMonth: the setting wins; otherwise the earliest allocation month', () => {
  const db = budgetDb();
  const g = group(db, 'Dagelijks');
  const c = category(db, g, 'Boodschappen');
  const inc = group(db, 'Inkomsten', 'income');
  const salaris = category(db, inc, 'Salaris');
  assign(db, '2026-03', salaris, 5_000);                                       // not an envelope: ignored
  assign(db, '2026-05', c, 0);                                                 // zero: ignored
  assign(db, '2026-07', c, 10_000);
  assign(db, '2026-09', c, 10_000);
  assert.equal(getStartMonth(db), '2026-07');
  const r = budgetMonth(db, '2026-12', TODAY);
  assert.equal(r.startMonth, '2026-07');
  assert.equal(budgetSummary(db, TODAY).started, false);
  setStart(db, '2026-08');
  assert.equal(getStartMonth(db), '2026-08');
  // Allocations before the start month are ignored.
  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  assert.equal(comp.startMonth, '2026-08');
  assert.equal(monthOf(comp, '2026-08').x, 0);
  assert.equal(monthOf(comp, '2026-09').x, -10_000);
  assert.equal(budgetSummary(db, TODAY).started, true);
});

test('budgetMonth: display order, hidden categories flagged and kept in sums, counts, months before the start', () => {
  const db = budgetDb();
  const checking = account(db);
  const inc = group(db, 'Inkomsten', 'income', 0);
  const g2 = group(db, 'Tweede', 'expense', 2);
  const g1 = group(db, 'Eerste', 'expense', 1);
  const salaris = category(db, inc, 'Salaris');
  const z = category(db, g1, 'Zeta', { sortOrder: 1 });
  const y = category(db, g1, 'Ypsilon', { sortOrder: 1 });
  const x = category(db, g1, 'Xylofoon', { sortOrder: 0 });
  const hidden = category(db, g2, 'Oud', { hidden: true, note: 'niet meer gebruiken', sortOrder: 1 });
  const w = category(db, g2, 'Wonen');
  setStart(db, '2026-12');
  tx(db, checking, '2026-12-01', 100_000, { categoryId: salaris });
  assign(db, '2026-12', hidden, 5_000);
  tx(db, checking, '2026-12-01', -8_000, { categoryId: hidden });             // hidden and overspent
  setTarget(db, hidden, { type: 'need', cadence: 'monthly', amountCents: 9_000 });
  setTarget(db, w, { type: 'need', cadence: 'monthly', amountCents: 4_000 });
  setTarget(db, z, { type: 'need', cadence: 'monthly', amountCents: 1_000 });
  assign(db, '2026-12', z, 3_000);                                             // overfunded by 20
  const r = budgetMonth(db, '2026-12', TODAY);
  assert.deepEqual(r.groups.map((g) => g.name), ['Eerste', 'Tweede']);
  assert.deepEqual(r.groups[0].categories.map((c) => c.id), [x, y, z]);       // sort order, then name
  assert.deepEqual(r.groups[1].categories.map((c) => c.id), [w, hidden]);
  const h = findRow(r, hidden);
  assert.equal(h.hidden, true);
  assert.equal(h.note, 'niet meer gebruiken');
  assert.equal(h.availableCents, -3_000);
  assert.equal(r.groups[1].availableCents, -3_000);
  assert.equal(r.totals.availableCents, 0);
  assert.deepEqual(r.counts, { overspent: 0, underfunded: 1, overfunded: 1, snoozed: 0, hidden: 1 });
  assert.equal(r.underfundedTotalCents, 4_000);                                // hidden excluded
  assert.equal(r.costToBeMeCents, 9_000 + 4_000 + 1_000);
  assert.equal(r.readyToAssignCents, 92_000);
  assert.equal(r.readyToAssignCents + rowsSum(r), budgetBalance(db, TODAY));
  // A month before the start: all zero.
  const early = budgetMonth(db, '2026-10', TODAY);
  assert.equal(early.readyToAssignCents, 0);
  assert.equal(findRow(early, hidden).availableCents, 0);
  assert.equal(early.editable, false);
  assert.equal(early.beforeStart, true);
  assert.equal(r.beforeStart, false);
  assert.throws(() => budgetMonth(db, '2026-13', TODAY), /Ongeldige maand/);
});

test('budgetSummary: RTA, overspending, top underfunded and next month funding', () => {
  const db = budgetDb();
  const checking = account(db);
  const inc = group(db, 'Inkomsten', 'income');
  const g = group(db, 'Uitgaven', 'expense', 1);
  const salaris = category(db, inc, 'Salaris');
  const a = category(db, g, 'Huur', { sortOrder: 0, color: '#111111' });
  const b = category(db, g, 'Boodschappen', { sortOrder: 1, color: '#222222' });
  const c = category(db, g, 'Netflix', { sortOrder: 2 });
  const d = category(db, g, 'Kleding', { sortOrder: 3 });
  const e = category(db, g, 'Oud', { sortOrder: 4, hidden: true });
  setStart(db, '2026-12');
  tx(db, checking, '2026-12-01', 200_000, { categoryId: salaris });
  setTarget(db, a, { type: 'need', cadence: 'monthly', amountCents: 100_000 });
  setTarget(db, b, { type: 'need', cadence: 'monthly', amountCents: 40_000 });
  setTarget(db, c, { type: 'need', cadence: 'monthly', amountCents: 1_500, day: 27 });
  setTarget(db, d, { type: 'need', cadence: 'monthly', amountCents: 40_000 });
  setTarget(db, e, { type: 'need', cadence: 'monthly', amountCents: 99_000 });
  assign(db, '2026-12', a, 60_000);
  tx(db, checking, '2026-12-02', -5_000, { categoryId: d });                  // Kleding overspent
  assign(db, '2027-01', a, 100_000);
  assign(db, '2027-01', b, 10_000);
  const s = budgetSummary(db, TODAY);
  assert.equal(s.started, true);
  assert.equal(s.month, '2026-12');
  assert.equal(s.readyToAssignCents, 30_000);                                  // 140k left, 110k ahead
  assert.equal(s.overspentCount, 1);
  assert.equal(s.overspentCents, 5_000);
  assert.equal(s.underfundedTotalCents, 40_000 + 40_000 + 1_500 + 40_000 + 5_000);
  // "Nog nodig" = category need: Kleding needs its target (400) plus the 50 overspending; ties in display order.
  assert.deepEqual(s.topUnderfunded, [
    { categoryId: d, name: 'Kleding', color: '#8a8f98', underfundedCents: 45_000 },
    { categoryId: a, name: 'Huur', color: '#111111', underfundedCents: 40_000 },
    { categoryId: b, name: 'Boodschappen', color: '#222222', underfundedCents: 40_000 },
  ]);
  // January: required 100k + 40k + 1.5k + 40k = 181.5k; covered 100k + 10k.
  assert.equal(s.nextMonthFundedPct, 110_000 / 181_500);
});
