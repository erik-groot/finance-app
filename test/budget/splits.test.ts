// Envelope budget with split transactions (docs/SPLITS.md rule 1/2, docs/BUDGET.md §2 and §5).
// Each line is classified on its own: expense lines are activity of their category, income lines go to RTA,
// lines without a category are U. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetMonth, computeBudget, loadBudgetData } from '../../server/budget/engine.ts';
import { setSplits } from '../../server/ledger/splits.ts';
import { account, assign, budgetBalance, budgetDb, category, cell, group, monthOf, setStart, totalAvailable, tx } from './helpers.ts';

const TODAY = '2026-12-10';

function setup() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const gi = group(db, 'Inkomsten', 'income', 0);
  const gv = group(db, 'Verzekeringen', 'expense', 1);
  const gd = group(db, 'Dagelijks', 'expense', 2);
  const salaris = category(db, gi, 'Salaris');
  const auto = category(db, gv, 'Auto');
  const woonhuis = category(db, gv, 'Woonhuis');
  const boodschappen = category(db, gd, 'Boodschappen');
  tx(db, checking, '2026-10-20', 200_000); // opening balance
  setStart(db, '2026-11');
  return { db, checking, invest, salaris, auto, woonhuis, boodschappen };
}

test('budget activity per category comes from the split lines', () => {
  const s = setup();
  const premium = tx(s.db, s.checking, '2026-12-05', -7480, { description: 'Alles in een Polis' });
  setSplits(s.db, premium, [{ categoryId: s.auto, amountCents: -1715 }, { categoryId: s.woonhuis, amountCents: -5765 }]);
  tx(s.db, s.checking, '2026-12-06', -1000, { categoryId: s.woonhuis });
  assign(s.db, '2026-12', s.auto, 2000);
  assign(s.db, '2026-12', s.woonhuis, 5000);

  const data = loadBudgetData(s.db, TODAY);
  assert.equal(data.activity.get('2026-12')?.get(s.auto), -1715);
  assert.equal(data.activity.get('2026-12')?.get(s.woonhuis), -5765 - 1000);
  assert.equal(data.uncategorized.get('2026-12'), undefined);

  const comp = computeBudget(data, '2026-12');
  assert.equal(cell(comp, '2026-12', s.auto).available, 2000 - 1715);
  assert.equal(cell(comp, '2026-12', s.woonhuis).available, 5000 - 6765);
  assert.equal(cell(comp, '2026-12', s.woonhuis).cashOverspent, 1765);

  const res = budgetMonth(s.db, '2026-12', TODAY);
  const rows = new Map(res.groups.flatMap((g) => g.categories).map((c) => [c.id, c]));
  assert.equal(rows.get(s.auto)!.activityCents, -1715);
  assert.equal(rows.get(s.woonhuis)!.activityCents, -6765);
  assert.equal(rows.get(s.woonhuis)!.state, 'overspent');
});

test('income lines go to Ready to Assign, uncategorised lines to U (counted once per transaction)', () => {
  const s = setup();
  const pay = tx(s.db, s.checking, '2026-12-01', 300_000);
  setSplits(s.db, pay, [{ categoryId: s.salaris, amountCents: 310_000 }, { categoryId: s.boodschappen, amountCents: -10_000 }]);
  const mixed = tx(s.db, s.checking, '2026-12-03', -5000);
  setSplits(s.db, mixed, [{ categoryId: null, amountCents: -3000 }, { categoryId: null, amountCents: -1000 }, { categoryId: s.auto, amountCents: -1000 }]);

  const data = loadBudgetData(s.db, TODAY);
  assert.equal(data.income.get('2026-12'), 310_000);
  assert.equal(data.activity.get('2026-12')?.get(s.boodschappen), -10_000);
  assert.equal(data.activity.get('2026-12')?.get(s.auto), -1000);
  assert.deepEqual(data.uncategorized.get('2026-12'), { cents: -4000, count: 1, inflow: 0 });
  const res = budgetMonth(s.db, '2026-12', TODAY);
  assert.equal(res.uncategorized.activityCents, -4000);
  assert.equal(res.uncategorized.count, 1);
  assert.equal(res.rta.incomeCents, 310_000);
});

test('pending, future-dated and tracking-account splits change nothing', () => {
  const s = setup();
  const before = computeBudget(loadBudgetData(s.db, TODAY), '2026-12');
  const pending = tx(s.db, s.checking, '2026-12-04', -5000, { status: 'pending' });
  setSplits(s.db, pending, [{ categoryId: s.auto, amountCents: -2500 }, { categoryId: s.woonhuis, amountCents: -2500 }]);
  const future = tx(s.db, s.checking, '2026-12-28', -5000);
  setSplits(s.db, future, [{ categoryId: s.auto, amountCents: -2500 }, { categoryId: null, amountCents: -2500 }]);
  const tracking = tx(s.db, s.invest, '2026-12-04', -5000);
  setSplits(s.db, tracking, [{ categoryId: s.auto, amountCents: -2500 }, { categoryId: s.salaris, amountCents: -2500 }]);
  const after = computeBudget(loadBudgetData(s.db, TODAY), '2026-12');
  assert.deepEqual(after.months, before.months);
});

test('the budget identity (BUDGET.md §5) holds with splits, and splitting does not move it', () => {
  const s = setup();
  tx(s.db, s.checking, '2026-11-24', 250_000, { categoryId: s.salaris });
  const ids = [
    tx(s.db, s.checking, '2026-11-05', -7480),
    tx(s.db, s.checking, '2026-12-05', -7480),
    tx(s.db, s.checking, '2026-12-07', 4000),
  ];
  assign(s.db, '2026-11', s.auto, 3000);
  assign(s.db, '2026-12', s.woonhuis, 4000);
  assign(s.db, '2027-01', s.boodschappen, 9000);

  const check = (label: string) => {
    const comp = computeBudget(loadBudgetData(s.db, TODAY), '2026-12');
    const balance = budgetBalance(s.db, TODAY);
    assert.equal(monthOf(comp, '2026-12').x + totalAvailable(comp, '2026-12'), balance, `${label}: current month`);
    const L = comp.endMonth;
    assert.equal(totalAvailable(comp, L) + monthOf(comp, L).rta, balance, `${label}: furthest month`);
    return comp;
  };
  const unsplit = check('unsplit');
  setSplits(s.db, ids[0], [{ categoryId: s.auto, amountCents: -1715 }, { categoryId: s.woonhuis, amountCents: -5765 }]);
  setSplits(s.db, ids[1], [{ categoryId: s.auto, amountCents: -8000 }, { categoryId: null, amountCents: 520 }]);
  setSplits(s.db, ids[2], [{ categoryId: s.salaris, amountCents: 5000 }, { categoryId: s.boodschappen, amountCents: -1000 }]);
  const split = check('split');
  // Splitting moves money between envelopes, U and RTA, never the total.
  assert.notDeepEqual(split.months, unsplit.months);
});
