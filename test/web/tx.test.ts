import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Category, CategoryGroup, Transaction } from '../../shared/types.ts';
import {
  accountLabels, amountWidthCh, dayHeading, featuredCategories, fold, groupByDate, groupCategories, heroParts, initials, partsLabel, pushRecent,
  sharePct, sheetFilterCount, suggestCategories, weekdayDate,
} from '../../web/src/lib/tx.ts';
import { foldTail, SEQ_RAMP, seqCell, seqStep } from '../../web/src/lib/colors.ts';

let nextId = 1;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: nextId++, accountId: 1, accountName: 'Betaalrekening', source: 'csv', status: 'booked',
    bookingDate: '2026-12-01', valueDate: null, amountCents: -100, currency: 'EUR',
    originalAmountCents: null, originalCurrency: null, description: 'Test', counterpartyName: null,
    counterpartyIban: null, creditorId: null, mandateRef: null, paymentRef: null, bankCode: null,
    merchantKey: null, payee: 'Testwinkel', balanceAfterCents: null, categoryId: null, categoryName: null,
    categoryColor: null, categorySource: 'none', ruleId: null, isTransfer: false, transferAccountId: null,
    notes: null, isSplit: false, splits: [], ...p,
  };
}

// The redesign (DESIGN §6 Day section) counts pending rows in the day total: "Day totals leave out transfers between
// own accounts and include pending transactions" (budget activity is what leaves pending out). This test used to
// expect the pending row to be excluded.
test('groupByDate keeps order and nets non-transfer amounts per day, pending included', () => {
  const items = [
    tx({ bookingDate: '2026-12-02', amountCents: -350 }),
    tx({ bookingDate: '2026-12-02', amountCents: -350 }),           // two identical coffees: both count
    tx({ bookingDate: '2026-12-02', amountCents: -5000, isTransfer: true }), // to savings: excluded
    tx({ bookingDate: '2026-12-01', amountCents: 250000 }),
    tx({ bookingDate: '2026-12-01', amountCents: -1999, status: 'pending' }), // pending: counts
    tx({ bookingDate: '2026-11-30', amountCents: -1200 }),
  ];
  const groups = groupByDate(items);
  assert.deepEqual(groups.map((g) => [g.date, g.items.length, g.totalCents]), [
    ['2026-12-02', 3, -700],
    ['2026-12-01', 2, 248001],
    ['2026-11-30', 1, -1200],
  ]);
  assert.deepEqual(groupByDate([]), []);
});

const groups: CategoryGroup[] = [
  { id: 1, name: 'Wonen', kind: 'expense', sortOrder: 2 },
  { id: 2, name: 'Boodschappen', kind: 'expense', sortOrder: 1 },
  { id: 3, name: 'Inkomen', kind: 'income', sortOrder: 0 },
  { id: 4, name: 'Overboekingen', kind: 'transfer', sortOrder: 0 },
];
function cat(id: number, groupId: number, name: string, p: Partial<Category> = {}): Category {
  const g = groups.find((x) => x.id === groupId)!;
  return { id, groupId, groupName: g.name, kind: g.kind, name, color: '#2a78d6', icon: null, isHidden: false, sortOrder: 0, ...p };
}
const categories: Category[] = [
  cat(10, 1, 'Huur', { sortOrder: 1 }),
  cat(11, 1, 'Energie', { sortOrder: 2 }),
  cat(12, 1, 'Oude hypotheek', { isHidden: true }),
  cat(20, 2, 'Supermarkt'),
  cat(30, 3, 'Salaris'),
  cat(40, 4, 'Eigen rekening'),
];

test('groupCategories orders groups by kind then sortOrder, and drops hidden categories', () => {
  const out = groupCategories(groups, categories);
  assert.deepEqual(out.map((g) => g.group.name), ['Boodschappen', 'Wonen', 'Inkomen', 'Overboekingen']);
  assert.deepEqual(out[1].categories.map((c) => c.name), ['Huur', 'Energie']);
});

test('groupCategories keeps the current (hidden) value visible and puts income first for money in', () => {
  const withHidden = groupCategories(groups, categories, { includeId: 12 });
  assert.ok(withHidden.find((g) => g.group.id === 1)!.categories.some((c) => c.id === 12));
  const incoming = groupCategories(groups, categories, { preferKind: 'income' });
  assert.equal(incoming[0].group.name, 'Inkomen');
});

test('groupCategories search is accent-insensitive and matches group names too', () => {
  const byCategory = groupCategories(groups, categories, { query: 'ENER' });
  assert.deepEqual(byCategory.map((g) => g.categories.map((c) => c.name)), [['Energie']]);
  const byGroup = groupCategories(groups, categories, { query: 'wonen' });
  assert.deepEqual(byGroup[0].categories.map((c) => c.name), ['Huur', 'Energie']);
  const accents = groupCategories([{ id: 9, name: 'Café', kind: 'expense', sortOrder: 0 }], [cat(90, 1, 'Cafés en lunchroom', { groupId: 9 })], { query: 'cafe' });
  assert.equal(accents.length, 1);
  assert.deepEqual(groupCategories(groups, categories, { query: 'xyz' }), []);
});

test('fold and initials', () => {
  assert.equal(fold('  Financiën '), 'financien');
  assert.equal(initials('Albert Heijn 1234'), 'AH');
  assert.equal(initials('bol.com'), 'BO');
  assert.equal(initials('Thuisbezorgd.nl'), 'TH');
  assert.equal(initials('NS Groep'), 'NG');
  assert.equal(initials('***'), '·');
});

test('foldTail keeps the top items and folds the rest into one "Overig" item', () => {
  const items = [50, 40, 30, 20, 10, 5, 1].map((value, i) => ({ key: `k${i}`, value }));
  const out = foldTail(items, 4, (sum, count) => ({ key: `other-${count}`, value: sum }));
  assert.deepEqual(out.map((i) => i.key), ['k0', 'k1', 'k2', 'other-4']);
  assert.equal(out[3].value, 36);
  assert.equal(foldTail(items.slice(0, 4), 4, () => ({ key: 'x', value: 0 })).length, 4, 'no fold when it fits');
});

test('seqStep/seqCell: empty cells get no fill, steps are monotonic and clamp, styles use theme variables', () => {
  assert.equal(seqStep(0), null);
  assert.equal(seqStep(-3), null);
  assert.equal(seqStep(Number.NaN), null);
  assert.equal(seqCell(0), null);
  assert.equal(seqStep(1), SEQ_RAMP.length - 1);
  assert.equal(seqStep(5), SEQ_RAMP.length - 1, 'values above the max clamp');
  assert.equal(seqStep(0.0001), 0, 'tiny but non-zero values still get the first step');
  const steps = [0.001, 0.01, 0.1, 0.3, 0.6, 1].map((t) => seqStep(t)!);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] >= steps[i - 1], 'larger values never get a lower step');
  assert.ok(seqStep(0.25)! > (SEQ_RAMP.length - 1) / 4, 'square-root scaling lifts small values');
  assert.deepEqual(seqCell(1), { background: 'var(--seq-12)', color: 'var(--seq-ink-12)' });
});

// ---------- Grafiet & Papier transaction list and sheet helpers ----------

test('dayHeading and weekdayDate: Vandaag, Gisteren, then a capitalised weekday (year only when it differs)', () => {
  assert.equal(dayHeading('2026-11-18', '2026-11-18'), 'Vandaag');
  assert.equal(dayHeading('2026-11-17', '2026-11-18'), 'Gisteren');
  assert.equal(dayHeading('2026-11-16', '2026-11-18'), 'Maandag 16 november');
  assert.equal(dayHeading('2026-12-31', '2027-01-01'), 'Gisteren', 'across a year boundary');
  assert.equal(dayHeading('2025-12-30', '2026-01-02'), 'Dinsdag 30 december 2025');
  assert.equal(weekdayDate('2026-11-17', '2026-11-18'), 'Dinsdag 17 november', 'the sheet never says Gisteren');
});

test('heroParts splits a formatted amount into currency, whole part and cents', () => {
  assert.deepEqual(heroParts(-8650), { prefix: '€', whole: '-86', cents: ',50' });
  assert.deepEqual(heroParts(345000), { prefix: '+€', whole: '3.450', cents: ',00' });
  assert.deepEqual(heroParts(345000, { sign: false }), { prefix: '€', whole: '3.450', cents: ',00' });
  assert.deepEqual(heroParts(0), { prefix: '€', whole: '0', cents: ',00' }, 'no sign and no negative zero');
  assert.deepEqual(heroParts(-123456789), { prefix: '€', whole: '-1.234.567', cents: ',89' });
});

test('accountLabels: short type words when a type is unique, stored names otherwise', () => {
  const labels = accountLabels([
    { id: 1, name: 'Rabobank ...6789', type: 'checking' },
    { id: 2, name: 'Rabo Spaarrekening ...5264', type: 'savings' },
    { id: 3, name: 'Rabo GoldCard ...9876', type: 'credit_card' },
    { id: 4, name: 'Vakantiepot', type: 'savings' },
    { id: 5, name: 'Oude rekening', type: 'checking', isArchived: true },
  ]);
  assert.equal(labels.get(1), 'Betaal', 'the archived checking account does not make Betaal ambiguous');
  assert.equal(labels.get(2), 'Rabo Spaarrekening ...5264');
  assert.equal(labels.get(4), 'Vakantiepot');
  assert.equal(labels.get(3), 'Creditcard');
  assert.equal(labels.get(5), 'Oude rekening');
  assert.equal(accountLabels([]).size, 0);
});

test('suggestCategories: same payee only, most used first, ties by most recent; splits and transfers ignored', () => {
  const me = tx({ id: 9000, payee: 'Albert Heijn', categoryId: null });
  const history = [
    me,
    tx({ payee: 'Albert Heijn', categoryId: 20, bookingDate: '2026-10-01' }),
    tx({ payee: 'albert heijn', categoryId: 20, bookingDate: '2026-10-08' }),
    tx({ payee: 'Albert Heijn', categoryId: 21, bookingDate: '2026-11-01' }),
    tx({ payee: 'Albert Heijn', categoryId: 22, bookingDate: '2026-11-03' }),
    tx({ payee: 'Albert Heijn to go', categoryId: 23 }),                       // other payee
    tx({ payee: 'Albert Heijn', categoryId: 24, isTransfer: true }),           // transfer
    tx({ payee: 'Albert Heijn', categoryId: null, isSplit: true, splits: [] }), // no category
  ];
  assert.deepEqual(suggestCategories(history, me), [20, 22, 21]);
  assert.deepEqual(suggestCategories(history, me, 1), [20]);
  assert.deepEqual(suggestCategories(history, { id: 1, payee: '' }), []);
});

test('pushRecent and featuredCategories', () => {
  assert.deepEqual(pushRecent([3, 2, 1], 2), [2, 3, 1]);
  assert.deepEqual(pushRecent(null, 5), [5]);
  assert.deepEqual(pushRecent(['x', 4, -1, 2.5], 7), [7, 4], 'junk from storage is dropped');
  assert.deepEqual(pushRecent([1, 2, 3, 4, 5, 6], 7), [7, 1, 2, 3, 4, 5]);
  const available = new Set([1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(featuredCategories([3, 1], [1, 9, 4, 5, 6, 7], available), [3, 1, 4, 5, 6], 'suggested first, no duplicates, unknown ids dropped');
  assert.deepEqual(featuredCategories([], [], available), []);
});

test('sharePct, partsLabel and sheetFilterCount', () => {
  assert.equal(sharePct(-2500, -3835), 65);
  assert.equal(sharePct(-1335, -3835), 35);
  assert.equal(sharePct(500, -3835), 13, 'a part the other way still shows its size');
  assert.equal(sharePct(100, 0), 0);
  assert.equal(partsLabel(1), '1 deel');
  assert.equal(partsLabel(2), '2 delen');
  assert.equal(sheetFilterCount({}), 0);
  assert.equal(sheetFilterCount({ kind: 'income', q: 'ah' }), 0, 'search and the In/Uit segment are not sheet filters');
  assert.equal(sheetFilterCount({ accountId: 1, uncategorized: true, kind: 'transfer', from: '2026-01-01' }), 4);
});

test('amountWidthCh: digits count 1ch, separators less; empty = placeholder width; capped', () => {
  assert.equal(amountWidthCh('25'), 2.15);
  assert.equal(amountWidthCh('68,13'), 4.55, 'four digits and a comma');
  assert.equal(amountWidthCh('-25,00'), 5.2, 'the minus is narrower than a digit');
  assert.equal(amountWidthCh(''), amountWidthCh('0,00'), 'empty takes the placeholder width');
  assert.equal(amountWidthCh('1234567890123456'), 12);
  assert.ok(amountWidthCh('30-4,95') > amountWidthCh('3049'), 'operators take room');
});
