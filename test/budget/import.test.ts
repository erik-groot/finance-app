// Import of an earlier budget (docs/BUDGET.md §10) with synthetic CSVs: the Year/Month/Category Group/Category/
// Assigned export (emoji category names) and a YNAB plan export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { all, get, getSetting, type Db } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import { computeBudget, getStartMonth, loadBudgetData } from '../../server/budget/engine.ts';
import { importBudgetCsv, parseImportMonth } from '../../server/budget/import.ts';
import { canUndo, getAssigned, setAssigned, undo } from '../../server/budget/store.ts';
import { TODAY, budgetDb, category, group, setStart } from './helpers.ts';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/budget/${name}`, import.meta.url)));
const csv = (text: string) => new TextEncoder().encode(text);
const opts = { today: TODAY };

function throwsStatus(fn: () => unknown, status: number, re?: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof HttpError, `expected HttpError, got ${String(e)}`);
    assert.equal(e.status, status, e.message);
    if (re) assert.match(e.message, re);
    return true;
  });
}

function catId(db: Db, name: string, groupName?: string): number {
  const r = groupName
    ? get<{ id: number }>(db, 'SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.name = ? AND g.name = ?', name, groupName)
    : get<{ id: number }>(db, 'SELECT id FROM categories WHERE name = ?', name);
  assert.ok(r, `category ${groupName ?? '*'} / ${name} exists`);
  return r.id;
}

function importGroups(db: Db): string[] {
  return all<{ group_id: string }>(db, "SELECT DISTINCT group_id FROM budget_moves WHERE kind = 'import'").map((r) => r.group_id);
}

/** Existing structure: one group matches exactly, one category only by name (in another group). */
function existing() {
  const db = budgetDb();
  const vast = group(db, '🏠 Vaste lasten', 'expense', 0);
  const daily = group(db, 'Dagelijks', 'expense', 1);
  group(db, 'Inkomsten', 'income', 2);
  const huur = category(db, vast, '🏠Huur');
  const boodschappen = category(db, daily, '🛒Boodschappen');
  return { db, vast, daily, huur, boodschappen };
}

test('parseImportMonth understands the usual month notations', () => {
  assert.equal(parseImportMonth('10', '2026'), '2026-10');
  assert.equal(parseImportMonth('1', '2027'), '2027-01');
  assert.equal(parseImportMonth('oktober', '2026'), '2026-10');
  assert.equal(parseImportMonth('Mrt', '2026'), '2026-03');
  assert.equal(parseImportMonth('May', '2026'), '2026-05');
  assert.equal(parseImportMonth('Dec 2026'), '2026-12');
  assert.equal(parseImportMonth('dec. 2026'), '2026-12');
  assert.equal(parseImportMonth('december 2026'), '2026-12');
  assert.equal(parseImportMonth('okt 2026'), '2026-10');
  assert.equal(parseImportMonth('2026-12'), '2026-12');
  assert.equal(parseImportMonth('2026-12-01'), '2026-12');
  assert.equal(parseImportMonth('12/2026'), '2026-12');
  assert.equal(parseImportMonth('2026 dec'), '2026-12');
  assert.equal(parseImportMonth('13', '2026'), null);
  assert.equal(parseImportMonth('Smarch 2026'), null);
  assert.equal(parseImportMonth('10'), null);
  assert.equal(parseImportMonth(''), null);
});

test('imports the Year/Month export: matches, creates missing categories and groups, sets the start month', () => {
  const { db, vast, huur, boodschappen } = existing();
  const res = importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  assert.deepEqual(res, {
    months: 2,
    categoriesMatched: 2,
    categoriesCreated: 3,
    allocations: 9,
    startMonth: '2026-10',
    warnings: [],
  });
  assert.equal(getSetting(db, 'budget_start_month'), '2026-10');

  // Exact match in the group, and a name-only match in another group (no '🛒 Dagelijks' group is created).
  assert.equal(getAssigned(db, '2026-10', huur), 125_000);
  assert.equal(getAssigned(db, '2026-11', boodschappen), 42_550);
  assert.equal(get(db, "SELECT 1 AS x FROM category_groups WHERE name = '🛒 Dagelijks'"), undefined);

  // Created: Netflix in the existing group, the two other groups as new expense groups.
  const netflix = catId(db, '📺Netflix (27e)', '🏠 Vaste lasten');
  assert.equal(get<{ group_id: number }>(db, 'SELECT group_id FROM categories WHERE id = ?', netflix)!.group_id, vast);
  assert.equal(getAssigned(db, '2026-11', netflix), 1_399);
  const wegenbelasting = catId(db, '🚗Wegenbelasting', '🎁 Jaarlijks');
  const vakantie = catId(db, '✈️Vakantie', '🐷 Spaarpotjes');
  assert.deepEqual(
    all<{ name: string; kind: string }>(db, "SELECT name, kind FROM category_groups WHERE name IN ('🎁 Jaarlijks', '🐷 Spaarpotjes') ORDER BY sort_order")
      .map((g) => ({ ...g })),
    [{ name: '🎁 Jaarlijks', kind: 'expense' }, { name: '🐷 Spaarpotjes', kind: 'expense' }],
  );
  assert.equal(getAssigned(db, '2026-11', wegenbelasting), 4_500);
  assert.equal(getAssigned(db, '2026-10', vakantie), 10_000);
  assert.equal(get(db, "SELECT 1 AS x FROM budget_allocations WHERE month = '2026-11' AND category_id = ?", vakantie), undefined, '0 is not stored');

  // One undoable group; the engine sees the plan.
  assert.equal(importGroups(db).length, 1);
  const comp = computeBudget(loadBudgetData(db, TODAY), '2026-12');
  assert.equal(comp.startMonth, '2026-10');
  assert.equal(comp.months.get('2026-10')!.a, 125_000 + 1_399 + 45_000 + 4_500 + 10_000);
  assert.equal(canUndo(db), true);
  undo(db);
  assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM budget_allocations')!.n, 0);
});

test('re-importing replaces the allocations of the imported months only', () => {
  const { db, huur, boodschappen } = existing();
  importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  const netflix = catId(db, '📺Netflix (27e)');
  setAssigned(db, '2026-12', huur, 125_000);                 // a month that is not in the file
  setAssigned(db, '2026-11', netflix, 2_000);                // changed after the import

  // The same file again: only the changed value is put back; no new categories.
  const again = importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  assert.equal(again.categoriesCreated, 0);
  assert.equal(again.categoriesMatched, 5);
  assert.equal(getAssigned(db, '2026-11', netflix), 1_399);
  assert.equal(importGroups(db).length, 2);

  // Unchanged file -> nothing to log.
  importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  assert.equal(importGroups(db).length, 2);

  // A smaller file for November: Huur changes, Boodschappen is missing (-> 0), other months stay.
  const smaller = [
    'Year,Month,Category Group,Category,Assigned',
    '2026,11,🏠 Vaste lasten,🏠Huur,"1.300,00"',
    '2026,11,🏠 Vaste lasten,📺Netflix (27e),"13,99"',
  ].join('\n');
  const res = importBudgetCsv(db, csv(smaller), 'nov.csv', opts);
  assert.equal(res.months, 1);
  assert.equal(res.startMonth, '2026-10');
  assert.equal(getAssigned(db, '2026-11', huur), 130_000);
  assert.equal(getAssigned(db, '2026-11', boodschappen), 0);
  assert.equal(getAssigned(db, '2026-11', catId(db, '🚗Wegenbelasting')), 0);
  assert.equal(getAssigned(db, '2026-10', boodschappen), 45_000, 'October untouched');
  assert.equal(getAssigned(db, '2026-12', huur), 125_000, 'December untouched');
});

test('imports a YNAB plan export: Budgeted, "Sep 2026" months, skips Inflow and credit card payments', () => {
  const db = budgetDb();
  const vast = group(db, 'Vaste lasten', 'expense', 0);
  const huur = category(db, vast, 'Huur');
  setStart(db, '2026-11');
  const res = importBudgetCsv(db, fixture('ynab-plan.csv'), 'ynab-plan.csv', opts);
  assert.equal(res.months, 2);
  assert.equal(res.categoriesMatched, 1);
  assert.equal(res.categoriesCreated, 2);
  assert.equal(res.allocations, 6);
  assert.equal(res.startMonth, '2026-09', 'moved back from November');
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /4 regel\(s\) voor inkomsten, creditcardbetalingen/);
  assert.equal(getAssigned(db, '2026-09', huur), 120_000);
  assert.equal(getAssigned(db, '2026-10', catId(db, 'Uit eten', 'Leuke dingen')), 9_550);
  assert.equal(get(db, "SELECT 1 AS x FROM categories WHERE name IN ('Visa', 'Ready to Assign')"), undefined);
  assert.equal(get(db, "SELECT 1 AS x FROM category_groups WHERE name IN ('Inflow', 'Credit Card Payments')"), undefined);
});

test('the start month only moves back, never forward', () => {
  const { db } = existing();
  setStart(db, '2026-01');
  const res = importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  assert.equal(res.startMonth, '2026-01');
  assert.equal(getStartMonth(db), '2026-01');
});

test('without a start setting, earlier allocations count as the start', () => {
  const { db, huur } = existing();
  setAssigned(db, '2026-08', huur, 100_000);                 // implicit start: August
  const res = importBudgetCsv(db, fixture('budget-export.csv'), 'budget-export.csv', opts);
  assert.equal(res.startMonth, '2026-08');
  assert.equal(getSetting(db, 'budget_start_month'), '2026-08');
});

test('combined Category Group/Category column, dot decimals with a currency sign, semicolons and Dutch headers', () => {
  const db = budgetDb();
  const ynabUs = [
    '﻿"Month","Category Group/Category","Budgeted"',
    '"Nov 2026","Bills: Rent","$1,234.50"',
    '"Nov 2026","Bills: Phone","$40.00"',
    '"Nov 2026","Fun: Eating out","($12.25)"',
    '"Dec 2026","Bills: Rent","$1,234.50"',
  ].join('\r\n');
  const r1 = importBudgetCsv(db, csv(ynabUs), 'us.csv', opts);
  assert.equal(r1.categoriesCreated, 3);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Rent', 'Bills')), 123_450);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Eating out', 'Fun')), -1_225);

  const db2 = budgetDb();
  const dutch = [
    'Jaar;Maand;Categoriegroep;Categorie;Toegewezen',
    '2026;november;Wonen;Huur;1.250',
    '2026;november;Wonen;Energie;€ 150,5',
    '2026;december;Wonen;Huur;1.250',
  ].join('\n');
  const r2 = importBudgetCsv(db2, csv(dutch), 'nl.csv', opts);
  assert.equal(r2.months, 2);
  assert.equal(getAssigned(db2, '2026-11', catId(db2, 'Huur')), 125_000);
  assert.equal(getAssigned(db2, '2026-11', catId(db2, 'Energie')), 15_050);
});

test('matching: exact in the group first, then a unique name, then case-insensitive; ambiguous names are created', () => {
  const db = budgetDb();
  const a = group(db, 'A', 'expense', 0);
  const b = group(db, 'B', 'expense', 1);
  const inc = group(db, 'Inkomen', 'income', 2);
  const overigA = category(db, a, 'Overig');
  const overigB = category(db, b, 'Overig');
  const kleding = category(db, b, 'Kleding');
  category(db, inc, 'Salaris');
  const file = [
    'Year,Month,Category Group,Category,Assigned',
    '2026,11,B,Overig,10',          // exact in group B
    '2026,11,Nieuw,Kleding,20',     // unique name elsewhere -> B/Kleding, group Nieuw not created for it
    '2026,11,a,overig,30',          // case-insensitive group and name -> A/Overig
    '2026,11,C,Overig,40',          // ambiguous name only -> created in new group C
    '2026,11,Inkomen,Bonus,50',     // income group: skipped with a warning
  ].join('\n');
  const res = importBudgetCsv(db, csv(file), 'm.csv', opts);
  assert.equal(getAssigned(db, '2026-11', overigB), 1_000);
  assert.equal(getAssigned(db, '2026-11', kleding), 2_000);
  assert.equal(getAssigned(db, '2026-11', overigA), 3_000);
  const overigC = catId(db, 'Overig', 'C');
  assert.equal(getAssigned(db, '2026-11', overigC), 4_000);
  assert.equal(get(db, "SELECT 1 AS x FROM category_groups WHERE name = 'Nieuw'"), undefined);
  assert.equal(get(db, "SELECT 1 AS x FROM categories WHERE name = 'Bonus'"), undefined);
  assert.equal(res.categoriesMatched, 3);
  assert.equal(res.categoriesCreated, 1);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /Inkomen.*geen uitgavengroep/);
});

test('bad rows become warnings; duplicate rows are added up', () => {
  const db = budgetDb();
  const file = [
    'Year,Month,Category Group,Category,Assigned',
    '2026,11,Wonen,Huur,"1.000,00"',
    '2026,11,Wonen,Huur,"250,00"',
    '2026,13,Wonen,Huur,"10,00"',
    '2026,11,Wonen,,"10,00"',
    '2026,11,Wonen,Energie,veel',
    '1999,11,Wonen,Huur,"10,00"',
    '2026,11,Wonen,Water,',
  ].join('\n');
  const res = importBudgetCsv(db, csv(file), 'w.csv', opts);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Huur')), 125_000);
  assert.equal(getAssigned(db, '2026-11', catId(db, 'Water')), 0);
  assert.equal(res.allocations, 1);
  assert.equal(res.warnings.length, 5);
  assert.ok(res.warnings.some((w) => /Regel 3: Huur staat in november 2026 al op regel 2; de bedragen zijn opgeteld/.test(w)));
  assert.ok(res.warnings.some((w) => /Regel 4: maand "13" niet herkend/.test(w)));
  assert.ok(res.warnings.some((w) => /Regel 5: geen categorie/.test(w)));
  assert.ok(res.warnings.some((w) => /Regel 6: bedrag "veel" niet herkend/.test(w)));
  assert.ok(res.warnings.some((w) => /Regel 7: november 1999 ligt buiten het bereik/.test(w)));
});

test('files it cannot read are refused with a Dutch message', () => {
  const db = budgetDb();
  throwsStatus(() => importBudgetCsv(db, new Uint8Array(), 'leeg.csv', opts), 400, /leeg/);
  throwsStatus(() => importBudgetCsv(db, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'budget.xlsx', opts), 400, /geen CSV/);
  throwsStatus(() => importBudgetCsv(db, csv('Datum,Bedrag\n2026-11-01,10'), 'x.csv', opts), 400, /Onbekend formaat/);
  throwsStatus(() => importBudgetCsv(db, csv('Year,Month,Category,Assigned\n'), 'x.csv', opts), 400, /geen budgetregels/);
  throwsStatus(() => importBudgetCsv(db, csv('Year,Month,Category,Assigned\n2026,13,Huur,10'), 'x.csv', opts), 400, /Geen geldige budgetregels/);
  assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM categories')!.n, 0);
  assert.equal(getSetting(db, 'budget_start_month'), null);
});
