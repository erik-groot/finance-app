// Categories and category groups. No ledger module owns these CRUD operations, so they live here.
// Budget extras: the note field, targets and snoozes (registered from api/budget.ts, which has PUT), and
// DELETE with ?reassignTo (docs/BUDGET.md §8).
import type { AppContext } from '../app.ts';
import { all, get, run, type Db } from '../db/db.ts';
import { CATEGORY_SELECT, rowToCategory, rowToCategoryGroup } from '../db/mappers.ts';
import { deleteCategoryWithReassign, deleteTarget, setSnooze, upsertTarget } from '../budget/store.ts';
import { isValidMonth, todayLocal } from '../../shared/dates.ts';
import type { Category, CategoriesResponse, CategoryGroup, CategoryKind } from '../../shared/types.ts';
import type { BudgetRoutes } from './budget.ts';
import {
  bad, conflict, has, idParam, isHexColor, optBool, optInt, optNullStr, qId, readObject, reqBool, reqEnum, reqInt, reqStr,
  requireRef, requireRow, type Obj, type Routes,
} from './util.ts';

const KINDS: readonly CategoryKind[] = ['expense', 'income', 'transfer'];
const DEFAULT_COLOR = '#8a8f98';

const NOTE_MAX = 2000;

function targetIds(db: Db): Set<number> {
  return new Set(all<{ id: number }>(db, 'SELECT category_id AS id FROM category_targets').map((r) => r.id));
}

function loadCategory(db: Db, id: number): Category {
  const c = rowToCategory(get(db, `${CATEGORY_SELECT} WHERE c.id = ?`, id)!);
  c.hasTarget = get(db, 'SELECT 1 AS x FROM category_targets WHERE category_id = ?', id) !== undefined;
  return c;
}

function loadGroup(db: Db, id: number): CategoryGroup {
  return rowToCategoryGroup(get(db, 'SELECT * FROM category_groups WHERE id = ?', id)!);
}

export function listCategories(db: Db): CategoriesResponse {
  const groups = all(db, 'SELECT * FROM category_groups ORDER BY sort_order, name').map(rowToCategoryGroup);
  const withTarget = targetIds(db);
  const categories = all(db, `${CATEGORY_SELECT} ORDER BY g.sort_order, g.name, c.sort_order, c.name`).map((r) => {
    const c = rowToCategory(r);
    c.hasTarget = withTarget.has(c.id);
    return c;
  });
  return { groups, categories };
}

interface CategoryFields {
  groupId?: number; name?: string; color?: string; icon?: string | null; isHidden?: boolean; sortOrder?: number; note?: string | null;
}

function parseCategory(o: Obj, partial: boolean): CategoryFields {
  const out: CategoryFields = {};
  if (!partial || has(o, 'groupId')) out.groupId = reqInt(o, 'groupId', 'Groep', 1, Number.MAX_SAFE_INTEGER);
  if (!partial || has(o, 'name')) out.name = reqStr(o, 'name', 'Naam', 60);
  if (has(o, 'color')) {
    const c = reqStr(o, 'color', 'Kleur', 7);
    if (!isHexColor(c)) bad('Kleur moet een hexcode zijn, bijvoorbeeld #3b82f6');
    out.color = c.toLowerCase();
  }
  const icon = optNullStr(o, 'icon', 'Icoon', 32);
  if (icon !== undefined) out.icon = icon;
  const hidden = optBool(o, 'isHidden', 'Verborgen');
  if (hidden !== undefined) out.isHidden = hidden;
  const sort = optInt(o, 'sortOrder', 'Volgorde', -1_000_000, 1_000_000);
  if (sort !== undefined) out.sortOrder = sort;
  const note = optNullStr(o, 'note', 'Notitie', NOTE_MAX);
  if (note !== undefined) out.note = note;
  return out;
}

function assertCategoryNameFree(db: Db, groupId: number, name: string, selfId: number | null): void {
  const clash = get(db, 'SELECT id FROM categories WHERE group_id = ? AND name = ? COLLATE NOCASE AND id IS NOT ?', groupId, name, selfId);
  if (clash) conflict('Er bestaat al een categorie met deze naam in deze groep');
}

function assertGroupNameFree(db: Db, name: string, selfId: number | null): void {
  const clash = get(db, 'SELECT id FROM category_groups WHERE name = ? COLLATE NOCASE AND id IS NOT ?', name, selfId);
  if (clash) conflict('Er bestaat al een groep met deze naam');
}

export function registerCategoryRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.get('/api/categories', () => listCategories(db));

  r.post('/api/categories', async ({ req }) => {
    const f = parseCategory(await readObject(req), false);
    requireRef(db, 'category_groups', f.groupId!, 'Groep');
    assertCategoryNameFree(db, f.groupId!, f.name!, null);
    const sortOrder = f.sortOrder ?? (get<{ n: number }>(db, 'SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories WHERE group_id = ?', f.groupId!)!.n);
    const id = run(
      db,
      'INSERT INTO categories (group_id, name, color, icon, is_hidden, sort_order, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
      f.groupId!, f.name!, f.color ?? DEFAULT_COLOR, f.icon ?? null, f.isHidden ? 1 : 0, sortOrder, f.note ?? null,
    ).lastInsertRowid;
    return loadCategory(db, id);
  });

  r.patch('/api/categories/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'categories', id);
    const f = parseCategory(await readObject(req), true);
    const current = get<{ group_id: number; name: string }>(db, 'SELECT group_id, name FROM categories WHERE id = ?', id)!;
    if (f.groupId !== undefined) requireRef(db, 'category_groups', f.groupId, 'Groep');
    if (f.groupId !== undefined || f.name !== undefined) {
      assertCategoryNameFree(db, f.groupId ?? current.group_id, f.name ?? current.name, id);
    }
    const sets: string[] = [];
    const vals: Array<string | number | null> = [];
    const set = (col: string, v: string | number | null) => { sets.push(`${col} = ?`); vals.push(v); };
    if (f.groupId !== undefined) set('group_id', f.groupId);
    if (f.name !== undefined) set('name', f.name);
    if (f.color !== undefined) set('color', f.color);
    if (f.icon !== undefined) set('icon', f.icon);
    if (f.isHidden !== undefined) set('is_hidden', f.isHidden ? 1 : 0);
    if (f.sortOrder !== undefined) set('sort_order', f.sortOrder);
    if (f.note !== undefined) set('note', f.note);
    if (sets.length > 0) run(db, `UPDATE categories SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
    return loadCategory(db, id);
  });

  // Without ?reassignTo a category with history (transactions, allocations) is refused with 409; with it,
  // transactions, allocations (added up per month), rules and the target move first.
  r.delete('/api/categories/:id', ({ params, query }) => {
    const id = idParam(params);
    requireRow(db, 'categories', id);
    const reassignTo = qId(query, 'reassignTo', 'Verplaats naar') ?? null;
    deleteCategoryWithReassign(db, id, reassignTo);
    return { ok: true };
  });

  // ---------- groups ----------

  r.post('/api/category-groups', async ({ req }) => {
    const o = await readObject(req);
    const name = reqStr(o, 'name', 'Naam', 60);
    const kind = reqEnum(o, 'kind', 'Soort', KINDS);
    const sortOrder = optInt(o, 'sortOrder', 'Volgorde', -1_000_000, 1_000_000)
      ?? get<{ n: number }>(db, 'SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM category_groups')!.n;
    assertGroupNameFree(db, name, null);
    const id = run(db, 'INSERT INTO category_groups (name, kind, sort_order) VALUES (?, ?, ?)', name, kind, sortOrder).lastInsertRowid;
    return loadGroup(db, id);
  });

  r.patch('/api/category-groups/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'category_groups', id);
    const o = await readObject(req);
    const name = has(o, 'name') ? reqStr(o, 'name', 'Naam', 60) : undefined;
    const kind = has(o, 'kind') ? reqEnum(o, 'kind', 'Soort', KINDS) : undefined;
    const sortOrder = optInt(o, 'sortOrder', 'Volgorde', -1_000_000, 1_000_000);
    if (name !== undefined) assertGroupNameFree(db, name, id);
    if (name !== undefined) run(db, 'UPDATE category_groups SET name = ? WHERE id = ?', name, id);
    if (kind !== undefined) run(db, 'UPDATE category_groups SET kind = ? WHERE id = ?', kind, id);
    if (sortOrder !== undefined) run(db, 'UPDATE category_groups SET sort_order = ? WHERE id = ?', sortOrder, id);
    return loadGroup(db, id);
  });

  r.delete('/api/category-groups/:id', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'category_groups', id);
    const n = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM categories WHERE group_id = ?', id)!.n;
    if (n > 0) conflict('Deze groep bevat nog categorieën. Verplaats of verwijder die eerst.');
    run(db, 'DELETE FROM category_groups WHERE id = ?', id);
    return { ok: true };
  });
}

/** Targets and snooze (docs/BUDGET.md §6). Registered by api/budget.ts, because the contract uses PUT. */
export function registerCategoryBudgetRoutes(r: BudgetRoutes, ctx: AppContext): void {
  const { db, config } = ctx;
  const today = () => todayLocal(config.timeZone);

  r.put('/api/categories/:id/target', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'categories', id);
    return upsertTarget(db, id, await readObject(req), today());
  });

  r.delete('/api/categories/:id/target', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'categories', id);
    deleteTarget(db, id);
    return { ok: true };
  });

  r.post('/api/categories/:id/snooze', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'categories', id);
    const o = await readObject(req);
    const month = o.month;
    if (month === undefined || month === null) bad('Maand is verplicht');
    if (!isValidMonth(month)) bad('Maand is ongeldig (verwacht JJJJ-MM)');
    setSnooze(db, id, month, reqBool(o, 'snoozed', 'Overslaan'), today());
    return { ok: true };
  });
}
