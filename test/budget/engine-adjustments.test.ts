// Balance adjustments (docs/BUDGET.md §4 "Saldocorrecties"): later balance snapshots and mirrored savings legs
// change the budget account balances without a counted row. They enter Inc(m) of their month, so §5 holds
// against balanceOn (what the Accounts page shows). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetMonth, computeBudget, loadBudgetData } from '../../server/budget/engine.ts';
import { all, run, type Db } from '../../server/db/db.ts';
import { balanceOn } from '../../server/ledger/balances.ts';
import { setSplits } from '../../server/ledger/splits.ts';
import type { BudgetMonthResponse } from '../../shared/types.ts';
import { TODAY, account, assign, budgetDb, category, group, monthOf, setStart, totalAvailable, tx } from './helpers.ts';

function snap(db: Db, accountId: number, date: string, cents: number, source: 'manual' | 'bank' | 'csv' = 'manual'): void {
  run(db, 'INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, ?)', accountId, date, cents, source);
}

/** Σ balanceOn over the budget accounts: the account side of §5. */
function budgetBalances(db: Db, date: string): number {
  return all<{ id: number }>(db, 'SELECT id FROM accounts WHERE on_budget = 1').reduce((s, a) => s + balanceOn(db, a.id, date).cents, 0);
}

/** The breakdown lines add up to RTA, with Saldocorrecties as its own line (not inside Inkomsten). */
function breakdownAddsUp(r: BudgetMonthResponse): void {
  const b = r.rta;
  assert.equal(
    b.leftoverCents + b.incomeCents + (b.adjustmentCents ?? 0) - b.cashOverspentPrevCents - b.assignedCents - b.assignedInFutureCents,
    r.readyToAssignCents,
    `breakdown of ${r.month}`,
  );
}

/** §5: X(c) + Σ Avail + Avail(U) = Σ balanceOn(today), and the same for the furthest month with RTA(L). */
function identityHolds(db: Db, today = TODAY): void {
  const comp = computeBudget(loadBudgetData(db, today), today.slice(0, 7));
  const cur = today.slice(0, 7);
  const balances = budgetBalances(db, today);
  assert.equal(monthOf(comp, cur).x + totalAvailable(comp, cur), balances, 'current month identity');
  assert.equal(totalAvailable(comp, comp.endMonth) + monthOf(comp, comp.endMonth).rta, balances, 'furthest month identity');
}

function base() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const inc = group(db, 'Inkomsten', 'income', 0);
  const g = group(db, 'Dagelijks', 'expense', 1);
  const salaris = category(db, inc, 'Salaris');
  const boodschappen = category(db, g, 'Boodschappen');
  return { db, checking, salaris, boodschappen };
}

test('a counted cash balance below the recorded one is a negative Saldocorrectie in its own month', () => {
  const { db, checking, salaris, boodschappen } = base();
  const cash = account(db, { name: 'Contant', type: 'cash' });
  tx(db, checking, '2026-10-15', 100_000);
  snap(db, cash, '2026-10-31', 20_000);                                        // € 200 in the wallet at the start
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-24', 300_000, { categoryId: salaris });
  assign(db, '2026-11', boodschappen, 50_000);
  tx(db, checking, '2026-11-10', -30_000, { categoryId: boodschappen });

  let dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.rta.adjustmentCents, 0);
  const before = dec.readyToAssignCents;
  identityHolds(db);

  // The user counts the wallet on 1 December: € 120, so € 80 went out in cash without being entered.
  snap(db, cash, '2026-12-01', 12_000);
  assert.equal(balanceOn(db, cash, TODAY).cents, 12_000);
  assert.deepEqual([...loadBudgetData(db, TODAY).adjustments!], [['2026-12', -8_000]]);
  dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.rta.adjustmentCents, -8_000);
  assert.equal(dec.rta.incomeCents, 0);                                        // not mixed into Inkomsten
  assert.equal(dec.readyToAssignCents, before - 8_000);                       // € 80 that does not exist can't be assigned
  breakdownAddsUp(dec);
  identityHolds(db);
  // November is untouched; January only sees it through X.
  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.rta.adjustmentCents, 0);
  assert.equal(nov.rta.startingBalanceCents, 120_000);
  const jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(jan.rta.adjustmentCents, 0);
  assert.equal(jan.rta.leftoverCents, dec.readyToAssignCents);
});

test('a mirrored transfer from a tracking account into a budget savings account reaches RTA; one from a budget account nets to zero', () => {
  const { db, checking, salaris } = base();
  const savings = account(db, { name: 'Spaar', type: 'savings' });          // not in PSD2: no own rows
  const joint = account(db, { name: 'Gezamenlijk', type: 'checking', onBudget: false });
  snap(db, savings, '2026-10-31', 400_000);
  tx(db, checking, '2026-10-20', 100_000);
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-24', 300_000, { categoryId: salaris });
  tx(db, joint, '2026-11-20', -50_000, { transferAccountId: savings });        // only the tracking leg exists
  tx(db, checking, '2026-11-25', -20_000, { transferAccountId: savings });     // only the checking leg exists (neutral)

  assert.equal(balanceOn(db, savings, TODAY).cents, 400_000 + 50_000 + 20_000);
  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.rta.startingBalanceCents, 500_000);
  assert.equal(nov.rta.adjustmentCents, 50_000);
  assert.equal(nov.rta.incomeCents, 500_000 + 300_000);
  assert.equal(nov.readyToAssignCents, 500_000 + 300_000 + 50_000);
  breakdownAddsUp(nov);
  identityHolds(db);
  assert.equal(budgetMonth(db, '2026-12', TODAY).rta.adjustmentCents, 0);
});

test('credit card: a bank snapshot with more debt than the rows show lowers RTA (balances counted negative)', () => {
  const { db, checking, salaris, boodschappen } = base();
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  snap(db, checking, '2026-10-31', 150_000, 'bank');
  snap(db, card, '2026-10-31', -50_000, 'bank');
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-24', 300_000, { categoryId: salaris });
  tx(db, card, '2026-11-10', -20_000, { categoryId: boodschappen });
  snap(db, card, '2026-11-30', -80_000, 'bank');                               // € 100 more debt, € 80 not in the rows

  const nov = budgetMonth(db, '2026-11', TODAY);
  assert.equal(nov.rta.adjustmentCents, -10_000);
  breakdownAddsUp(nov);
  identityHolds(db);
});

test('no snapshot before the start: a later snapshot sets the opening balance (walk-back), no adjustment until the next correction', () => {
  const { db, checking, salaris, boodschappen } = base();
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-05', 100_000, { categoryId: salaris });
  tx(db, checking, '2026-11-20', -30_000, { categoryId: boodschappen });
  snap(db, checking, '2026-11-30', 170_000, 'bank');                          // first known balance: opening was € 1.000

  let data = loadBudgetData(db, TODAY);
  assert.equal(data.openingBalanceCents, 100_000);
  assert.equal(data.adjustments!.size, 0);
  identityHolds(db);

  // The next bank balance is € 50 lower without a row: that difference is December's correction.
  snap(db, checking, '2026-12-01', 165_000, 'bank');
  data = loadBudgetData(db, TODAY);
  assert.equal(data.openingBalanceCents, 100_000);
  assert.deepEqual([...data.adjustments!], [['2026-12', -5_000]]);
  identityHolds(db);
});

test('split rows, pending rows, future-dated rows and transfers between budget accounts never create an adjustment', () => {
  const { db, checking, salaris, boodschappen } = base();
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  tx(db, checking, '2026-10-20', 100_000);
  setStart(db, '2026-11');
  const pay = tx(db, checking, '2026-11-24', 290_000);
  setSplits(db, pay, [{ categoryId: salaris, amountCents: 300_000 }, { categoryId: boodschappen, amountCents: -10_000 }]);
  tx(db, checking, '2026-11-26', -5_000, { categoryId: boodschappen, status: 'pending' });
  tx(db, checking, '2026-12-20', -7_000, { categoryId: boodschappen });       // scheduled (after today)
  tx(db, savings, '2026-11-02', 1_000);                                        // savings has own rows
  tx(db, checking, '2026-11-28', -40_000, { transferAccountId: savings });
  tx(db, savings, '2026-11-28', 40_000, { transferAccountId: checking });
  tx(db, card, '2026-11-12', -12_000, { categoryId: boodschappen });
  tx(db, checking, '2026-11-30', -12_000, { transferAccountId: card });
  tx(db, card, '2026-11-30', 12_000, { transferAccountId: checking });

  const data = loadBudgetData(db, TODAY);
  assert.equal(data.adjustments!.size, 0);
  const comp = computeBudget(data, '2027-02');
  for (const m of comp.monthList) assert.equal(monthOf(comp, m).adjustment, 0, m);
  identityHolds(db);
});

test('future months and a start month after today carry no adjustment', () => {
  const { db, checking } = base();
  const cash = account(db, { name: 'Contant', type: 'cash' });
  snap(db, cash, '2026-10-31', 20_000);
  tx(db, checking, '2026-11-15', 50_000);
  snap(db, cash, '2026-12-01', 15_000);
  setStart(db, '2027-01');
  const data = loadBudgetData(db, TODAY);
  assert.equal(data.adjustments!.size, 0);
  assert.equal(data.openingBalanceCents, 50_000 + 15_000);
  const jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(jan.rta.adjustmentCents, 0);
  assert.equal(jan.readyToAssignCents, 65_000);

  // Started in November: the December correction stays in December, January is a future month.
  setStart(db, '2026-11');
  const comp = computeBudget(loadBudgetData(db, TODAY), '2027-03');
  assert.equal(monthOf(comp, '2026-12').adjustment, -5_000);
  for (const m of ['2027-01', '2027-02', '2027-03']) assert.equal(monthOf(comp, m).adjustment, 0, m);
});

test('money in without a category is reported next to Inkomsten, not inside it, and only for months up to today', () => {
  const { db, checking, salaris, boodschappen } = base();
  const savings = account(db, { name: 'Spaar', type: 'savings', onBudget: false });
  tx(db, checking, '2026-10-15', 100_000);
  setStart(db, '2026-11');
  tx(db, checking, '2026-12-01', 300_000);                                     // salary, not categorised yet
  tx(db, checking, '2026-12-01', 2_500, { categoryId: salaris });
  tx(db, checking, '2026-12-02', 40_000, { transferAccountId: savings });     // from savings: a transfer, not income
  tx(db, checking, '2026-12-02', -6_000);                                      // uncategorised spending
  tx(db, checking, '2026-12-02', 1_000, { categoryId: boodschappen });         // a refund in an expense category

  const dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.rta.incomeCents, 2_500);
  assert.equal(dec.rta.uncategorizedIncomeCents, 300_000);
  breakdownAddsUp(dec);
  assert.equal(budgetMonth(db, '2026-11', TODAY).rta.uncategorizedIncomeCents, 0);
  assert.equal(budgetMonth(db, '2027-01', TODAY).rta.uncategorizedIncomeCents, 0);
});
