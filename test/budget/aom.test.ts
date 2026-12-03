// Age of money (docs/BUDGET.md §9): FIFO over budget cash accounts, hand-computed cases. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageOfMoney } from '../../server/budget/aom.ts';
import { budgetMonth, budgetSummary } from '../../server/budget/engine.ts';
import { run } from '../../server/db/db.ts';
import { TODAY, account, budgetDb, category, group, setStart, transfer, tx } from './helpers.ts';

/**
 * The worked example of cc__age_of_money.md. Buckets: 1 oct, 1 nov, 1 dec (2.000 each). Outflows and their ages:
 *   3 oct 1.000 → 2 · 10 oct 200 → 9 · 20 oct 300 → 19 · 28 oct 100 → 27
 *   3 nov 1.000: 400 of 1 oct (33 days) + 600 of 1 nov (2 days) → 14,4 · 10 nov 200 → 9
 *   15 nov 500 credit card payment → 14 · 25 nov 300 → 24
 *   2 dec 600: 400 of 1 nov (31 days) + 200 of 1 dec (1 day) → 21 · 5 dec 100 → 4
 * Mean of the last 10 = 143,4 / 10 → 14 (the amount-weighted mean would be 13).
 */
function workedExample() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const card = account(db, { name: 'Creditcard', type: 'credit_card' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const income = group(db, 'Inkomsten', 'income');
  const daily = group(db, 'Dagelijks', 'expense', 1);
  const salaris = category(db, income, 'Salaris');
  const boodschappen = category(db, daily, 'Boodschappen');
  setStart(db, '2026-10');
  for (const d of ['2026-10-01', '2026-11-01', '2026-12-01']) tx(db, checking, d, 200_000, { categoryId: salaris });
  const out: Array<[string, number]> = [
    ['2026-10-03', 100_000], ['2026-10-10', 20_000], ['2026-10-20', 30_000], ['2026-10-28', 10_000],
    ['2026-11-03', 100_000], ['2026-11-10', 20_000], ['2026-11-25', 30_000], ['2026-12-02', 60_000], ['2026-12-05', 10_000],
  ];
  for (const [d, c] of out) tx(db, checking, d, -c, { categoryId: boodschappen });
  transfer(db, checking, card, '2026-11-15', 50_000);                          // credit card payment: an outflow
  // Noise that must not change anything:
  tx(db, card, '2026-10-05', -30_000, { categoryId: boodschappen });           // card purchases
  tx(db, card, '2026-11-08', -20_000, { categoryId: boodschappen });
  transfer(db, checking, savings, '2026-10-15', 50_000);                       // between cash accounts
  transfer(db, savings, checking, '2026-10-25', 50_000);
  transfer(db, card, checking, '2026-11-20', 1_000);                           // card refunds an overpayment: not a bucket
  tx(db, checking, '2026-11-04', -7_000, { categoryId: boodschappen, status: 'pending' });
  tx(db, invest, '2026-11-05', -40_000);                                       // tracking account
  tx(db, invest, '2026-11-06', 40_000);
  return { db, checking, boodschappen };
}

test('worked example: FIFO buckets, amount-weighted ages across buckets, mean of the last 10 outflows', () => {
  const { db } = workedExample();
  assert.equal(ageOfMoney(db, '2026-12-05', '2026-10'), 14);
  assert.equal(ageOfMoney(db, '2026-12-31', '2026-10'), 14);
});

test('fewer than 10 outflows up to the date: null', () => {
  const { db } = workedExample();
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-10'), null);                // 8 outflows
  assert.equal(ageOfMoney(db, '2026-12-04', '2026-10'), null);                // 9 outflows
  assert.equal(ageOfMoney(db, '2026-09-30', '2026-10'), null);                // before the start
});

test('only the last 10 outflows count', () => {
  const { db, checking, boodschappen } = workedExample();
  tx(db, checking, '2026-12-06', -10_000, { categoryId: boodschappen });      // 5 days old (bucket of 1 dec)
  // The age 2 of 3 oct drops out: (143,4 - 2 + 5) / 10 = 14,64.
  assert.equal(ageOfMoney(db, '2026-12-06', '2026-10'), 15);
});

test('opening balance is one bucket on the first day of the start month; overdraft is repaid by the next inflow', () => {
  const db = budgetDb();
  const checking = account(db);
  setStart(db, '2026-11');
  tx(db, checking, '2026-10-15', 100_000);                                    // before the start: opening balance
  for (let d = 2; d <= 11; d++) tx(db, checking, `2026-11-${String(d).padStart(2, '0')}`, -10_000); // ages 1..10
  assert.equal(ageOfMoney(db, '2026-11-11', '2026-11'), 6);                    // 5,5 rounds up
  tx(db, checking, '2026-11-12', -20_000);                                    // nothing left: age 0, 200 overdrawn
  tx(db, checking, '2026-11-20', 50_000);                                     // repays the 200 first, bucket of 300
  tx(db, checking, '2026-11-25', -30_000);                                    // 5 days
  tx(db, checking, '2026-11-30', -20_000);                                    // bucket empty again: age 0
  // Last 10: 4..10, 0, 5, 0 = 54 → 5,4. Without repaying the overdraft it would be 6,4.
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-11'), 5);
});

test('a negative opening balance is repaid by the first inflow', () => {
  const db = budgetDb();
  const checking = account(db);
  setStart(db, '2026-11');
  tx(db, checking, '2026-10-20', -5_000);                                     // overdrawn before the start
  tx(db, checking, '2026-11-01', 100_000);                                    // 50 repays, bucket of 950
  for (let i = 0; i < 9; i++) tx(db, checking, '2026-11-11', -10_000);        // age 10 each
  tx(db, checking, '2026-11-21', -10_000);                                    // 50 of the bucket (20 days) + 50 overdrawn
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-11'), 10);                   // (90 + 10) / 10; 11 without repaying
});

test('transfers from a tracking account are buckets, transfers to one are outflows; card, pending and tracking rows are not', () => {
  const db = budgetDb();
  const checking = account(db);
  const card = account(db, { type: 'credit_card' });
  const invest = account(db, { type: 'investment' });
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-01', 100_000, { transferAccountId: invest });     // money back from investments
  tx(db, invest, '2026-11-01', -100_000, { transferAccountId: checking });
  tx(db, card, '2026-11-03', -50_000);
  tx(db, checking, '2026-11-04', -3_000, { status: 'pending' });
  for (let i = 0; i < 9; i++) tx(db, checking, '2026-11-06', -5_000);         // age 5
  tx(db, checking, '2026-11-11', -5_000, { transferAccountId: invest });      // to investments: age 10
  tx(db, invest, '2026-11-11', 5_000, { transferAccountId: checking });
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-11'), 6);                    // (45 + 10) / 10 = 5,5
});

test('no budget cash accounts: null', () => {
  const db = budgetDb();
  const card = account(db, { type: 'credit_card' });
  setStart(db, '2026-11');
  for (let i = 0; i < 12; i++) tx(db, card, '2026-11-10', -1_000);
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-11'), null);
  const offBudget = account(db, { type: 'checking', onBudget: false });
  tx(db, offBudget, '2026-11-01', 50_000);
  for (let i = 0; i < 12; i++) tx(db, offBudget, '2026-11-10', -1_000);
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-11'), null);
});

test('budgetMonth: as of today for the current month, the month end for past months, null for future months', () => {
  const db = budgetDb();
  const checking = account(db);
  setStart(db, '2026-10');
  tx(db, checking, '2026-10-01', 200_000);
  for (let d = 2; d <= 11; d++) tx(db, checking, `2026-10-${String(d).padStart(2, '0')}`, -1_000); // ages 1..10
  tx(db, checking, '2026-11-30', -1_000);                                     // 60 days
  tx(db, checking, '2026-12-02', -1_000);                                     // 62 days
  tx(db, checking, '2026-12-03', -1_000);                                     // after today: not yet
  assert.equal(budgetMonth(db, '2026-10', TODAY).ageOfMoneyDays, 6);          // 5,5
  assert.equal(budgetMonth(db, '2026-11', TODAY).ageOfMoneyDays, 11);         // (2..10 + 60) / 10 = 11,4
  assert.equal(budgetMonth(db, '2026-12', TODAY).ageOfMoneyDays, 17);         // (3..10 + 60 + 62) / 10 = 17,4
  assert.equal(budgetMonth(db, '2027-01', TODAY).ageOfMoneyDays, null);
  assert.equal(budgetMonth(db, '2026-09', TODAY).ageOfMoneyDays, null);       // before the start
  assert.equal(budgetSummary(db, TODAY).ageOfMoneyDays, 17);
});

test('balance adjustments (later snapshots, mirrored savings legs) are not part of the FIFO', () => {
  const { db, checking } = workedExample();
  const snap = (acct: number, date: string, cents: number) =>
    run(db, `INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, 'manual')`, acct, date, cents);
  const rabo = account(db, { name: 'Spaar Rabo', type: 'savings' });          // outside PSD2: no own rows
  const joint = account(db, { name: 'Gezamenlijk', onBudget: false });
  snap(checking, '2026-09-30', 0);                                             // the opening bucket stays as it was
  snap(rabo, '2026-09-30', 0);
  snap(checking, '2026-11-30', 33_000);                                        // € 80 less than the rows say (€ 410)
  tx(db, joint, '2026-11-12', -40_000, { transferAccountId: rabo });          // only the mirrored leg reaches Rabo
  tx(db, joint, '2026-11-26', 25_000, { transferAccountId: rabo });           // and one back out of it
  // The engine sees both as Saldocorrecties in November ...
  assert.equal(budgetMonth(db, '2026-11', TODAY).rta.adjustmentCents, -8_000 + 40_000 - 25_000);
  // ... but they neither add a bucket nor consume one.
  assert.equal(ageOfMoney(db, '2026-12-05', '2026-10'), 14);
  assert.equal(ageOfMoney(db, '2026-11-30', '2026-10'), null);
});
