// Overzicht pace chart data (server/ledger/reports.ts spendingPace): cumulative month-to-date spending per day,
// classified like the monthly totals, plus the month's largest income row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryReport, dashboard, monthTotalsRange, spendingPace } from '../../server/ledger/reports.ts';
import { setSplits } from '../../server/ledger/splits.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const CHECKING_IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';

function fixture() {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: CHECKING_IBAN });
  const savings = addAccount(db, { name: 'Spaar', type: 'savings', iban: SAVINGS_IBAN });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '1' });
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const rent = addCategory(db, 'Huur', 'expense', 'Wonen');
  const food = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
  const own = addCategory(db, 'Eigen rekening', 'transfer', 'Overboekingen');
  // History starts in September, so October (the previous month of November) is covered.
  addTx(db, { accountId: checking, date: '2026-09-01', cents: -1_000, categoryId: food });
  // October
  addTx(db, { accountId: checking, date: '2026-10-01', cents: -100_000, categoryId: rent });
  addTx(db, { accountId: checking, date: '2026-10-03', cents: -5_000, categoryId: food });
  addTx(db, { accountId: checking, date: '2026-10-20', cents: -7_000, categoryId: food });
  addTx(db, { accountId: checking, date: '2026-10-31', cents: -1_000, description: 'Markt' });
  // November
  addTx(db, { accountId: checking, date: '2026-11-01', cents: -100_000, categoryId: rent });
  addTx(db, { accountId: checking, date: '2026-11-02', cents: -4_000, categoryId: food });
  addTx(db, { accountId: checking, date: '2026-11-04', cents: 6_000, categoryId: food });   // refund larger than the spending so far
  addTx(db, { accountId: checking, date: '2026-11-05', cents: -3_000, categoryId: food });
  addTx(db, { accountId: checking, date: '2026-11-05', cents: -2_500, description: 'Bakker' }); // uncategorised out
  addTx(db, { accountId: checking, date: '2026-11-06', cents: 1_500, description: 'Tikkie' }); // uncategorised in: income
  addTx(db, { accountId: checking, date: '2026-11-06', cents: -9_999, status: 'pending', categoryId: food }); // pending: never
  addTx(db, { accountId: checking, date: '2026-11-06', cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  addTx(db, { accountId: savings, date: '2026-11-06', cents: 50_000, counterpartyIban: CHECKING_IBAN, isTransfer: true });
  addTx(db, { accountId: checking, date: '2026-11-06', cents: -20_000, categoryId: own }); // transfer category
  addTx(db, { accountId: inv, date: '2026-11-06', cents: -30_000, description: 'Aankoop fonds' });
  addTx(db, { accountId: checking, date: '2026-11-03', cents: 300_000, categoryId: salary, counterpartyName: 'Werkgever BV' });
  return { db, checking, food };
}

test('pace: cumulative month-to-date spending with refunds netted per category', () => {
  const { db } = fixture();
  const p = spendingPace(db, '2026-11-06');
  assert.equal(p.month, '2026-11');
  assert.equal(p.daysInMonth, 30);
  assert.equal(p.previousMonth, '2026-10');
  // day 1 rent; day 2 + food 4000; day 4 refund 6000 nets food to +2000 → 0; day 5 food -3000 → net -1000, + uncategorised 2500
  assert.deepEqual(p.current, [100_000, 104_000, 104_000, 100_000, 103_500, 103_500]);
  // The value at today equals the month-to-date expense of the category report.
  assert.equal(p.current.at(-1), categoryReport(db, '2026-11-01', '2026-11-06', 'expense', '2026-11-06').totalCents);
  // Previous month: every day, ending at its monthly expense.
  assert.equal(p.previous!.length, 31);
  assert.equal(p.previous![0], 100_000);
  assert.equal(p.previous![2], 105_000);
  assert.equal(p.previous![19], 112_000);
  assert.equal(p.previous!.at(-1), monthTotalsRange(db, '2026-10', '2026-10')[0].expenseCents);
});

test('pace: largest income row of the month, uncategorised money in counts, refunds do not', () => {
  const { db } = fixture();
  const p = spendingPace(db, '2026-11-06');
  assert.deepEqual(p.topIncome, { payee: 'Werkgever BV', date: '2026-11-03', cents: 300_000, count: 2 });
  // December: nothing yet.
  const dec = spendingPace(db, '2026-12-01');
  assert.equal(dec.topIncome, null);
  assert.deepEqual(dec.current, [0]);
  assert.equal(dec.daysInMonth, 31);
  assert.equal(dec.previous!.length, 30);
});

test('pace: top income reads the split lines (a split refund is not income, a split salary counts its income lines)', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const clothing = addCategory(db, 'Kleding', 'expense', 'Dagelijks');
  const household = addCategory(db, 'Huishouden', 'expense', 'Dagelijks');
  addTx(db, { accountId: acc, date: '2026-11-01', cents: -50_000, categoryId: clothing });
  addTx(db, { accountId: acc, date: '2026-11-01', cents: -30_000, categoryId: household });
  addTx(db, { accountId: acc, date: '2026-11-02', cents: 10_000, categoryId: salary, counterpartyName: 'Werkgever BV' });
  // A refund split over two expense categories: larger than the salary, but it lowers spending.
  const refund = addTx(db, { accountId: acc, date: '2026-11-03', cents: 40_000, counterpartyName: 'Webshop retour' });
  setSplits(db, refund, [{ categoryId: clothing, amountCents: 25_000 }, { categoryId: household, amountCents: 15_000 }]);

  let p = spendingPace(db, '2026-11-05');
  assert.deepEqual(p.topIncome, { payee: 'Werkgever BV', date: '2026-11-02', cents: 10_000, count: 1 });
  const d = dashboard(db, '2026-11-05');
  assert.equal(d.currentMonth.incomeCents, 10_000);
  assert.equal(d.currentMonth.expenseCents, 40_000);

  // A bonus of 9 000 split into an income line of 12 000 and an expense line of -3 000: it ranks by the income
  // line (above the 10 000 salary, although the transaction amount is lower) and counts once.
  const bonus = addTx(db, { accountId: acc, date: '2026-11-04', cents: 9_000, counterpartyName: 'Bonus BV' });
  setSplits(db, bonus, [{ categoryId: salary, amountCents: 12_000 }, { categoryId: household, amountCents: -3_000 }]);
  // Two income lines of one transaction are one income row; an uncategorised line with money in counts too.
  const two = addTx(db, { accountId: acc, date: '2026-11-05', cents: 5_000, counterpartyName: 'Twee regels' });
  setSplits(db, two, [{ categoryId: salary, amountCents: 3_000 }, { categoryId: null, amountCents: 2_000 }]);
  p = spendingPace(db, '2026-11-05');
  assert.deepEqual(p.topIncome, { payee: 'Bonus BV', date: '2026-11-04', cents: 12_000, count: 3 });
});

test('pace: a booked row dated after today is in the month totals but not in the pace', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-11-02', cents: -5_000, description: 'Vandaag al geboekt' });
  addTx(db, { accountId: acc, date: '2026-11-20', cents: -7_000, description: 'Valutadatum in de toekomst' });
  const d = dashboard(db, '2026-11-05');
  assert.deepEqual(d.pace.current, [0, 5_000, 5_000, 5_000, 5_000]);
  assert.equal(d.currentMonth.expenseCents, 12_000);
});

test('pace: no previous month when the history does not cover it', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-10-15', cents: -1_000, description: 'Eerste' });
  addTx(db, { accountId: acc, date: '2026-11-02', cents: -2_000, description: 'Tweede' });
  const p = spendingPace(db, '2026-11-03');
  assert.equal(p.previous, null);
  assert.deepEqual(p.current, [0, 2_000, 2_000]);
});

test('dashboard: pace and firstDataDate are part of the response', () => {
  const { db } = fixture();
  const d = dashboard(db, '2026-11-06');
  assert.equal(d.netWorth.firstDataDate, '2026-09-01');
  // Equal as long as no booked row is dated after today (see the test above).
  assert.equal(d.pace.current.at(-1), d.currentMonth.expenseCents);
  assert.equal(dashboard(testDb(), '2026-11-06').netWorth.firstDataDate, null);
});
