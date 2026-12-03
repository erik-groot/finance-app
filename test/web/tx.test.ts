import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Category, CategoryGroup, Transaction } from '../../shared/types.ts';
import { fold, groupByDate, groupCategories, initials } from '../../web/src/lib/tx.ts';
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

test('groupByDate keeps order and nets only booked, non-transfer amounts per day', () => {
  const items = [
    tx({ bookingDate: '2026-12-02', amountCents: -350 }),
    tx({ bookingDate: '2026-12-02', amountCents: -350 }),           // two identical coffees: both count
    tx({ bookingDate: '2026-12-02', amountCents: -5000, isTransfer: true }), // to savings: excluded
    tx({ bookingDate: '2026-12-01', amountCents: 250000 }),
    tx({ bookingDate: '2026-12-01', amountCents: -1999, status: 'pending' }), // pending: excluded
    tx({ bookingDate: '2026-11-30', amountCents: -1200 }),
  ];
  const groups = groupByDate(items);
  assert.deepEqual(groups.map((g) => [g.date, g.items.length, g.totalCents]), [
    ['2026-12-02', 3, -700],
    ['2026-12-01', 2, 250000],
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
