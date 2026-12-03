// Envelope budget routes (docs/BUDGET.md, contract in the budget section of shared/types.ts). Reads go through
// the engine; every write goes through server/budget/store.ts (one DB transaction, logged in budget_moves).
import type { AppContext } from '../app.ts';
import type { Db } from '../db/db.ts';
import { readBody, type Handler } from '../http/router.ts';
import { AUTO_ASSIGN_STRATEGIES, planAutoAssign } from '../budget/autoassign.ts';
import { budgetMonth, budgetSummary, computeBudget, getStartMonth, loadBudgetData } from '../budget/engine.ts';
import { importBudgetCsv } from '../budget/import.ts';
import {
  BUDGET_MAX_CENTS, applyAllocationChanges, canRedo, canUndo, listMoves, monthLabelNl, moveMoney, redo,
  requireExpenseCategory, setAssigned, setStartMonth, undo, type UndoResult,
} from '../budget/store.ts';
import { suggestTargets } from '../budget/suggest.ts';
import { monthsBetween } from '../budget/targets.ts';
import { isValidMonth, monthOf, todayLocal } from '../../shared/dates.ts';
import type { AutoAssignResponse, AutoAssignStrategy, BudgetMutationResponse } from '../../shared/types.ts';
import { registerCategoryBudgetRoutes } from './categories.ts';
import {
  bad, conflict, has, idParam, optBool, optNullId, qInt, readObject, reqEnum, reqInt, reqStr, requireRow, uploadFilename, type Obj, type Routes,
} from './util.ts';

/** Routes plus PUT (the budget contract uses PUT for setting Assigned and targets). */
export interface BudgetRoutes extends Routes {
  put(pattern: string, handler: Handler): void;
}

/** Months after the current month that can be planned. */
const MAX_FUTURE_MONTHS = 120;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function monthParam(params: Record<string, string>): string {
  const m = params.month ?? '';
  if (!isValidMonth(m)) bad('Ongeldige maand (verwacht JJJJ-MM)');
  return m;
}

function reqMonth(o: Obj, key: string, label: string): string {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (!isValidMonth(v)) bad(`${label} is ongeldig (verwacht JJJJ-MM)`);
  return v;
}

/**
 * Checks before changing a month: the budget has started, the month is not before the start, not too far ahead,
 * and not in the past unless `force` (earlier months are read-only in the UI).
 */
function assertWritableMonth(db: Db, month: string, today: string, force: boolean): void {
  const start = getStartMonth(db);
  if (start === null) conflict('Start eerst je budget: kies een startmaand of importeer een eerder budget.');
  if (month < start) bad(`Deze maand ligt voor de startmaand van je budget (${monthLabelNl(start)})`);
  const current = monthOf(today);
  if (monthsBetween(current, month) > MAX_FUTURE_MONTHS) bad('Deze maand ligt te ver in de toekomst');
  if (month < current && !force) conflict('Eerdere maanden zijn alleen-lezen. Verander het budget in de huidige maand.');
}

function categoryIdsParam(o: Obj): number[] | undefined {
  if (!has(o, 'categoryIds') || o.categoryIds === null) return undefined;
  const v = o.categoryIds;
  if (!Array.isArray(v)) bad('categoryIds moet een lijst met categorie-id’s zijn');
  if (v.length > 2000) bad('Te veel categorieën gekozen');
  const out: number[] = [];
  for (const id of v) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) bad('categoryIds bevat een ongeldig id');
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export function registerBudgetRoutes(r: BudgetRoutes, ctx: AppContext): void {
  const { db, config } = ctx;
  const today = () => todayLocal(config.timeZone);

  const mutation = (groupId: string | null, month: string, t: string): BudgetMutationResponse => ({
    groupId,
    month: budgetMonth(db, month, t),
    canUndo: canUndo(db),
    canRedo: canRedo(db),
  });

  // Undo / redo take an optional { month } (the month on screen); otherwise the first month the action touched.
  // Undo also takes an optional { groupId }: the group a toast names (409 when it is no longer the newest).
  const undoRedo = async (req: Parameters<Handler>[0]['req'], fn: (db: Db, expectedGroupId: string | null) => UndoResult): Promise<BudgetMutationResponse> => {
    const o = await readObject(req);
    const shown = has(o, 'month') && o.month !== null ? reqMonth(o, 'month', 'Maand') : null;
    const expected = has(o, 'groupId') && o.groupId !== null ? reqStr(o, 'groupId', 'Actie', 100) : null;
    const t = today();
    const res = fn(db, expected);
    const first = res.months[0] ?? monthOf(t);
    return mutation(res.groupId, shown ?? first, t);
  };

  // ---------- fixed paths first (they share their shape with /api/budget/:month) ----------

  r.get('/api/budget/summary', () => budgetSummary(db, today()));

  r.get('/api/budget/moves', ({ query }) => listMoves(db, qInt(query, 'days', 'Aantal dagen', 1, 3660) ?? 34));

  r.get('/api/budget/target-suggestions', () => suggestTargets(db, today()));

  r.post('/api/budget/start', async ({ req }) => {
    const o = await readObject(req);
    setStartMonth(db, reqMonth(o, 'month', 'Startmaand'), today());
    return { ok: true };
  });

  r.post('/api/budget/import', async ({ req }) => {
    const bytes = await readBody(req, MAX_UPLOAD_BYTES);
    const filename = uploadFilename(req.headers['x-filename']);
    return importBudgetCsv(db, bytes, filename, { today: today() });
  });

  r.post('/api/budget/undo', ({ req }) => undoRedo(req, undo));
  r.post('/api/budget/redo', ({ req }) => undoRedo(req, (d) => redo(d)));

  // ---------- per month ----------

  r.get('/api/budget/:month', ({ params }) => {
    const month = monthParam(params);
    const t = today();
    if (monthsBetween(monthOf(t), month) > MAX_FUTURE_MONTHS) bad('Deze maand ligt te ver in de toekomst');
    return budgetMonth(db, month, t);
  });

  r.put('/api/budget/:month/categories/:id', async ({ req, params }) => {
    const month = monthParam(params);
    const id = idParam(params);
    requireRow(db, 'categories', id);
    const o = await readObject(req);
    const assignedCents = reqInt(o, 'assignedCents', 'Toegewezen', -BUDGET_MAX_CENTS, BUDGET_MAX_CENTS);
    const t = today();
    assertWritableMonth(db, month, t, optBool(o, 'force', 'force') ?? false);
    requireExpenseCategory(db, id);
    return mutation(setAssigned(db, month, id, assignedCents), month, t);
  });

  r.post('/api/budget/:month/move', async ({ req, params }) => {
    const month = monthParam(params);
    const o = await readObject(req);
    const from = optNullId(o, 'fromCategoryId', 'Van categorie') ?? null;
    const to = optNullId(o, 'toCategoryId', 'Naar categorie') ?? null;
    const amountCents = reqInt(o, 'amountCents', 'Bedrag', 1, BUDGET_MAX_CENTS);
    const t = today();
    assertWritableMonth(db, month, t, optBool(o, 'force', 'force') ?? false);
    return mutation(moveMoney(db, month, from, to, amountCents), month, t);
  });

  r.post('/api/budget/:month/auto', async ({ req, params }): Promise<AutoAssignResponse> => {
    const month = monthParam(params);
    const o = await readObject(req);
    const strategy = reqEnum<AutoAssignStrategy>(o, 'strategy', 'Manier van toewijzen', AUTO_ASSIGN_STRATEGIES);
    const categoryIds = categoryIdsParam(o);
    const dryRun = optBool(o, 'dryRun', 'dryRun') ?? false;
    const force = optBool(o, 'force', 'force') ?? false;
    const t = today();
    if (monthsBetween(monthOf(t), month) > MAX_FUTURE_MONTHS) bad('Deze maand ligt te ver in de toekomst');
    if (!dryRun) assertWritableMonth(db, month, t, force);
    for (const id of categoryIds ?? []) requireExpenseCategory(db, id);

    const data = loadBudgetData(db, t);
    const comp = computeBudget(data, month > data.currentMonth ? month : data.currentMonth);
    const plan = planAutoAssign(comp, month, strategy, { categoryIds });
    const names = new Map(data.categories.map((c) => [c.id, c.name]));
    const changes = plan.map((c) => ({ categoryId: c.categoryId, name: names.get(c.categoryId) ?? '', fromCents: c.fromCents, toCents: c.toCents }));
    const totalCents = plan.reduce((s, c) => s + (c.toCents - c.fromCents), 0);
    if (dryRun) return { strategy, totalCents, changes, applied: false, groupId: null, month: null };

    const groupId = applyAllocationChanges(
      db,
      plan.map((c) => ({ month, categoryId: c.categoryId, toCents: c.toCents })),
      `auto:${strategy}`,
    );
    return { strategy, totalCents, changes, applied: true, groupId, month: budgetMonth(db, month, t) };
  });

  // Targets, snooze (live in the categories module).
  registerCategoryBudgetRoutes(r, ctx);
}
