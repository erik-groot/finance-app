// Budget import regressions with synthetic CSVs: same-named categories in different groups stay separate,
// undo / redo of an import restore the start month, and the start month never lands after next month.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, getSetting, type Db } from '../../server/db/db.ts';
import { budgetSummary, computeBudget, getStartMonth, loadBudgetData } from '../../server/budget/engine.ts';
import { importBudgetCsv } from '../../server/budget/import.ts';
import { canRedo, canUndo, getAssigned, redo, setAssigned, setStartMonth, undo } from '../../server/budget/store.ts';
import { TODAY, account, budgetDb, category, group, setStart, tx } from './helpers.ts';

const csv = (text: string) => new TextEncoder().encode(text);
const opts = { today: TODAY };                                  // 2026-12-02: next month is 2027-01
const HEADER = 'Year,Month,Category Group,Category,Assigned';

function catId(db: Db, name: string, groupName: string): number {
  const r = get<{ id: number }>(
    db, 'SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.name = ? AND g.name = ?', name, groupName,
  );
  assert.ok(r, `category ${groupName} / ${name} exists`);
  return r.id;
}

function count(db: Db, sql: string, ...params: Array<string | number>): number {
  return Number(get<{ n: number }>(db, sql, ...params)!.n);
}

const startSetting = (db: Db) => getSetting(db, 'budget_start_month');

// ---------- same category name in several groups ----------

test('a fresh import keeps same-named categories of different groups apart (YNAB "Group: Category")', () => {
  const db = budgetDb();
  const file = [
    '"Month","Category Group/Category","Budgeted"',
    '"Nov 2026","Just for Fun: Gifts","€25,00"',
    '"Nov 2026","Holidays: Gifts","€150,00"',
  ].join('\n');
  const res = importBudgetCsv(db, csv(file), 'ynab.csv', opts);
  assert.equal(res.categoriesCreated, 2);
  assert.equal(res.categoriesMatched, 0);
  assert.deepEqual(res.warnings, [], 'no "de bedragen zijn opgeteld" warning');
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM category_groups WHERE name IN ('Just for Fun', 'Holidays')"), 2);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Gifts', 'Just for Fun')), 2_500);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Gifts', 'Holidays')), 15_000);

  // Importing the same file again matches both and changes nothing.
  const again = importBudgetCsv(db, csv(file), 'ynab.csv', opts);
  assert.deepEqual([again.categoriesCreated, again.categoriesMatched, again.warnings.length], [0, 2, 0]);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'Gifts'"), 2);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Gifts', 'Holidays')), 15_000);
});

test('the Year/Month export with "Onderhoud" under two emoji groups creates one envelope per group', () => {
  const db = budgetDb();
  const file = [HEADER, '2026,11,🚗 Auto,Onderhoud,"40,00"', '2026,11,🏠 Huis,Onderhoud,"75,00"', '2026,12,🏠 Huis,onderhoud,"80,00"'].join('\n');
  const res = importBudgetCsv(db, csv(file), 'eigen.csv', opts);
  assert.equal(res.categoriesCreated, 2);
  assert.deepEqual(res.warnings, []);
  const auto = catId(db, 'Onderhoud', '🚗 Auto');
  const huis = catId(db, 'Onderhoud', '🏠 Huis');
  assert.equal(getAssigned(db, '2026-11', auto), 4_000);
  assert.equal(getAssigned(db, '2026-11', huis), 7_500);
  assert.equal(getAssigned(db, '2026-12', huis), 8_000, 'a case variant in the same group still finds its own envelope');
  assert.equal(getAssigned(db, '2026-12', auto), 0);
});

test('A/Overig exists, the file has A/Overig and B/Overig: group B gets its own Overig', () => {
  const db = budgetDb();
  const a = group(db, 'A', 'expense', 0);
  const overigA = category(db, a, 'Overig');
  const file = [HEADER, '2026,11,A,Overig,"10,00"', '2026,11,B,Overig,"20,00"'].join('\n');
  const res = importBudgetCsv(db, csv(file), 'ab.csv', opts);
  assert.deepEqual([res.categoriesMatched, res.categoriesCreated], [1, 1]);
  assert.deepEqual(res.warnings, []);
  const overigB = catId(db, 'Overig', 'B');
  assert.notEqual(overigB, overigA);
  assert.equal(getAssigned(db, '2026-11', overigA), 1_000);
  assert.equal(getAssigned(db, '2026-11', overigB), 2_000);
});

test('groups A and B exist without the category: one new category in each', () => {
  const db = budgetDb();
  const a = group(db, 'A', 'expense', 0);
  const b = group(db, 'B', 'expense', 1);
  const file = [HEADER, '2026,11,A,Overig,"10,00"', '2026,11,B,Overig,"20,00"'].join('\n');
  const res = importBudgetCsv(db, csv(file), 'ab.csv', opts);
  assert.equal(res.categoriesCreated, 2);
  assert.deepEqual(res.warnings, []);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM categories WHERE group_id = ? AND name = ?', a, 'Overig'), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM categories WHERE group_id = ? AND name = ?', b, 'Overig'), 1);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Overig', 'A')), 1_000);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Overig', 'B')), 2_000);
});

// ---------- undo / redo restore the start month ----------

test('undoing an import into a started plan restores the start month and every number; redo applies it again', () => {
  const db = budgetDb();
  const acc = account(db, { name: 'Betaal' });
  const g = group(db, 'Dagelijks');
  const eten = category(db, g, 'Eten');
  const huur = category(db, g, 'Huur');
  tx(db, acc, '2025-12-20', 2_450_000);                          // part of the opening balance
  tx(db, acc, '2026-03-10', 5_000, { categoryId: eten });        // a refund before the start
  tx(db, acc, '2026-06-10', 20_000);                             // uncategorised inflow before the start
  setStart(db, '2026-12');
  const snapshot = () => {
    const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
    const m = comp.months.get('2026-12')!;
    return { start: comp.startMonth, rta: m.rta, eten: m.categories.get(eten)!.available, uncategorized: m.uncategorized.available, months: comp.months.size };
  };
  const before = snapshot();
  assert.equal(before.rta, 2_475_000);

  const res = importBudgetCsv(db, csv([HEADER, '2026,1,Dagelijks,Huur,"100,00"'].join('\n')), 'jan.csv', opts);
  assert.equal(res.startMonth, '2026-01');
  assert.equal(startSetting(db), '2026-01');

  const u = undo(db);
  assert.ok(u.groupId);
  assert.equal(startSetting(db), '2026-12');
  assert.deepEqual(snapshot(), before);

  assert.equal(redo(db).groupId, u.groupId);
  assert.equal(startSetting(db), '2026-01');
  assert.equal(getAssigned(db, '2026-01', huur), 10_000);
});

test('undoing an import into a fresh plan makes it unstarted again', () => {
  const db = budgetDb();
  importBudgetCsv(db, csv([HEADER, '2026,10,Wonen,Huur,"1.250,00"'].join('\n')), 'okt.csv', opts);
  assert.equal(budgetSummary(db, TODAY).started, true);

  undo(db);
  assert.equal(startSetting(db), null);
  assert.equal(getStartMonth(db), null);
  assert.equal(budgetSummary(db, TODAY).started, false);
  assert.equal(canUndo(db), false);

  redo(db);
  assert.equal(startSetting(db), '2026-10');
  assert.equal(budgetSummary(db, TODAY).started, true);
});

test('an implicit start (allocations without a setting) comes back as implicit after undo', () => {
  const db = budgetDb();
  const g = group(db, 'Wonen');
  const huur = category(db, g, 'Huur');
  setAssigned(db, '2026-08', huur, 100_000);
  const res = importBudgetCsv(db, csv([HEADER, '2026,10,Wonen,Huur,"1.250,00"'].join('\n')), 'okt.csv', opts);
  assert.equal(res.startMonth, '2026-08');
  assert.equal(startSetting(db), '2026-08');
  undo(db);
  assert.equal(startSetting(db), null);
  assert.equal(getStartMonth(db), '2026-08');
});

test('undo keeps a start month that was changed by hand after the import', () => {
  const db = budgetDb();
  setStart(db, '2026-12');
  importBudgetCsv(db, csv([HEADER, '2026,6,Wonen,Huur,"1.250,00"'].join('\n')), 'jun.csv', opts);
  assert.equal(startSetting(db), '2026-06');
  setStartMonth(db, '2026-03', TODAY);
  undo(db);
  assert.equal(startSetting(db), '2026-03');
});

test('two imports undo in stack order; a new action forgets the start month of a discarded import', () => {
  const db = budgetDb();
  setStart(db, '2026-12');
  importBudgetCsv(db, csv([HEADER, '2026,6,Wonen,Huur,"1.250,00"'].join('\n')), 'jun.csv', opts);
  importBudgetCsv(db, csv([HEADER, '2026,2,Wonen,Huur,"1.200,00"'].join('\n')), 'feb.csv', opts);
  assert.equal(startSetting(db), '2026-02');
  undo(db);
  assert.equal(startSetting(db), '2026-06');
  undo(db);
  assert.equal(startSetting(db), '2026-12');
  assert.equal(canRedo(db), true);

  const records = () => all(db, "SELECT key FROM settings WHERE key LIKE 'budget_group_start:%'").length;
  assert.equal(records(), 2);
  setAssigned(db, '2026-12', catId(db, 'Huur', 'Wonen'), 5_000);   // a new action: the redo stack is discarded
  assert.equal(canRedo(db), false);
  assert.equal(records(), 0);
  assert.equal(startSetting(db), '2026-12');
});

test('an import that changes no allocation leaves the start month of a started plan alone', () => {
  const db = budgetDb();
  const g = group(db, 'Wonen');
  const huur = category(db, g, 'Huur');
  setStart(db, '2026-12');
  setAssigned(db, '2026-12', huur, 125_000);
  const file = [HEADER, '2026,1,Wonen,Huur,"0,00"', '2026,12,Wonen,Huur,"1.250,00"'].join('\n');
  const res = importBudgetCsv(db, csv(file), 'zelfde.csv', opts);
  assert.equal(res.startMonth, '2026-12');
  assert.equal(startSetting(db), '2026-12');
});

// ---------- the start month bound ----------

test('a file with only future months starts the budget no later than next month', () => {
  const db = budgetDb();
  const res = importBudgetCsv(db, csv([HEADER, '2027,6,Sparen,Vakantie,"100,00"'].join('\n')), 'toekomst.csv', opts);
  assert.equal(res.startMonth, '2027-01');
  assert.equal(startSetting(db), '2027-01');
  assert.equal(getAssigned(db, '2027-06', catId(db, 'Vakantie', 'Sparen')), 10_000);
  // The same state setStartMonth accepts: next month, not after the earliest allocation.
  setStartMonth(db, '2027-01', TODAY);
  undo(db);
  assert.equal(startSetting(db), null);

  // A started plan keeps its earlier start.
  const db2 = budgetDb();
  setStart(db2, '2026-11');
  assert.equal(importBudgetCsv(db2, csv([HEADER, '2027,6,Sparen,Vakantie,"100,00"'].join('\n')), 'toekomst.csv', opts).startMonth, '2026-11');
  assert.equal(startSetting(db2), '2026-11');
});
