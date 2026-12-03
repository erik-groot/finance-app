// Import of an earlier budget (docs/BUDGET.md §10): a CSV with Year, Month, Category Group, Category and Assigned
// (other columns are ignored), or YNAB's plan export (Month like 'Dec 2026', 'Category Group/Category' or
// separate group and category columns, 'Budgeted' or 'Assigned').
//
// - Categories are matched by exact name within the group, then by name only among expense categories (emoji and
//   inner spacing kept; a case-insensitive comparison is the last resort). Missing categories are created in
//   their group, and the group is created when needed. A category name the file uses under more than one group
//   is only matched within its own group (never by name alone), so "A: Overig" and "B: Overig" stay two
//   envelopes; categories this import created never take rows of another group.
// - The imported values replace the allocations of every imported month (categories missing from the file get 0),
//   as one undoable budget_moves group of kind 'import'.
// - The start month moves to the earliest imported month when that is earlier than the current start (or unset),
//   but never later than next month (the same bound as setStartMonth). The change is recorded with the import's
//   move group, so undo restores the previous start month (or the unset state) and redo applies it again. When
//   the import changes no allocation, a started plan keeps its start month.
import type { BudgetImportResponse } from '../../shared/types.ts';
import { addMonths, isValidMonth, monthOf, todayLocal } from '../../shared/dates.ts';
import { all, get, getSetting, run, setSetting, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { columns, findHeaderRow } from '../import/common.ts';
import { isBlankRecord, parseCsv } from '../import/csv.ts';
import { decodeText } from '../import/decode.ts';
import { parseCents, type DecimalHint } from '../import/numbers.ts';
import { START_MONTH_SETTING, getStartMonth } from './engine.ts';
import {
  BUDGET_MAX_CENTS, MIN_START_MONTH, applyAllocationChanges, monthLabelNl, recordGroupStartMonth, type AllocationChange,
} from './store.ts';

const DEFAULT_COLOR = '#8a8f98';
const MAX_ROWS = 200_000;
const MAX_WARNINGS = 50;
/** Imported months may lie at most this many months after the current month. */
const MAX_FUTURE_MONTHS = 120;

const H = {
  year: ['year', 'jaar'],
  month: ['month', 'maand'],
  group: ['categorygroup', 'categoriegroep', 'group', 'groep'],
  category: ['category', 'categorie'],
  combined: ['categorygroupcategory', 'categoriegroepcategorie'],
  assigned: ['assigned', 'budgeted', 'toegewezen', 'gebudgetteerd'],
} as const;

const MONTHS: Record<string, number> = {
  jan: 1, januari: 1, january: 1, janv: 1,
  feb: 2, februari: 2, february: 2,
  mrt: 3, maa: 3, maart: 3, mar: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  aug: 8, augustus: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/** Groups and categories in a YNAB export that are not envelopes (income, credit card payments, internal). */
const SKIP_GROUPS = new Set(['inflow', 'internal master category', 'credit card payments', 'creditcardbetalingen']);
const SKIP_CATEGORIES = new Set(['inflow: ready to assign', 'ready to assign', 'inflow: to be budgeted', 'to be budgeted', 'uncategorized', 'klaar om toe te wijzen']);

function bad(message: string): never {
  throw new HttpError(400, message);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function monthName(s: string): number | null {
  const k = s.trim().toLowerCase().replace(/\.$/, '');
  return MONTHS[k] ?? null;
}

/**
 * 'YYYY-MM' from a Month cell (and the Year cell when there is one): '2026-12', '2026-12-01', '12/2026',
 * '12-2026', 'Dec 2026', 'december 2026', 'dec. 2026', or with a Year column '12', '1', 'dec', 'December'.
 */
export function parseImportMonth(monthCell: string, yearCell = ''): string | null {
  const m = monthCell.trim();
  const y = yearCell.trim();
  let r: RegExpMatchArray | null;
  if ((r = m.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/))) return valid(Number(r[1]), Number(r[2]));
  if ((r = m.match(/^(\d{1,2})[-/.](\d{4})$/))) return valid(Number(r[2]), Number(r[1]));
  if ((r = m.match(/^([A-Za-z]+)\.?[\s\-']+(\d{4})$/))) {
    const n = monthName(r[1]);
    return n === null ? null : valid(Number(r[2]), n);
  }
  if ((r = m.match(/^(\d{4})\s+([A-Za-z]+)\.?$/))) {
    const n = monthName(r[2]);
    return n === null ? null : valid(Number(r[1]), n);
  }
  if (!/^\d{4}$/.test(y)) return null;
  if (/^\d{1,2}$/.test(m)) return valid(Number(y), Number(m));
  const n = monthName(m);
  return n === null ? null : valid(Number(y), n);
}

function valid(year: number, month: number): string | null {
  const s = `${year}-${pad2(month)}`;
  return isValidMonth(s) ? s : null;
}

/** The decimal separator used by the amounts in the file: the one followed by exactly 1-2 digits at the end. */
function detectDecimal(samples: string[]): DecimalHint {
  let comma = 0;
  let dot = 0;
  for (const s of samples) {
    const t = s.replace(/[^\d.,]/g, '');
    if (/,\d{1,2}$/.test(t)) comma++;
    else if (/\.\d{1,2}$/.test(t)) dot++;
  }
  return comma > dot ? ',' : dot > comma ? '.' : ',';
}

interface ParsedRow { line: number; month: string; group: string; category: string; cents: number }

interface CategoryRow { id: number; name: string; group_id: number; group_name: string; kind: string }

/** Import a budget CSV. Throws HttpError 400 for files it cannot read. */
export function importBudgetCsv(db: Db, bytes: Uint8Array, filename: string, opts: { today?: string } = {}): BudgetImportResponse {
  const today = opts.today ?? todayLocal();
  if (bytes.length === 0) bad('Het bestand is leeg');
  const head = bytes.subarray(0, Math.min(bytes.length, 4096));
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  if (zip || (!utf16 && head.includes(0))) bad(`${filename} is geen CSV-bestand. Exporteer je budget als CSV en probeer het opnieuw.`);

  const { records } = parseCsv(decodeText(bytes).text);
  const headerIdx = findHeaderRow(records, (n) => H.month.some((k) => n.has(k))
    && H.assigned.some((k) => n.has(k))
    && (H.combined.some((k) => n.has(k)) || H.category.some((k) => n.has(k))));
  if (headerIdx < 0) {
    bad('Onbekend formaat. Verwacht een CSV met de kolommen Year, Month, Category Group, Category en Assigned, of de plan-export van YNAB.');
  }
  const cols = columns(records[headerIdx].fields);
  const body = records.slice(headerIdx + 1).filter((r) => !isBlankRecord(r.fields));
  if (body.length === 0) bad('Het bestand bevat geen budgetregels');
  if (body.length > MAX_ROWS) bad(`Het bestand heeft te veel regels (maximaal ${MAX_ROWS})`);

  const warnings: string[] = [];
  let suppressed = 0;
  const warn = (w: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(w);
    else suppressed++;
  };

  const amountOf = (fields: string[]) => cols.get(fields, ...H.assigned).replace(/[^\d.,()+\-\u2212]/g, '');
  const hint = detectDecimal(body.map((r) => amountOf(r.fields)));
  const hasSeparate = cols.has(...H.category);
  const latest = addMonths(monthOf(today), MAX_FUTURE_MONTHS);
  const rows: ParsedRow[] = [];
  let skippedSpecial = 0;
  for (const r of body) {
    const f = r.fields;
    const month = parseImportMonth(cols.get(f, ...H.month), cols.get(f, ...H.year));
    if (month === null) {
      warn(`Regel ${r.line}: maand "${cols.get(f, ...H.month)}" niet herkend, overgeslagen`);
      continue;
    }
    if (month < MIN_START_MONTH || month > latest) {
      warn(`Regel ${r.line}: ${monthLabelNl(month)} ligt buiten het bereik van het budget, overgeslagen`);
      continue;
    }
    let group = hasSeparate ? cols.get(f, ...H.group) : '';
    let category = hasSeparate ? cols.get(f, ...H.category) : '';
    const combined = cols.get(f, ...H.combined);
    if ((!category || !group) && combined) {
      const sep = combined.indexOf(': ');
      if (sep > 0) {
        group = group || combined.slice(0, sep).trim();
        category = category || combined.slice(sep + 2).trim();
      } else {
        category = category || combined;
      }
    }
    if (SKIP_GROUPS.has(group.toLowerCase()) || SKIP_CATEGORIES.has(category.toLowerCase()) || SKIP_CATEGORIES.has(combined.toLowerCase())) {
      skippedSpecial++;
      continue;
    }
    if (!category) {
      warn(`Regel ${r.line}: geen categorie, overgeslagen`);
      continue;
    }
    if (category.length > 60 || group.length > 60) {
      warn(`Regel ${r.line}: naam van groep of categorie is langer dan 60 tekens, overgeslagen`);
      continue;
    }
    const raw = cols.get(f, ...H.assigned);
    const amount = amountOf(f);
    const cents = raw === '' || raw === '-' ? 0 : amount === '' ? null : parseCents(amount, hint);
    if (cents === null || Math.abs(cents) > BUDGET_MAX_CENTS) {
      warn(`Regel ${r.line}: bedrag "${raw}" niet herkend, overgeslagen`);
      continue;
    }
    rows.push({ line: r.line, month, group: group || 'Geïmporteerd', category, cents });
  }
  if (skippedSpecial > 0) warn(`${skippedSpecial} regel(s) voor inkomsten, creditcardbetalingen of interne categorieën overgeslagen`);
  if (rows.length === 0) bad('Geen geldige budgetregels gevonden. Controleer de kolommen Month, Category en Assigned.');

  // Category names (case-insensitive, like the matching below) that the file uses under more than one group.
  const groupsByName = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = r.category.toLowerCase();
    let s = groupsByName.get(k);
    if (!s) groupsByName.set(k, (s = new Set()));
    s.add(r.group.toLowerCase());
  }
  const fileAmbiguous = (name: string) => (groupsByName.get(name.toLowerCase())?.size ?? 0) > 1;

  return transaction(db, () => {
    // The raw setting (null = not started) for undo; the effective start (setting, else earliest allocation) for
    // the new start month.
    const rawSetting = getSetting(db, START_MONTH_SETTING);
    const previousSetting = rawSetting !== null && isValidMonth(rawSetting) ? rawSetting : null;
    const previousStart = getStartMonth(db);
    const cats = all<CategoryRow>(
      db,
      `SELECT c.id, c.name, c.group_id, g.name AS group_name, g.kind
         FROM categories c JOIN category_groups g ON g.id = c.group_id
        ORDER BY g.sort_order, g.name, g.id, c.sort_order, c.name, c.id`,
    );
    const groups = all<{ id: number; name: string; kind: string }>(db, 'SELECT id, name, kind FROM category_groups ORDER BY sort_order, name, id');
    const matched = new Set<number>();
    const created = new Set<number>();
    const resolved = new Map<string, number | null>();

    const findGroup = (name: string) => groups.find((g) => g.name === name) ?? groups.find((g) => g.name.toLowerCase() === name.toLowerCase());

    const resolve = (groupName: string, name: string, line: number): number | null => {
      const key = `${groupName}\u0000${name}`;
      if (resolved.has(key)) return resolved.get(key)!;
      const expense = cats.filter((c) => c.kind === 'expense');
      const group = findGroup(groupName);
      const unique = (list: CategoryRow[]) => (list.length === 1 ? list[0] : undefined);
      // Name-only matching: not for a name the file uses under several groups, and never onto a category this
      // import created (it belongs to the group of the row that created it).
      const pool = fileAmbiguous(name) ? [] : expense.filter((c) => !created.has(c.id));
      let hit: CategoryRow | undefined;
      if (group && group.kind === 'expense') hit = expense.find((c) => c.group_id === group.id && c.name === name);
      hit ??= unique(pool.filter((c) => c.name === name));
      if (!hit && group && group.kind === 'expense') hit = expense.find((c) => c.group_id === group.id && c.name.toLowerCase() === name.toLowerCase());
      hit ??= unique(pool.filter((c) => c.name.toLowerCase() === name.toLowerCase()));
      let id: number | null = null;
      if (hit) {
        id = hit.id;
        if (!created.has(id)) matched.add(id);
      } else if (group && group.kind !== 'expense') {
        warn(`Regel ${line}: groep "${groupName}" is geen uitgavengroep; "${name}" overgeslagen`);
      } else {
        let g = group;
        if (!g) {
          const sort = Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM category_groups')!.n);
          const gid = run(db, "INSERT INTO category_groups (name, kind, sort_order) VALUES (?, 'expense', ?)", groupName, sort).lastInsertRowid;
          g = { id: gid, name: groupName, kind: 'expense' };
          groups.push(g);
        }
        const sort = Number(get<{ n: number }>(db, 'SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories WHERE group_id = ?', g.id)!.n);
        id = run(db, 'INSERT INTO categories (group_id, name, color, sort_order) VALUES (?, ?, ?, ?)', g.id, name, DEFAULT_COLOR, sort).lastInsertRowid;
        cats.push({ id, name, group_id: g.id, group_name: g.name, kind: 'expense' });
        created.add(id);
      }
      resolved.set(key, id);
      return id;
    };

    // month -> category -> cents
    const values = new Map<string, Map<number, number>>();
    const seenLine = new Map<string, number>();
    for (const r of rows) {
      const id = resolve(r.group, r.category, r.line);
      if (id === null) continue;
      let m = values.get(r.month);
      if (!m) values.set(r.month, (m = new Map()));
      const key = `${r.month}:${id}`;
      if (seenLine.has(key)) {
        warn(`Regel ${r.line}: ${r.category} staat in ${monthLabelNl(r.month)} al op regel ${seenLine.get(key)}; de bedragen zijn opgeteld`);
      } else {
        seenLine.set(key, r.line);
      }
      m.set(id, (m.get(id) ?? 0) + r.cents);
    }
    if (values.size === 0) bad('Geen geldige budgetregels gevonden');

    // Replace every imported month: file values, and 0 for the other expense categories that had an allocation.
    const months = [...values.keys()].sort();
    const changes: AllocationChange[] = [];
    let allocations = 0;
    for (const month of months) {
      const m = values.get(month)!;
      const existing = all<{ category_id: number }>(
        db,
        `SELECT a.category_id FROM budget_allocations a
           JOIN categories c ON c.id = a.category_id JOIN category_groups g ON g.id = c.group_id
          WHERE a.month = ? AND g.kind = 'expense'`,
        month,
      );
      for (const e of existing) if (!m.has(e.category_id)) changes.push({ month, categoryId: e.category_id, toCents: 0 });
      for (const [categoryId, cents] of m) {
        if (Math.abs(cents) > BUDGET_MAX_CENTS) bad(`Het bedrag voor categorie ${categoryId} in ${monthLabelNl(month)} is te groot`);
        changes.push({ month, categoryId, toCents: cents });
        if (cents !== 0) allocations++;
      }
    }
    const groupId = applyAllocationChanges(db, changes, 'import');

    // The effective start before the import (the setting, else the earliest allocation) moves back when the file
    // starts earlier, but never past next month (setStartMonth's bound; start <= earliest allocation still holds).
    // It is stored explicitly, and the change is recorded with the move group so undo / redo restore it.
    const nextMonth = addMonths(monthOf(today), 1);
    const candidate = months[0] < nextMonth ? months[0] : nextMonth;
    let startMonth = previousStart === null || candidate < previousStart ? candidate : previousStart;
    if (groupId !== null) {
      if (startMonth !== previousSetting) {
        setSetting(db, START_MONTH_SETTING, startMonth);
        recordGroupStartMonth(db, groupId, previousSetting, startMonth);
      }
    } else if (previousStart !== null) {
      // Nothing changed, so there is nothing to undo: a started plan keeps its start month.
      startMonth = previousStart;
    } else {
      // Not started and nothing to undo (e.g. a file with only zeros): starting is like 'Budget starten'.
      setSetting(db, START_MONTH_SETTING, startMonth);
    }

    if (suppressed > 0) warnings.push(`En nog ${suppressed} meldingen`);
    return {
      months: months.length,
      categoriesMatched: matched.size,
      categoriesCreated: created.size,
      allocations,
      startMonth,
      warnings,
    };
  });
}
