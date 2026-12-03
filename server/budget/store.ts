// Budget writes (docs/BUDGET.md §8): every change to budget_allocations goes through this module, inside one
// DB transaction, and is logged in budget_moves. Also targets, snoozes, the start month and deleting a category
// with reassignment. Reading and computing the budget lives in engine.ts.
//
// The move log and undo/redo:
//   - One user action = one group (random UUID) of budget_moves rows. Every row moves `amount_cents` (> 0) from
//     `from_category_id` to `to_category_id` in `month`; NULL = Klaar om toe te wijzen. Setting Assigned to a value
//     logs the difference as a move from or to RTA. So for every category and month, the allocation equals the sum
//     of the moves into it minus the moves out of it over all groups that are not undone.
//   - `undone`: 0 = active, 1 = undone and still redoable, 2 = undone and no longer redoable.
//   - Undo applies the inverse of the newest active group (all its months) and sets undone = 1.
//   - Redo re-applies the undone group that was undone last. Undo always takes the newest active group, so among
//     the redoable groups that is the oldest one. It sets undone = 0 again.
//   - A new action turns every redoable group (1) into 2: redo is only possible directly after undo.
//   - A group may also move the start month (a budget import). That change is kept in the setting
//     `budget_group_start:<group id>` = {"prev": old setting or null, "next": new setting}; undo puts the old
//     start month back (or unsets it) and redo applies the new one again.
//   - A row whose two sides are the same (a self-move, only left behind by deleting a category) is net zero and
//     is ignored: deleting a category removes them, and undo / redo / the history skip any left in older data.
//   The whole stack is derived from budget_moves (flag plus order); there is no other state.
import { randomUUID } from 'node:crypto';
import type { BudgetMove, Target, TargetBehavior, TargetCadence, TargetInput, TargetType } from '../../shared/types.ts';
import { addMonths, isValidDate, isValidMonth, monthOf } from '../../shared/dates.ts';
import { categorizeTransactions } from '../categorize/rules.ts';
import { all, get, getSetting, nowIso, run, setSetting, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { START_MONTH_SETTING } from './engine.ts';
import { MONTH_NAMES_NL, rowToTarget, targetPeriod } from './targets.ts';

/** Largest absolute amount of a budget value or move: 100 million euro (±1e10 cents). */
export const BUDGET_MAX_CENTS = 10_000_000_000;
export const RTA_NAME = 'Klaar om toe te wijzen';
/** Earliest start month we accept (keeps the month chain short). */
export const MIN_START_MONTH = '2000-01';

const ACTIVE = 0;
const UNDONE = 1;
const DISCARDED = 2;

/** SQL condition for a budget_moves row that actually moves money (not a self-move left by a category delete). */
const REAL_MOVE = 'from_category_id IS NOT to_category_id';
/** Settings key prefix for the start month change of a move group (see the header). */
const GROUP_START_PREFIX = 'budget_group_start:';

function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

/** 'november 2026'. */
export function monthLabelNl(month: string): string {
  return `${MONTH_NAMES_NL[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

// ---------- validation ----------

export function assertMonth(month: unknown, label = 'Maand'): string {
  if (!isValidMonth(month)) fail(400, `${label} is ongeldig (verwacht JJJJ-MM)`);
  return month;
}

export function assertCents(v: unknown, label: string, opts: { positive?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) fail(400, `${label} moet een geheel aantal centen zijn`);
  if (opts.positive && v <= 0) fail(400, `${label} moet groter dan 0 zijn`);
  if (Math.abs(v) > BUDGET_MAX_CENTS) fail(400, `${label} is te groot (maximaal 100 miljoen euro)`);
  return v;
}

interface CategoryInfo { id: number; name: string; kind: string; groupId: number; groupName: string }

function categoryInfo(db: Db, id: number): CategoryInfo | undefined {
  return get<CategoryInfo>(
    db,
    `SELECT c.id, c.name, g.kind, g.id AS groupId, g.name AS groupName
       FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.id = ?`,
    id,
  );
}

/** 400 unless the category exists and sits in an expense group (only envelopes take assignments and targets). */
export function requireExpenseCategory(db: Db, id: number, label = 'Categorie'): CategoryInfo {
  const c = Number.isSafeInteger(id) && id > 0 ? categoryInfo(db, id) : undefined;
  if (!c) fail(400, `${label} bestaat niet`);
  if (c.kind !== 'expense') fail(400, `${c.name} is geen uitgavencategorie; alleen categorieën in een uitgavengroep hebben een budget`);
  return c;
}

// ---------- allocations ----------

export function getAssigned(db: Db, month: string, categoryId: number): number {
  return Number(get<{ v: number }>(db, 'SELECT assigned_cents AS v FROM budget_allocations WHERE month = ? AND category_id = ?', month, categoryId)?.v ?? 0);
}

/** Write Assigned(c, m); a value of 0 deletes the row. */
function writeAssigned(db: Db, month: string, categoryId: number, value: number): void {
  if (value === 0) {
    run(db, 'DELETE FROM budget_allocations WHERE month = ? AND category_id = ?', month, categoryId);
  } else {
    run(
      db,
      `INSERT INTO budget_allocations (month, category_id, assigned_cents) VALUES (?, ?, ?)
       ON CONFLICT(month, category_id) DO UPDATE SET assigned_cents = excluded.assigned_cents`,
      month, categoryId, value,
    );
  }
}

function addToAssigned(db: Db, month: string, categoryId: number, delta: number, label?: string): number {
  const next = getAssigned(db, month, categoryId) + delta;
  if (label !== undefined && Math.abs(next) > BUDGET_MAX_CENTS) fail(400, `${label} wordt te groot (maximaal 100 miljoen euro)`);
  writeAssigned(db, month, categoryId, next);
  return next;
}

// ---------- move log ----------

interface MoveLine { month: string; from: number | null; to: number | null; amount: number }

/** The move that changes Assigned(c, m) by `delta` (from or to RTA). */
function deltaLine(month: string, categoryId: number, delta: number): MoveLine {
  return delta > 0 ? { month, from: null, to: categoryId, amount: delta } : { month, from: categoryId, to: null, amount: -delta };
}

/** Log one user action. Returns the group id, or null when nothing changed. Clears the redo stack. */
function logGroup(db: Db, kind: string, lines: MoveLine[]): string | null {
  const real = lines.filter((l) => l.amount > 0 && l.from !== l.to);
  if (real.length === 0) return null;
  const groupId = randomUUID();
  const createdAt = nowIso();
  for (const g of all<{ group_id: string }>(db, 'SELECT DISTINCT group_id FROM budget_moves WHERE undone = ?', UNDONE)) {
    setSetting(db, GROUP_START_PREFIX + g.group_id, null);
  }
  run(db, 'UPDATE budget_moves SET undone = ? WHERE undone = ?', DISCARDED, UNDONE);
  for (const l of real) {
    run(
      db,
      `INSERT INTO budget_moves (group_id, month, from_category_id, to_category_id, amount_cents, kind, undone, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      groupId, l.month, l.from, l.to, l.amount, kind, ACTIVE, createdAt,
    );
  }
  return groupId;
}

// ---------- mutations ----------

/** Set Assigned(c, m) to a value; the difference is logged as one 'assign' move. Returns the group id or null. */
export function setAssigned(db: Db, month: string, categoryId: number, assignedCents: number): string | null {
  assertMonth(month);
  assertCents(assignedCents, 'Toegewezen');
  return transaction(db, () => {
    requireExpenseCategory(db, categoryId);
    const current = getAssigned(db, month, categoryId);
    if (current === assignedCents) return null;
    writeAssigned(db, month, categoryId, assignedCents);
    return logGroup(db, 'assign', [deltaLine(month, categoryId, assignedCents - current)]);
  });
}

/**
 * Move `amountCents` from one category to another in `month` (null = Klaar om toe te wijzen). Covering
 * overspending is a move into the overspent category. Returns the group id.
 */
export function moveMoney(db: Db, month: string, fromCategoryId: number | null, toCategoryId: number | null, amountCents: number): string | null {
  assertMonth(month);
  assertCents(amountCents, 'Bedrag', { positive: true });
  if (fromCategoryId === toCategoryId) {
    fail(400, fromCategoryId === null ? 'Kies een categorie om geld naar of van te verplaatsen' : 'Kies twee verschillende categorieën');
  }
  return transaction(db, () => {
    if (fromCategoryId !== null) requireExpenseCategory(db, fromCategoryId, 'De categorie waar het geld vandaan komt');
    if (toCategoryId !== null) requireExpenseCategory(db, toCategoryId, 'De categorie waar het geld heen gaat');
    if (fromCategoryId !== null) addToAssigned(db, month, fromCategoryId, -amountCents, 'Toegewezen');
    if (toCategoryId !== null) addToAssigned(db, month, toCategoryId, amountCents, 'Toegewezen');
    // From or to RTA is an assignment ('assign'); between two categories a move ('move').
    const kind = fromCategoryId !== null && toCategoryId !== null ? 'move' : 'assign';
    return logGroup(db, kind, [{ month, from: fromCategoryId, to: toCategoryId, amount: amountCents }]);
  });
}

export interface AllocationChange {
  month: string;
  categoryId: number;
  /** New Assigned value. */
  toCents: number;
}

/**
 * Set several Assigned values (any months) as one logged action, e.g. an auto-assign (`auto:<strategy>`) or a
 * budget import (`import`). Later entries for the same month and category win. Returns the group id or null.
 */
export function applyAllocationChanges(db: Db, changes: AllocationChange[], kind: string): string | null {
  for (const c of changes) {
    assertMonth(c.month);
    assertCents(c.toCents, 'Toegewezen');
  }
  return transaction(db, () => {
    const checked = new Set<number>();
    const lines: MoveLine[] = [];
    for (const c of changes) {
      if (!checked.has(c.categoryId)) {
        requireExpenseCategory(db, c.categoryId);
        checked.add(c.categoryId);
      }
      const current = getAssigned(db, c.month, c.categoryId);
      if (current === c.toCents) continue;
      writeAssigned(db, c.month, c.categoryId, c.toCents);
      lines.push(deltaLine(c.month, c.categoryId, c.toCents - current));
    }
    return logGroup(db, kind, lines);
  });
}

// ---------- undo / redo ----------

export interface UndoResult {
  /** The group that was undone or redone; null when there was nothing to do. */
  groupId: string | null;
  /** Months the group touched, in order of first appearance. */
  months: string[];
}

interface MoveRow { id: number; month: string; from_category_id: number | null; to_category_id: number | null; amount_cents: number }

function applyGroup(db: Db, groupId: string, direction: 1 | -1): string[] {
  const rows = all<MoveRow>(
    db,
    `SELECT id, month, from_category_id, to_category_id, amount_cents FROM budget_moves WHERE group_id = ? ORDER BY id`,
    groupId,
  );
  const months: string[] = [];
  const ordered = direction === 1 ? rows : [...rows].reverse();
  for (const r of ordered) {
    const amount = Number(r.amount_cents) * direction;
    // A NULL side is RTA (or a category that was deleted without history: its money is back in RTA).
    if (r.from_category_id !== null) addToAssigned(db, r.month, r.from_category_id, -amount);
    if (r.to_category_id !== null) addToAssigned(db, r.month, r.to_category_id, amount);
  }
  for (const r of rows) if (!months.includes(r.month)) months.push(r.month);
  return months;
}

interface StartMonthChange { prev: string | null; next: string }

/**
 * Record that move group `groupId` changed the start month setting from `prev` (null = unset) to `next`, so undo
 * and redo of that group restore it. Call inside the transaction that logged the group.
 */
export function recordGroupStartMonth(db: Db, groupId: string, prev: string | null, next: string): void {
  setSetting(db, GROUP_START_PREFIX + groupId, JSON.stringify({ prev, next }));
}

function groupStartMonth(db: Db, groupId: string): StartMonthChange | null {
  const raw = getSetting(db, GROUP_START_PREFIX + groupId);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<StartMonthChange> | null;
    if (v && (v.prev === null || isValidMonth(v.prev)) && isValidMonth(v.next)) return { prev: v.prev, next: v.next };
  } catch { /* ignore a damaged value */ }
  return null;
}

/**
 * Undo the newest active group: restores every month it touched (and the start month it changed). With
 * `expectedGroupId` (a toast's "Ongedaan maken" names its own action) nothing is undone and a 409 is thrown
 * when that group is no longer the newest active one, so an older toast never undoes a newer change.
 */
export function undo(db: Db, expectedGroupId: string | null = null): UndoResult {
  return transaction(db, () => {
    const g = get<{ group_id: string }>(
      db,
      `SELECT group_id FROM budget_moves WHERE undone = ? AND ${REAL_MOVE} GROUP BY group_id ORDER BY MIN(id) DESC LIMIT 1`,
      ACTIVE,
    );
    if (expectedGroupId !== null && g?.group_id !== expectedGroupId) {
      fail(409, 'Er is intussen iets anders gewijzigd; gebruik Ongedaan maken op de nieuwste actie');
    }
    if (!g) return { groupId: null, months: [] };
    const months = applyGroup(db, g.group_id, -1);
    run(db, 'UPDATE budget_moves SET undone = ? WHERE group_id = ?', UNDONE, g.group_id);
    // Later groups were undone first (stack order), so the old start month fits the allocations that remain.
    // When the start month was changed by hand since, that choice is kept.
    const sm = groupStartMonth(db, g.group_id);
    if (sm && getSetting(db, START_MONTH_SETTING) === sm.next) setSetting(db, START_MONTH_SETTING, sm.prev);
    return { groupId: g.group_id, months };
  });
}

/** Redo the group that was undone last (only possible directly after undo). */
export function redo(db: Db): UndoResult {
  return transaction(db, () => {
    const g = get<{ group_id: string }>(
      db,
      `SELECT group_id FROM budget_moves WHERE undone = ? AND ${REAL_MOVE} GROUP BY group_id ORDER BY MIN(id) ASC LIMIT 1`,
      UNDONE,
    );
    if (!g) return { groupId: null, months: [] };
    const months = applyGroup(db, g.group_id, 1);
    run(db, 'UPDATE budget_moves SET undone = ? WHERE group_id = ?', ACTIVE, g.group_id);
    // The start month moves (back) to what the group set, unless it already lies earlier.
    const sm = groupStartMonth(db, g.group_id);
    if (sm) {
      const current = getSetting(db, START_MONTH_SETTING);
      if (current === null || !isValidMonth(current) || sm.next < current) setSetting(db, START_MONTH_SETTING, sm.next);
    }
    return { groupId: g.group_id, months };
  });
}

export function canUndo(db: Db): boolean {
  return get(db, `SELECT 1 AS x FROM budget_moves WHERE undone = ? AND ${REAL_MOVE} LIMIT 1`, ACTIVE) !== undefined;
}

export function canRedo(db: Db): boolean {
  return get(db, `SELECT 1 AS x FROM budget_moves WHERE undone = ? AND ${REAL_MOVE} LIMIT 1`, UNDONE) !== undefined;
}

/** Logged actions of the last `days` days, newest first. */
export function listMoves(db: Db, days = 34, now: Date = new Date()): BudgetMove[] {
  const since = new Date(now.getTime() - Math.max(0, days) * 86_400_000).toISOString();
  const rows = all<MoveRow & { group_id: string; kind: string; undone: number; created_at: string; from_name: string | null; to_name: string | null }>(
    db,
    `SELECT m.id, m.group_id, m.month, m.from_category_id, m.to_category_id, m.amount_cents, m.kind, m.undone, m.created_at,
            cf.name AS from_name, ct.name AS to_name
       FROM budget_moves m
       LEFT JOIN categories cf ON cf.id = m.from_category_id
       LEFT JOIN categories ct ON ct.id = m.to_category_id
      WHERE m.group_id IN (SELECT group_id FROM budget_moves GROUP BY group_id HAVING MAX(created_at) >= ?)
        AND m.from_category_id IS NOT m.to_category_id
      ORDER BY m.id`,
    since,
  );
  const groups = new Map<string, BudgetMove & { rtaNet: number; touchesRta: boolean; moved: number }>();
  for (const r of rows) {
    let g = groups.get(r.group_id);
    if (!g) {
      g = {
        groupId: r.group_id, month: r.month, kind: r.kind, createdAt: r.created_at, undone: Number(r.undone) !== ACTIVE,
        totalCents: 0, lines: [], rtaNet: 0, touchesRta: false, moved: 0,
      };
      groups.set(r.group_id, g);
    }
    const amount = Number(r.amount_cents);
    g.lines.push({
      fromCategoryId: r.from_category_id,
      fromName: r.from_category_id === null ? RTA_NAME : r.from_name ?? RTA_NAME,
      toCategoryId: r.to_category_id,
      toName: r.to_category_id === null ? RTA_NAME : r.to_name ?? RTA_NAME,
      amountCents: amount,
    });
    if (r.from_category_id === null) { g.rtaNet += amount; g.touchesRta = true; }
    if (r.to_category_id === null) { g.rtaNet -= amount; g.touchesRta = true; }
    g.moved += amount;
  }
  // totalCents: net amount taken from RTA when the action touches RTA (assign, auto-assign, import), otherwise
  // the amount moved between categories.
  return [...groups.values()].reverse().map(({ rtaNet, touchesRta, moved, ...m }) => ({ ...m, totalCents: touchesRta ? rtaNet : moved }));
}

// ---------- start month ----------

/** Earliest month with a non-zero allocation of an expense category, or null. */
export function earliestAllocationMonth(db: Db): string | null {
  const r = get<{ m: string | null }>(
    db,
    `SELECT MIN(a.month) AS m FROM budget_allocations a
       JOIN categories c ON c.id = a.category_id
       JOIN category_groups g ON g.id = c.group_id
      WHERE a.assigned_cents != 0 AND g.kind = 'expense'`,
  );
  return r?.m ?? null;
}

/** Set the first budget month. Refused when it lies after the earliest allocation or more than a month ahead. */
export function setStartMonth(db: Db, month: string, today: string): void {
  assertMonth(month, 'Startmaand');
  if (month < MIN_START_MONTH) fail(400, 'Kies een startmaand vanaf januari 2000');
  const next = addMonths(monthOf(today), 1);
  if (month > next) fail(400, `De startmaand kan niet later zijn dan ${monthLabelNl(next)}`);
  transaction(db, () => {
    const earliest = earliestAllocationMonth(db);
    if (earliest !== null && month > earliest) {
      fail(409, `Er is al geld toegewezen in ${monthLabelNl(earliest)}. Kies die maand of een eerdere maand als startmaand.`);
    }
    setSetting(db, START_MONTH_SETTING, month);
  });
}

// ---------- targets ----------

const TARGET_TYPES: readonly TargetType[] = ['need', 'balance'];
const CADENCES: readonly TargetCadence[] = ['weekly', 'monthly', 'yearly', 'custom'];
const BEHAVIORS: readonly TargetBehavior[] = ['set_aside', 'refill'];

function present(o: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined && o[key] !== null;
}

/** Validate a target body (Dutch 400s) and fill in the defaults per type and cadence. */
export function parseTargetInput(input: unknown): Required<TargetInput> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Ongeldig doel: verwacht een JSON-object');
  const o = input as Record<string, unknown>;
  const type = o.type;
  if (typeof type !== 'string' || !(TARGET_TYPES as readonly string[]).includes(type)) fail(400, 'Soort doel moet "need" of "balance" zijn');
  const amountCents = assertCents(o.amountCents, 'Bedrag van het doel', { positive: true });

  let dueDate: string | null = null;
  if (present(o, 'dueDate')) {
    if (!isValidDate(o.dueDate)) fail(400, 'Datum van het doel is ongeldig (verwacht JJJJ-MM-DD)');
    if (o.dueDate < `${MIN_START_MONTH}-01`) fail(400, 'Datum van het doel ligt te ver in het verleden');
    if (o.dueDate > '2199-12-31') fail(400, 'Datum van het doel ligt te ver in de toekomst');
    dueDate = o.dueDate;
  }
  const bool = (key: string, label: string, dflt: boolean): boolean => {
    if (!present(o, key)) return dflt;
    if (typeof o[key] !== 'boolean') fail(400, `${label} moet true of false zijn`);
    return o[key] as boolean;
  };

  if (type === 'balance') {
    return { type, cadence: null, everyN: 1, behavior: null, amountCents, day: null, dueDate, repeat: true };
  }

  const cadence = present(o, 'cadence') ? o.cadence : 'monthly';
  if (typeof cadence !== 'string' || !(CADENCES as readonly string[]).includes(cadence)) fail(400, 'Herhaling van het doel heeft een ongeldige waarde');
  const behavior = present(o, 'behavior') ? o.behavior : 'set_aside';
  if (typeof behavior !== 'string' || !(BEHAVIORS as readonly string[]).includes(behavior)) fail(400, 'Soort opzij zetten heeft een ongeldige waarde');
  const intField = (key: string, label: string, min: number, max: number): number | null => {
    if (!present(o, key)) return null;
    const v = o[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(400, `${label} moet tussen ${min} en ${max} liggen`);
    return v;
  };
  const base = { type: 'need' as const, behavior: behavior as TargetBehavior, amountCents };
  switch (cadence as TargetCadence) {
    case 'weekly': {
      const day = intField('day', 'Dag van de week (0 = zondag)', 0, 6);
      if (day === null) fail(400, 'Kies de dag van de week voor dit doel');
      return { ...base, cadence: 'weekly', everyN: 1, day, dueDate: null, repeat: true };
    }
    case 'monthly':
      return { ...base, cadence: 'monthly', everyN: 1, day: intField('day', 'Dag van de maand', 1, 31), dueDate: null, repeat: true };
    case 'yearly':
      if (dueDate === null) fail(400, 'Kies de datum waarop het geld nodig is');
      return { ...base, cadence: 'yearly', everyN: 12, day: null, dueDate, repeat: bool('repeat', 'Herhalen', true) };
    case 'custom': {
      if (dueDate === null) fail(400, 'Kies de datum waarop het geld nodig is');
      const everyN = intField('everyN', 'Aantal maanden', 1, 120) ?? 1;
      return { ...base, cadence: 'custom', everyN, day: null, dueDate, repeat: bool('repeat', 'Herhalen', true) };
    }
  }
}

export function getTarget(db: Db, categoryId: number): Target | null {
  const r = get<Record<string, unknown>>(db, 'SELECT * FROM category_targets WHERE category_id = ?', categoryId);
  return r ? rowToTarget(r) : null;
}

/** A need target with a due date (yearly / custom): the only kind whose period start uses the created month. */
function isDatedNeed(t: { type: TargetType; cadence: TargetCadence | null }): boolean {
  return t.type === 'need' && (t.cadence === 'yearly' || t.cadence === 'custom');
}

/**
 * Create or replace the target of an expense category. The created month decides where the first period of a
 * yearly / custom target starts, so money assigned before it never counts as progress. A new target starts in
 * the month of `today`. Editing a dated need target into another dated need target keeps the start of the old
 * target's current period (money assigned in that running period keeps counting); in every other case (an old
 * one-off past its due month, a monthly / weekly / balance target turned into a dated one) the edit starts
 * afresh in the month of `today`, so funding of finished periods or of another kind of goal does not leak in.
 */
export function upsertTarget(db: Db, categoryId: number, input: unknown, today: string): Target {
  const t = parseTargetInput(input);
  return transaction(db, () => {
    const cat = categoryInfo(db, categoryId);
    if (!cat) fail(404, 'Categorie niet gevonden');
    if (cat.kind !== 'expense') fail(400, 'Een doel kan alleen bij een categorie in een uitgavengroep');
    const cm = monthOf(today);
    const old = getTarget(db, categoryId);
    let createdMonth = cm;
    if (old && isDatedNeed(old) && isDatedNeed(t)) {
      const p = targetPeriod(old, cm);            // null when an old one-off target is past its due month
      if (p) createdMonth = p.start <= cm ? p.start : cm;
    }
    run(
      db,
      `INSERT INTO category_targets (category_id, type, cadence, every_n, behavior, amount_cents, day, due_date, repeat, created_month, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(category_id) DO UPDATE SET type = excluded.type, cadence = excluded.cadence, every_n = excluded.every_n,
         behavior = excluded.behavior, amount_cents = excluded.amount_cents, day = excluded.day, due_date = excluded.due_date,
         repeat = excluded.repeat, created_month = excluded.created_month, updated_at = excluded.updated_at`,
      categoryId, t.type, t.cadence, t.everyN, t.behavior, t.amountCents, t.day, t.dueDate, t.repeat ? 1 : 0, createdMonth, nowIso(),
    );
    return getTarget(db, categoryId)!;
  });
}

/** Remove the target (and its snoozes). Returns false when there was none. */
export function deleteTarget(db: Db, categoryId: number): boolean {
  return transaction(db, () => {
    run(db, 'DELETE FROM target_snoozes WHERE category_id = ?', categoryId);
    return run(db, 'DELETE FROM category_targets WHERE category_id = ?', categoryId).changes > 0;
  });
}

/** Snooze ("Deze maand overslaan") the target in the current month, or wake it up again. */
export function setSnooze(db: Db, categoryId: number, month: string, snoozed: boolean, today: string): void {
  assertMonth(month);
  transaction(db, () => {
    if (!categoryInfo(db, categoryId)) fail(404, 'Categorie niet gevonden');
    if (!snoozed) {
      run(db, 'DELETE FROM target_snoozes WHERE category_id = ? AND month = ?', categoryId, month);
      return;
    }
    if (month !== monthOf(today)) fail(400, 'Een doel overslaan kan alleen in de huidige maand');
    if (!getTarget(db, categoryId)) fail(400, 'Deze categorie heeft geen doel om over te slaan');
    run(db, 'INSERT OR IGNORE INTO target_snoozes (category_id, month) VALUES (?, ?)', categoryId, month);
  });
}

// ---------- deleting a category ----------

export interface DeleteCategoryResult {
  reassignedTo: number | null;
  transactions: number;
  allocations: number;
  rules: number;
  targetMoved: boolean;
}

/** Remove net-zero self-move lines (and the start month records of groups that are left without lines). */
function removeSelfMoves(db: Db): void {
  run(db, `DELETE FROM budget_moves WHERE NOT (${REAL_MOVE})`);
  run(
    db,
    `DELETE FROM settings WHERE substr(key, 1, ?) = ? AND substr(key, ?) NOT IN (SELECT DISTINCT group_id FROM budget_moves)`,
    GROUP_START_PREFIX.length, GROUP_START_PREFIX, GROUP_START_PREFIX.length + 1,
  );
}

/** Ids of the rules whose split template (rules.split_json, JSON without a foreign key) has a line for the category. */
export function rulesWithCategoryInTemplate(db: Db, categoryId: number): number[] {
  const out: number[] = [];
  for (const r of all<{ id: number; split_json: string }>(db, 'SELECT id, split_json FROM rules WHERE split_json IS NOT NULL')) {
    let lines: unknown;
    try { lines = JSON.parse(r.split_json); } catch { continue; }
    if (Array.isArray(lines) && lines.some((l) => l && typeof l === 'object' && (l as { categoryId?: unknown }).categoryId === categoryId)) out.push(r.id);
  }
  return out;
}

/**
 * True when the category has transactions (or split lines), non-zero allocations, or is used in a rule's split
 * template. Templates count because they have no foreign key: deleting the category without moving the template
 * line would leave a dangling id in it (docs/SPLITS.md).
 */
export function categoryHasHistory(db: Db, categoryId: number): boolean {
  return get(db, 'SELECT 1 AS x FROM transactions WHERE category_id = ? LIMIT 1', categoryId) !== undefined
    || get(db, 'SELECT 1 AS x FROM transaction_splits WHERE category_id = ? LIMIT 1', categoryId) !== undefined
    || get(db, 'SELECT 1 AS x FROM budget_allocations WHERE category_id = ? AND assigned_cents != 0 LIMIT 1', categoryId) !== undefined
    || rulesWithCategoryInTemplate(db, categoryId).length > 0;
}

/**
 * Delete a category (§8). With history (transactions, allocations, a line in a rule's split template) a
 * `reassignTo` category of the same kind is required: transactions, allocations (added up per month), rules and
 * their split templates, the target (when the other category has none) and the move log move there first.
 * Without history the category is simply deleted (its rules go with it) and any money it had is back in Klaar
 * om toe te wijzen. Category ids are never reused (AUTOINCREMENT, migration 004).
 */
export function deleteCategoryWithReassign(db: Db, categoryId: number, reassignTo: number | null): DeleteCategoryResult {
  return transaction(db, () => {
    const cat = categoryInfo(db, categoryId);
    if (!cat) fail(404, 'Categorie niet gevonden');

    if (reassignTo === null) {
      if (categoryHasHistory(db, categoryId)) {
        const templates = rulesWithCategoryInTemplate(db, categoryId).length;
        const what = templates > 0
          ? `heeft transacties of toegewezen bedragen, of wordt gebruikt in de verdeling van ${templates === 1 ? 'een regel' : `${templates} regels`}`
          : 'heeft transacties of toegewezen bedragen';
        fail(409, `${cat.name} ${what}. Kies een categorie om ze naar te verplaatsen, of verberg de categorie.`);
      }
      // Transactions lose the category (FK sets NULL) and rules for it are deleted (FK cascade); reset their source
      // so the remaining rules may categorise them again. (Without history there are none, but stay safe.)
      const affected = all<{ id: number }>(db, 'SELECT id FROM transactions WHERE category_id = ?', categoryId).map((t) => t.id);
      run(db, "UPDATE transactions SET category_source = 'none', rule_id = NULL WHERE category_id = ?", categoryId);
      run(db, 'DELETE FROM categories WHERE id = ?', categoryId);
      // The FK turned its move log lines into RTA lines (its money is back in RTA, which keeps the log consistent
      // with the allocations). Lines between RTA and this category are now RTA -> RTA: net zero, so remove them,
      // otherwise undo would spend presses on actions that no longer change anything.
      removeSelfMoves(db);
      if (affected.length > 0) categorizeTransactions(db, affected);
      return { reassignedTo: null, transactions: 0, allocations: 0, rules: 0, targetMoved: false };
    }

    if (reassignTo === categoryId) fail(400, 'Kies een andere categorie om naar te verplaatsen');
    const dest = categoryInfo(db, reassignTo);
    if (!dest) fail(400, 'De categorie om naar te verplaatsen bestaat niet');
    if (dest.kind !== cat.kind) fail(400, `${dest.name} is een ander soort categorie. Kies een categorie uit een groep van hetzelfde soort.`);

    const transactions = run(db, 'UPDATE transactions SET category_id = ? WHERE category_id = ?', reassignTo, categoryId).changes
      + run(db, 'UPDATE transaction_splits SET category_id = ? WHERE category_id = ?', reassignTo, categoryId).changes;
    // Rule split templates that use this category point to the target instead (shares of duplicates are merged).
    for (const r of all<{ id: number; split_json: string }>(db, "SELECT id, split_json FROM rules WHERE split_json IS NOT NULL")) {
      let lines: Array<{ categoryId: number; share: number }>;
      try { lines = JSON.parse(r.split_json); } catch { continue; }
      if (!Array.isArray(lines) || !lines.some((l) => l.categoryId === categoryId)) continue;
      const merged = new Map<number, number>();
      for (const l of lines) {
        const id = l.categoryId === categoryId ? reassignTo : l.categoryId;
        merged.set(id, (merged.get(id) ?? 0) + l.share);
      }
      const next = [...merged].map(([cid, share]) => ({ categoryId: cid, share }));
      if (next.length >= 2) run(db, 'UPDATE rules SET split_json = ? WHERE id = ?', JSON.stringify(next), r.id);
      else run(db, 'UPDATE rules SET split_json = NULL, category_id = ? WHERE id = ?', next[0]?.categoryId ?? reassignTo, r.id);
    }

    const allocs = all<{ month: string; assigned_cents: number }>(
      db, 'SELECT month, assigned_cents FROM budget_allocations WHERE category_id = ? ORDER BY month', categoryId,
    );
    let allocations = 0;
    for (const a of allocs) {
      const v = Number(a.assigned_cents);
      if (v !== 0) {
        addToAssigned(db, a.month, reassignTo, v);
        allocations++;
      }
    }
    run(db, 'DELETE FROM budget_allocations WHERE category_id = ?', categoryId);

    const rules = run(db, 'UPDATE rules SET category_id = ? WHERE category_id = ?', reassignTo, categoryId).changes;

    let targetMoved = false;
    if (getTarget(db, categoryId) && !getTarget(db, reassignTo)) {
      run(db, 'UPDATE category_targets SET category_id = ? WHERE category_id = ?', reassignTo, categoryId);
      run(db, 'INSERT OR IGNORE INTO target_snoozes (category_id, month) SELECT ?, month FROM target_snoozes WHERE category_id = ?', reassignTo, categoryId);
      targetMoved = true;
    }

    // Keep the move log consistent with the allocations, so undo and redo of older actions still add up.
    run(db, 'UPDATE budget_moves SET from_category_id = ? WHERE from_category_id = ?', reassignTo, categoryId);
    run(db, 'UPDATE budget_moves SET to_category_id = ? WHERE to_category_id = ?', reassignTo, categoryId);
    // An old move between the two categories is now a move from the target to itself: net zero, so remove it
    // (undo would otherwise spend a press on it and the history would show "B -> B").
    removeSelfMoves(db);

    run(db, 'DELETE FROM categories WHERE id = ?', categoryId);
    return { reassignedTo: reassignTo, transactions, allocations, rules, targetMoved };
  });
}
