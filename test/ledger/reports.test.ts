import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../server/db/db.ts';
import { loadConfig } from '../../server/config.ts';
import { HttpError } from '../../server/http/router.ts';
import { balanceOn } from '../../server/ledger/balances.ts';
import { categoryReport, dashboard, monthlyTotals, payeeReport, recurringReport } from '../../server/ledger/reports.ts';
import { addAccount, addCategory, addSnapshot, addTx, testDb } from '../helpers.ts';

const CHECKING_IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';
const TODAY = '2026-12-01';

/** Six months of salary + groceries, with transfers, refunds and rows that must be ignored. */
function reportFixture() {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: CHECKING_IBAN });
  const savings = addAccount(db, { name: 'Spaar', type: 'savings', iban: SAVINGS_IBAN });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '123' });
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const groceries = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
  const clothing = addCategory(db, 'Kleding', 'expense', 'Dagelijks');
  const own = addCategory(db, 'Overboeking eigen rekening', 'transfer', 'Overboekingen');

  for (const m of ['06', '07', '08', '09', '10', '11']) {
    addTx(db, { accountId: checking, date: `2026-${m}-03`, cents: -40_000, categoryId: groceries });
    addTx(db, { accountId: checking, date: `2026-${m}-24`, cents: 300_000, categoryId: salary });
    // Own transfer, both legs: never income or expense.
    addTx(db, { accountId: checking, date: `2026-${m}-25`, cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
    addTx(db, { accountId: savings, date: `2026-${m}-25`, cents: 50_000, counterpartyIban: CHECKING_IBAN, isTransfer: true });
  }
  addTx(db, { accountId: checking, date: '2026-09-05', cents: -10_000, categoryId: clothing });
  addTx(db, { accountId: checking, date: '2026-09-20', cents: 2_500, categoryId: clothing });   // partial refund
  addTx(db, { accountId: checking, date: '2026-10-08', cents: 5_000, categoryId: clothing });   // refund, nothing bought in October
  addTx(db, { accountId: checking, date: '2026-11-12', cents: 1_000, description: 'Tikkie' });   // uncategorised in
  addTx(db, { accountId: checking, date: '2026-11-13', cents: -2_000, description: 'Markt' });   // uncategorised out
  addTx(db, { accountId: checking, date: '2026-11-15', cents: -20_000, categoryId: own });       // transfer category, flag not set
  addTx(db, { accountId: checking, date: '2026-11-28', cents: -9_999, status: 'pending' });
  addTx(db, { accountId: inv, date: '2026-11-02', cents: -100_000, description: 'Aankoop fonds' });
  addTx(db, { accountId: checking, date: '2026-12-01', cents: -5_000, categoryId: groceries });
  return { db, checking, savings, salary, groceries, clothing };
}

test('monthlyTotals: transfers, transfer categories, pending and investment rows are excluded', () => {
  const { db } = reportFixture();
  const r = monthlyTotals(db, 7, TODAY);
  assert.deepEqual(r.months, [
    { month: '2026-06', incomeCents: 300_000, expenseCents: 40_000, netCents: 260_000 },
    { month: '2026-07', incomeCents: 300_000, expenseCents: 40_000, netCents: 260_000 },
    { month: '2026-08', incomeCents: 300_000, expenseCents: 40_000, netCents: 260_000 },
    { month: '2026-09', incomeCents: 300_000, expenseCents: 47_500, netCents: 252_500 },   // refund nets within Kleding
    { month: '2026-10', incomeCents: 305_000, expenseCents: 40_000, netCents: 265_000 },   // refund > spending: surplus is income
    { month: '2026-11', incomeCents: 301_000, expenseCents: 42_000, netCents: 259_000 },
    { month: '2026-12', incomeCents: 0, expenseCents: 5_000, netCents: -5_000 },
  ]);
  // Averages over the 6 complete months (December is still running).
  assert.equal(r.averageIncomeCents, Math.round((300_000 * 4 + 305_000 + 301_000) / 6));
  assert.equal(r.averageExpenseCents, Math.round((40_000 * 4 + 47_500 + 42_000) / 6));
});

test('monthlyTotals: months before the history starts do not count towards averages', () => {
  const { db } = reportFixture();
  const r = monthlyTotals(db, 12, TODAY);
  assert.equal(r.months.length, 12);
  assert.equal(r.months[0].month, '2026-01');
  assert.deepEqual(r.months[0], { month: '2026-01', incomeCents: 0, expenseCents: 0, netCents: 0 });
  assert.equal(r.averageIncomeCents, Math.round((300_000 * 4 + 305_000 + 301_000) / 6));

  // History starting mid-month: that first month is incomplete too.
  const db2 = testDb();
  const acc = addAccount(db2, { iban: CHECKING_IBAN });
  addTx(db2, { accountId: acc, date: '2026-09-17', cents: -1_000 });
  addTx(db2, { accountId: acc, date: '2026-10-10', cents: -3_000 });
  addTx(db2, { accountId: acc, date: '2026-11-10', cents: -5_000 });
  assert.equal(monthlyTotals(db2, 6, TODAY).averageExpenseCents, 4_000);

  const empty = monthlyTotals(testDb(), 3, TODAY);
  assert.deepEqual(empty.months.map((m) => m.month), ['2026-10', '2026-11', '2026-12']);
  assert.equal(empty.averageExpenseCents, 0);
});

test('categoryReport (expense): refunds reduce their category, clamped at 0 per month; uncategorised row', () => {
  const { db, groceries, clothing } = reportFixture();
  const r = categoryReport(db, '2026-09-01', '2026-11-30', 'expense', TODAY);
  assert.deepEqual(r.months, ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(r.rows, [
    { categoryId: groceries, name: 'Boodschappen', color: '#8a8f98', groupName: 'Dagelijks', cents: 120_000, count: 3, byMonth: [40_000, 40_000, 40_000], averageCents: 40_000 },
    { categoryId: clothing, name: 'Kleding', color: '#8a8f98', groupName: 'Dagelijks', cents: 7_500, count: 2, byMonth: [7_500, 0, 0], averageCents: 2_500 },
    { categoryId: null, name: 'Niet gecategoriseerd', color: '#9aa0a6', groupName: null, cents: 2_000, count: 1, byMonth: [0, 0, 2_000], averageCents: 667 },
  ]);
  // Category totals reconcile with the monthly totals.
  assert.equal(r.totalCents, 47_500 + 40_000 + 42_000);
});

test('categoryReport (income): salary, the refund surplus and uncategorised income', () => {
  const { db, salary, clothing } = reportFixture();
  const r = categoryReport(db, '2026-09-01', '2026-11-30', 'income', TODAY);
  assert.deepEqual(r.rows.map((x) => [x.categoryId, x.cents, x.byMonth, x.count]), [
    [salary, 900_000, [300_000, 300_000, 300_000], 3],
    [clothing, 5_000, [0, 5_000, 0], 1],
    [null, 1_000, [0, 0, 1_000], 1],
  ]);
  assert.equal(r.totalCents, 300_000 + 305_000 + 301_000);
});

test('categoryReport: partial months are not averaged as complete months; input is validated', () => {
  const { db, groceries } = reportFixture();
  const r = categoryReport(db, '2026-11-15', '2026-12-01', 'expense', TODAY);
  assert.deepEqual(r.months, ['2026-11', '2026-12']);
  const g = r.rows.find((x) => x.categoryId === groceries)!;
  assert.deepEqual(g.byMonth, [0, 5_000]);
  assert.equal(g.averageCents, 2_500); // no complete month in range: average over all months of the range

  // A month that lies fully in the range but is not over yet is not complete either.
  const dec = categoryReport(db, '2026-11-01', '2026-12-31', 'expense', TODAY);
  assert.equal(dec.rows.find((x) => x.categoryId === groceries)!.averageCents, 40_000);

  const is400 = (err: unknown) => err instanceof HttpError && err.status === 400;
  assert.throws(() => categoryReport(db, '2026-12-01', '2026-11-01', 'expense', TODAY), is400);
  assert.throws(() => categoryReport(db, 'gisteren', '2026-11-01', 'expense', TODAY), is400);
  assert.throws(() => categoryReport(db, '2026-11-01', '2026-12-01', 'transfer' as 'expense', TODAY), is400);
});

test('payeeReport: grouped by payee with fallbacks, refunds netted, income ignored, sorted and limited', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  const groceries = addCategory(db, 'Boodschappen');
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const withPayee = (id: number, payee: string) => run(db, 'UPDATE transactions SET payee = ? WHERE id = ?', payee, id);

  withPayee(addTx(db, { accountId: acc, date: '2026-11-02', cents: -1_000, categoryId: groceries, merchantKey: 'albert heijn' }), 'Albert Heijn');
  withPayee(addTx(db, { accountId: acc, date: '2026-11-09', cents: -2_000, categoryId: groceries, merchantKey: 'albert heijn' }), 'Albert Heijn');
  withPayee(addTx(db, { accountId: acc, date: '2026-11-10', cents: 500, categoryId: groceries, merchantKey: 'albert heijn' }), 'Albert Heijn');
  withPayee(addTx(db, { accountId: acc, date: '2026-11-11', cents: -100, merchantKey: 'albert heijn' }), 'albert heijn');
  addTx(db, { accountId: acc, date: '2026-11-12', cents: -3_000, merchantKey: 'jumbo', description: 'JUMBO 123 UTRECHT' });
  addTx(db, { accountId: acc, date: '2026-11-13', cents: -4_000, counterpartyName: 'J. Jansen', description: 'Huur garage' });
  addTx(db, { accountId: acc, date: '2026-11-14', cents: -500, description: 'Geldautomaat' });
  withPayee(addTx(db, { accountId: acc, date: '2026-11-24', cents: 300_000, categoryId: salary }), 'Werkgever BV');
  withPayee(addTx(db, { accountId: acc, date: '2026-11-15', cents: 2_000 }), 'Webwinkel');                // refund only
  addTx(db, { accountId: acc, date: '2026-11-16', cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  addTx(db, { accountId: acc, date: '2026-10-31', cents: -99_000, counterpartyName: 'J. Jansen' });            // out of range

  const r = payeeReport(db, '2026-11-01', '2026-11-30', 10);
  assert.deepEqual(r.rows, [
    { payee: 'J. Jansen', cents: 4_000, count: 1, categoryName: null },
    { payee: 'jumbo', cents: 3_000, count: 1, categoryName: null },
    { payee: 'Albert Heijn', cents: 2_600, count: 3, categoryName: 'Boodschappen' },
    { payee: 'Geldautomaat', cents: 500, count: 1, categoryName: null },
  ]);
  assert.deepEqual(payeeReport(db, '2026-11-01', '2026-11-30', 2).rows.map((x) => x.payee), ['J. Jansen', 'jumbo']);
});

test('payeeReport: a category labels a payee only when it covers at least half of the money paid', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  const internet = addCategory(db, 'Internet');
  const fees = addCategory(db, 'Bankkosten');
  const withPayee = (id: number, payee: string) => run(db, 'UPDATE transactions SET payee = ? WHERE id = ?', payee, id);
  // A bank: a few small categorised payments and one large uncategorised one (a loan repayment).
  withPayee(addTx(db, { accountId: acc, date: '2026-10-01', cents: -4_500, categoryId: internet }), 'Bank');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-02', cents: -400, categoryId: fees }), 'Bank');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-15', cents: -9_600_000, description: 'AFL0001' }), 'Bank');
  // Mixed categories without a majority: no label either.
  withPayee(addTx(db, { accountId: acc, date: '2026-10-03', cents: -3_000, categoryId: internet }), 'Warenhuis');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-04', cents: -3_000, categoryId: fees }), 'Warenhuis');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-05', cents: -3_100 }), 'Warenhuis');
  // Exactly half is enough; a refund lowers the total but not what was paid out.
  withPayee(addTx(db, { accountId: acc, date: '2026-10-06', cents: -2_000, categoryId: internet }), 'Provider');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-07', cents: -2_000 }), 'Provider');
  withPayee(addTx(db, { accountId: acc, date: '2026-10-08', cents: 500 }), 'Provider');

  assert.deepEqual(payeeReport(db, '2026-10-01', '2026-10-31', 10).rows, [
    { payee: 'Bank', cents: 9_604_900, count: 3, categoryName: null },
    { payee: 'Warenhuis', cents: 9_100, count: 3, categoryName: null },
    { payee: 'Provider', cents: 3_500, count: 2, categoryName: 'Internet' },
  ]);
});

test('recurringReport: monthly total is the sum of recurring costs only', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  for (const m of ['07', '08', '09', '10', '11']) {
    addTx(db, { accountId: acc, date: `2026-${m}-24`, cents: 300_000, counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Werkgever BV' });
    addTx(db, { accountId: acc, date: `2026-${m}-02`, cents: -1_799, creditorId: 'NL00ZZZ999999990000', counterpartyName: 'Streamingdienst' });
    addTx(db, { accountId: acc, date: `2026-${m}-28`, cents: -4_500, creditorId: 'NL11ZZZ888888880000', counterpartyName: 'Telecom BV' });
  }
  const r = recurringReport(db, TODAY);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].monthlyEquivalentCents, 300_000);
  assert.equal(r.monthlyTotalCents, -1_799 - 4_500);
});

// ---------- dashboard ----------

const MONTHS_2025_2026 = [
  '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
  '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11',
];

function dashboardFixture() {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaalrekening', iban: CHECKING_IBAN });
  const savings = addAccount(db, { name: 'Spaarrekening', type: 'savings', iban: SAVINGS_IBAN });
  const card = addAccount(db, { name: 'Creditcard', type: 'credit_card', cardLast4: '4242' });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '987' });
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const rent = addCategory(db, 'Huur', 'expense', 'Wonen');
  const groceries = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');

  addSnapshot(db, checking, '2025-06-01', 100_000, 'bank');
  const groceriesFor: Record<string, number> = { '2026-09': -90_000, '2026-10': -100_000, '2026-11': -110_000 };
  for (const m of MONTHS_2025_2026) {
    addTx(db, { accountId: checking, date: `${m}-01`, cents: 300_000, categoryId: salary });
    addTx(db, { accountId: checking, date: `${m}-01`, cents: -150_000, categoryId: rent });
    addTx(db, { accountId: checking, date: `${m}-05`, cents: groceriesFor[m] ?? -100_000, categoryId: groceries });
  }
  addTx(db, { accountId: checking, date: '2026-11-15', cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  addTx(db, { accountId: checking, date: '2026-12-01', cents: 300_000, categoryId: salary });
  addTx(db, { accountId: checking, date: '2026-12-01', cents: -150_000, categoryId: rent });
  addTx(db, { accountId: checking, date: '2026-12-01', cents: -50_000, merchantKey: 'albert heijn', description: 'Albert Heijn 1234' });
  addTx(db, { accountId: checking, date: '2026-12-01', cents: -1_234, status: 'pending', description: 'Bakker' });

  addSnapshot(db, savings, '2026-10-31', 500_000, 'csv');
  addTx(db, { accountId: card, date: '2026-08-20', cents: -3_000, categoryId: groceries });
  addSnapshot(db, inv, '2026-10-01', 1_000_000, 'manual');

  const conn = run(db, `INSERT INTO bank_connections (aspsp_name, aspsp_country, status, valid_until) VALUES ('Rabobank', 'NL', 'active', '2026-12-10T12:00:00.000Z')`).lastInsertRowid;
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at, finished_at) VALUES (?, 'scheduled', 'ok', '2026-11-30T06:15:00.000Z', '2026-11-30T06:15:05.000Z')`, conn);
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at, finished_at, message) VALUES (?, 'scheduled', 'error', '2026-11-30T12:15:00.000Z', '2026-11-30T12:15:03.000Z', 'Bank niet bereikbaar')`, conn);
  return { db, checking, savings, card, inv, rent };
}

test('dashboard: shape, net worth, months, spending and recent transactions', () => {
  const { db, checking, savings, card, inv, rent } = dashboardFixture();
  const d = dashboard(db, TODAY, { enableBankingConfigured: true });

  // 'pace' was added for the Overzicht pace chart (Grafiet & Papier redesign); its content is tested in dashboard-pace.test.ts.
  assert.deepEqual(Object.keys(d).sort(), [
    'accounts', 'alerts', 'asOf', 'currentMonth', 'lastMonths', 'netWorth', 'netWorthSeries', 'pace', 'recentTransactions', 'spendingByCategory', 'uncategorizedCount',
  ]);
  assert.equal(d.asOf, TODAY);

  // Net worth series: daily, last 365 days.
  assert.equal(d.netWorthSeries.length, 365);
  assert.equal(d.netWorthSeries[0].date, '2025-12-02');
  assert.equal(d.netWorthSeries.at(-1)!.date, TODAY);
  const point = (date: string) => d.netWorthSeries.find((p) => p.date === date)!;
  const expectedTotal = [checking, savings, card, inv].reduce((s, id) => s + balanceOn(db, id, TODAY).cents, 0);
  assert.equal(d.netWorth.totalCents, expectedTotal);
  assert.equal(d.netWorth.totalCents, point(TODAY).totalCents);
  assert.equal(d.netWorth.liabilitiesCents, -3_000);
  assert.equal(d.netWorth.assetsCents, expectedTotal + 3_000);
  assert.equal(d.netWorth.change30dCents, d.netWorth.totalCents - point('2026-11-01').totalCents);
  assert.equal(d.netWorth.changeYtdCents, d.netWorth.totalCents - point('2025-12-31').totalCents);
  assert.deepEqual(d.netWorth.byType.map((t) => t.type), ['checking', 'savings', 'credit_card', 'investment']);
  assert.equal(d.netWorth.byType.find((t) => t.type === 'investment')!.cents, 1_000_000);
  assert.equal(d.netWorth.byType.find((t) => t.type === 'savings')!.cents, 550_000); // estimated from the 11-15 transfer

  // Months: 6 complete + current.
  assert.deepEqual(d.lastMonths.map((m) => [m.month, m.incomeCents, m.expenseCents]), [
    ['2026-06', 300_000, 250_000],
    ['2026-07', 300_000, 250_000],
    ['2026-08', 300_000, 253_000],
    ['2026-09', 300_000, 240_000],
    ['2026-10', 300_000, 250_000],
    ['2026-11', 300_000, 260_000],
    ['2026-12', 300_000, 200_000],
  ]);
  assert.deepEqual(d.currentMonth, {
    month: '2026-12', incomeCents: 300_000, expenseCents: 200_000, netCents: 100_000,
    savingsRate: 0.3333,
    expenseVsAvgPct: 33.3, // like-for-like: 200k month-to-date vs the 150k average spent on day 1 of Sep-Nov
  });

  assert.deepEqual(d.spendingByCategory, [
    { categoryId: rent, name: 'Huur', color: '#8a8f98', groupName: 'Wonen', cents: 150_000, count: 1 },
    { categoryId: null, name: 'Niet gecategoriseerd', color: '#9aa0a6', groupName: null, cents: 50_000, count: 1 },
  ]);

  assert.equal(d.recentTransactions.length, 8);
  assert.deepEqual(d.recentTransactions.map((t) => [t.bookingDate, t.amountCents, t.status]), [
    ['2026-12-01', -1_234, 'pending'],
    ['2026-12-01', -50_000, 'booked'],
    ['2026-12-01', -150_000, 'booked'],
    ['2026-12-01', 300_000, 'booked'],
    ['2026-11-15', -50_000, 'booked'],
    ['2026-11-05', -110_000, 'booked'],
    ['2026-11-01', -150_000, 'booked'],
    ['2026-11-01', 300_000, 'booked'],
  ]);
  assert.equal(d.recentTransactions[2].categoryName, 'Huur');
  assert.equal(d.recentTransactions[0].accountName, 'Betaalrekening');

  assert.equal(d.uncategorizedCount, 2); // the uncategorised groceries + the pending row; transfers do not count
  assert.deepEqual(d.accounts.map((a) => a.id), [checking, savings, card, inv]);
  assert.equal(d.accounts.find((a) => a.id === savings)!.balanceEstimated, true);
});

test('dashboard alerts: sync error, consent, stale card and investment, estimated savings, uncategorised', () => {
  const { db, savings, card, inv } = dashboardFixture();
  const { alerts } = dashboard(db, TODAY, { enableBankingConfigured: true });
  assert.deepEqual(alerts.map((a) => [a.id, a.level]), [
    ['sync-error', 'error'],
    ['consent-expiring', 'warning'],
    [`stale-card-${card}`, 'warning'],
    [`card-balance-unknown-${card}`, 'warning'],
    [`stale-investment-${inv}`, 'warning'],
    [`estimated-${savings}`, 'info'],
    ['uncategorized', 'info'],
  ]);
  const byId = new Map(alerts.map((a) => [a.id, a]));
  assert.match(byId.get('sync-error')!.message, /Bank niet bereikbaar/);
  assert.equal(byId.get('sync-error')!.action?.href, '#/settings/bank');
  assert.match(byId.get('consent-expiring')!.message, /over 9 dagen \(10 december 2026\)/);
  assert.equal(byId.get('consent-expiring')!.action?.href, '#/settings/bank');
  assert.equal(byId.get(`stale-card-${card}`)!.action?.href, '#/import');
  assert.match(byId.get(`stale-card-${card}`)!.message, /20 augustus 2026/);
  assert.equal(byId.get(`stale-investment-${inv}`)!.action?.href, `#/accounts/${inv}`);
  assert.match(byId.get(`stale-investment-${inv}`)!.message, /61 dagen/);
  assert.equal(byId.get('uncategorized')!.title, '2 transacties zonder categorie');
  assert.equal(byId.get('uncategorized')!.action?.href, '#/transactions?uncategorized=1&from=2026-09-02&to=2026-12-01');
  for (const a of alerts) {
    assert.ok(a.title.length > 0 && a.message.length > 0);
    assert.ok(!a.action || a.action.href.startsWith('#/'));
  }
});

test('alerts: a newer successful sync clears the sync error; an expired consent replaces it', () => {
  const { db } = dashboardFixture();
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at) VALUES (1, 'manual', 'ok', '2026-11-30T18:00:00.000Z')`);
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at) VALUES (1, 'manual', 'running', '2026-12-01T07:00:00.000Z')`);
  let ids = dashboard(db, TODAY).alerts.map((a) => a.id);
  assert.ok(!ids.includes('sync-error'));
  assert.ok(ids.includes('consent-expiring'));

  // Consent lapsed (status not yet updated by the sync): expired, not expiring; the failing sync is implied.
  run(db, `UPDATE bank_connections SET valid_until = '2026-11-30T10:00:00.000Z'`);
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at, message) VALUES (1, 'scheduled', 'error', '2026-12-01T08:00:00.000Z', 'EXPIRED_SESSION')`);
  const alerts = dashboard(db, TODAY).alerts;
  ids = alerts.map((a) => a.id);
  assert.equal(ids[0], 'consent-expired');
  assert.equal(alerts[0].level, 'error');
  assert.ok(!ids.includes('consent-expiring'));
  assert.ok(!ids.includes('sync-error'));

  // Re-linked: a new active connection with a long consent clears both.
  run(db, `UPDATE bank_connections SET status = 'expired'`);
  run(db, `INSERT INTO bank_connections (aspsp_name, aspsp_country, status, valid_until) VALUES ('Rabobank', 'NL', 'active', '2027-05-30T10:00:00.000Z')`);
  run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at) VALUES (2, 'initial', 'ok', '2026-12-01T09:00:00.000Z')`);
  ids = dashboard(db, TODAY).alerts.map((a) => a.id);
  assert.ok(!ids.some((id) => id.startsWith('consent-') || id === 'sync-error'), ids.join(','));

  // Revoked on purpose: no consent alert either.
  run(db, `UPDATE bank_connections SET status = 'revoked'`);
  ids = dashboard(db, TODAY).alerts.map((a) => a.id);
  assert.ok(!ids.some((id) => id.startsWith('consent-')));
});

test('dashboard on an empty database: zeros, a one-point series and the welcome alert', () => {
  const db = testDb();
  const d = dashboard(db, TODAY, loadConfig({ DATA_DIR: '/nonexistent-finance-test' }));
  assert.equal(d.netWorthSeries.length, 1);
  // firstDataDate was added for the Overzicht verdict sentence (Grafiet & Papier redesign).
  assert.deepEqual(d.netWorth, { totalCents: 0, assetsCents: 0, liabilitiesCents: 0, change30dCents: 0, changeYtdCents: 0, byType: [], firstDataDate: null });
  assert.deepEqual(d.currentMonth, { month: '2026-12', incomeCents: 0, expenseCents: 0, netCents: 0, savingsRate: null, expenseVsAvgPct: null });
  assert.equal(d.lastMonths.length, 7);
  assert.equal(d.lastMonths[0].month, '2026-06');
  assert.deepEqual(d.spendingByCategory, []);
  assert.deepEqual(d.recentTransactions, []);
  assert.equal(d.uncategorizedCount, 0);
  assert.deepEqual(d.alerts.map((a) => [a.id, a.level, a.action?.href]), [['welcome', 'info', '#/import']]);
  assert.doesNotMatch(d.alerts[0].message, /Koppel/); // Enable Banking not configured: only the import route

  assert.match(dashboard(db, TODAY, { enableBankingConfigured: true }).alerts[0].message, /Koppel/);
});

test('dashboard: the start of tracking a portfolio is not growth (first snapshot on 1 January)', () => {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: CHECKING_IBAN });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '987' });
  addSnapshot(db, checking, '2025-06-01', 1_000_000, 'bank');
  addTx(db, { accountId: checking, date: '2026-03-10', cents: -40_000 });
  addTx(db, { accountId: checking, date: '2026-11-20', cents: -10_000 });
  // Monthly values entered from 1 January on; the portfolio existed before, it just was not tracked.
  addSnapshot(db, inv, '2026-01-01', 2_894_090, 'manual');
  addSnapshot(db, inv, '2026-11-01', 3_401_530, 'manual');
  addSnapshot(db, inv, '2026-12-01', 3_387_270, 'manual');

  const d = dashboard(db, '2026-12-07');
  assert.equal(d.netWorth.totalCents, 950_000 + 3_387_270);
  // Year to date: -50 000 on the account plus the portfolio's change since its first snapshot, not its whole value.
  assert.equal(d.netWorth.changeYtdCents, -50_000 + (3_387_270 - 2_894_090));
  // 30 days: 7 November → today.
  assert.equal(d.netWorth.change30dCents, -10_000 + (3_387_270 - 3_401_530));
  assert.equal(d.netWorth.firstDataDate, '2025-06-01');
  // No cliff in the series at the first snapshot.
  const at = (date: string) => d.netWorthSeries.find((p) => p.date === date)!;
  assert.equal(at('2026-01-01').totalCents - at('2025-12-31').totalCents, 0);
  assert.equal(at('2025-12-31').byType.investment, 2_894_090);
});

test('dashboard: an account added within the last 30 days does not inflate the 30-day or year-to-date change', () => {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: CHECKING_IBAN });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '987' });
  addSnapshot(db, checking, '2025-03-01', 500_000, 'bank');
  addTx(db, { accountId: checking, date: '2026-11-28', cents: -5_000 });
  addSnapshot(db, inv, '2026-11-25', 2_000_000, 'manual');
  const d = dashboard(db, '2026-12-07');
  assert.equal(d.netWorth.totalCents, 495_000 + 2_000_000);
  assert.equal(d.netWorth.change30dCents, -5_000);
  assert.equal(d.netWorth.changeYtdCents, -5_000);
});

test('dashboard: series starts at the first data point when that is less than a year ago', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-11-20', cents: 10_000 });
  const d = dashboard(db, TODAY);
  assert.equal(d.netWorthSeries[0].date, '2026-11-20');
  assert.equal(d.netWorthSeries.length, 12);
  assert.equal(d.netWorth.change30dCents, 10_000);
  assert.equal(d.netWorth.changeYtdCents, 10_000);
  // Only one, incomplete month of history: no average to compare with.
  assert.equal(d.currentMonth.expenseVsAvgPct, null);
  assert.ok(!d.alerts.some((a) => a.id === 'welcome'));
});
