// Reports, dashboard, recurring detection and the CSV export with split transactions (docs/SPLITS.md rule 1).
// Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportTransactionsCsv } from '../../server/maintenance/export.ts';
import { categoryReport, countUncategorized, dashboard, monthlyTotals, payeeReport, recurringReport } from '../../server/ledger/reports.ts';
import { setSplits } from '../../server/ledger/splits.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const TODAY = '2026-12-10';

function fixture() {
  const db = testDb();
  const acc = addAccount(db, { name: 'Betaal', iban: 'NL00TEST0000000001' });
  const auto = addCategory(db, 'Auto', 'expense', 'Verzekeringen');
  const woonhuis = addCategory(db, 'Woonhuis', 'expense', 'Verzekeringen');
  const boodschappen = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
  const salaris = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  // A monthly insurance premium split over two categories, plus plain rows.
  const premiums: number[] = [];
  for (const m of ['07', '08', '09', '10', '11', '12']) {
    const id = addTx(db, {
      accountId: acc, date: `2026-${m}-05`, cents: -7480, description: 'Alles in een Polis', counterpartyName: 'Voorbeeld Verzekeringen',
      creditorId: 'NL00ZZZ000000000001',
    });
    setSplits(db, id, [{ categoryId: auto, amountCents: -1715 }, { categoryId: woonhuis, amountCents: -5765 }]);
    premiums.push(id);
    addTx(db, { accountId: acc, date: `2026-${m}-24`, cents: 300_000, categoryId: salaris, description: 'Salaris' });
  }
  addTx(db, { accountId: acc, date: '2026-12-02', cents: -2000, categoryId: woonhuis, description: 'Slot' });
  addTx(db, { accountId: acc, date: '2026-12-03', cents: -4000, categoryId: boodschappen, description: 'Supermarkt', counterpartyName: 'Voorbeeld Supermarkt' });
  // A salary payment split into income and an expense line (mixed signs).
  const mixed = addTx(db, { accountId: acc, date: '2026-12-06', cents: 10_000, description: 'Bonus', counterpartyName: 'Voorbeeld Werkgever' });
  setSplits(db, mixed, [{ categoryId: salaris, amountCents: 12_000 }, { categoryId: boodschappen, amountCents: -2000 }]);
  return { db, acc, auto, woonhuis, boodschappen, salaris, premiums, mixed };
}

test('monthly totals are unchanged by splitting and count every line', () => {
  const f = fixture();
  const dec = monthlyTotals(f.db, 1, TODAY).months[0];
  assert.equal(dec.month, '2026-12');
  // Income: salary 300 000 + 12 000 (income line); expense: premium 7 480 + 2 000 + 4 000 + 2 000 (expense line).
  assert.equal(dec.incomeCents, 312_000);
  assert.equal(dec.expenseCents, 7480 + 2000 + 4000 + 2000);
  // income - expense = net cash flow of the month.
  assert.equal(dec.netCents, -7480 + 300_000 - 2000 - 4000 + 10_000);
});

test('category report: each line in its own category; byMonth sums match the monthly totals', () => {
  const f = fixture();
  const r = categoryReport(f.db, '2026-07-01', '2026-12-31', 'expense', TODAY);
  const by = new Map(r.rows.map((x) => [x.name, x]));
  assert.equal(by.get('Auto')!.cents, 6 * 1715);
  assert.equal(by.get('Auto')!.count, 6);
  assert.equal(by.get('Woonhuis')!.cents, 6 * 5765 + 2000);
  assert.equal(by.get('Woonhuis')!.count, 7);
  assert.equal(by.get('Boodschappen')!.cents, 4000 + 2000);
  assert.equal(by.has('Niet gecategoriseerd'), false);
  const totals = monthlyTotals(f.db, 6, TODAY).months;
  r.months.forEach((m, i) => {
    assert.equal(r.rows.reduce((s, row) => s + row.byMonth[i], 0), totals.find((t) => t.month === m)!.expenseCents, m);
  });
  const income = categoryReport(f.db, '2026-12-01', '2026-12-31', 'income', TODAY);
  assert.deepEqual(income.rows.map((x) => [x.name, x.cents]), [['Salaris', 312_000]]);
});

test('an uncategorised line shows as "Niet gecategoriseerd" and counts as uncategorised', () => {
  const f = fixture();
  assert.equal(countUncategorized(f.db, TODAY), 0);
  setSplits(f.db, f.premiums[5], [{ categoryId: f.auto, amountCents: -1715 }, { categoryId: null, amountCents: -5765 }]);
  const r = categoryReport(f.db, '2026-12-01', '2026-12-31', 'expense', TODAY);
  const u = r.rows.find((x) => x.categoryId === null)!;
  assert.equal(u.name, 'Niet gecategoriseerd');
  assert.equal(u.cents, 5765);
  assert.equal(countUncategorized(f.db, TODAY), 1);
  // Two uncategorised lines in one transaction still count as one transaction.
  setSplits(f.db, f.premiums[5], [{ categoryId: null, amountCents: -1715 }, { categoryId: null, amountCents: -5765 }]);
  assert.equal(countUncategorized(f.db, TODAY), 1);
});

test('dashboard: spending by category uses the lines; recent transactions carry their splits', () => {
  const f = fixture();
  const d = dashboard(f.db, TODAY);
  const spend = new Map(d.spendingByCategory.map((x) => [x.name, x.cents]));
  assert.equal(spend.get('Auto'), 1715);
  assert.equal(spend.get('Woonhuis'), 5765 + 2000);
  assert.equal(spend.get('Boodschappen'), 6000);
  assert.equal(d.currentMonth.expenseCents, 7480 + 2000 + 4000 + 2000);
  assert.equal(d.uncategorizedCount, 0);
  const premium = d.recentTransactions.find((t) => t.id === f.premiums[5])!;
  assert.equal(premium.isSplit, true);
  assert.deepEqual(premium.splits.map((l) => [l.categoryName, l.amountCents]), [['Auto', -1715], ['Woonhuis', -5765]]);
  const plain = d.recentTransactions.find((t) => !t.isSplit)!;
  assert.deepEqual(plain.splits, []);
});

test('payee report: a split payment is one payment; the category is the largest line', () => {
  const f = fixture();
  const r = payeeReport(f.db, '2026-07-01', '2026-12-31', 20);
  const ins = r.rows.find((x) => x.payee === 'Voorbeeld Verzekeringen')!;
  assert.equal(ins.cents, 6 * 7480);
  assert.equal(ins.count, 6);
  assert.equal(ins.categoryName, 'Woonhuis');
  // The bonus: its income line is ignored, the expense line is spending.
  const bonus = r.rows.find((x) => x.payee === 'Voorbeeld Werkgever')!;
  assert.equal(bonus.cents, 2000);
  assert.equal(bonus.count, 1);
});

test('recurring detection merges the lines into one occurrence of the full amount', () => {
  const f = fixture();
  const items = recurringReport(f.db, TODAY).items;
  const ins = items.find((i) => i.key === 'NL00ZZZ000000000001')!;
  assert.equal(ins.cadence, 'monthly');
  assert.equal(ins.occurrences, 6);
  assert.equal(ins.averageCents, -7480);
  assert.equal(ins.monthlyEquivalentCents, -7480);
  assert.equal(ins.categoryName, 'Woonhuis');
});

test('export: one row per line, marked as split, with the transaction amount', () => {
  const f = fixture();
  const lines = exportTransactionsCsv(f.db).slice(1).split('\r\n').filter(Boolean);
  const header = lines[0].split(';');
  const col = (n: string) => header.indexOf(n);
  assert.ok(col('Gesplitst') > 0 && col('Transactiebedrag') > 0);
  const rows = lines.slice(1).map((l) => l.split(';'));
  // 6 premiums × 2 lines + 6 salaries + 2 plain + bonus × 2 lines.
  assert.equal(rows.length, 12 + 6 + 2 + 2);
  const dec = rows.filter((r) => r[col('ID')] === String(f.premiums[5]));
  assert.deepEqual(dec.map((r) => [r[col('Bedrag')], r[col('Categorie')], r[col('Gesplitst')], r[col('Transactiebedrag')]]), [
    ['-17,15', 'Auto', 'ja', '-74,80'], ['-57,65', 'Woonhuis', 'ja', '-74,80'],
  ]);
  const plain = rows.find((r) => r[col('Omschrijving')] === 'Slot')!;
  assert.equal(plain[col('Gesplitst')], 'nee');
  assert.equal(plain[col('Transactiebedrag')], '-20,00');
  // Summing the amount column still gives the account flow.
  const cents = (s: string) => Math.round(Number(s.replace(',', '.')) * 100);
  const total = rows.reduce((s, r) => s + cents(r[col('Bedrag')]), 0);
  assert.equal(total, 6 * (-7480 + 300_000) - 2000 - 4000 + 10_000);
});
