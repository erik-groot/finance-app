// Budget store: allocations, the move log, undo/redo, start month, targets, snoozes and deleting a category
// with reassignment. Synthetic in-memory data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run, type Db } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import { computeBudget, getStartMonth, loadBudgetData } from '../../server/budget/engine.ts';
import {
  BUDGET_MAX_CENTS, applyAllocationChanges, canRedo, canUndo, categoryHasHistory, deleteCategoryWithReassign, deleteTarget,
  getAssigned, getTarget, listMoves, moveMoney, parseTargetInput, redo, setAssigned, setSnooze, setStartMonth, undo, upsertTarget,
} from '../../server/budget/store.ts';
import { TODAY, account, budgetDb, category, group, prng, randInt, setStart, tx } from './helpers.ts';

function throwsStatus(fn: () => unknown, status: number, re?: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof HttpError, `expected HttpError, got ${String(e)}`);
    assert.equal(e.status, status, e.message);
    if (re) assert.match(e.message, re);
    return true;
  });
}

function setup() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const inc = group(db, 'Inkomsten', 'income', 0);
  const fixed = group(db, 'Vaste lasten', 'expense', 1);
  const daily = group(db, 'Dagelijks', 'expense', 2);
  const salaris = category(db, inc, 'Salaris');
  const huur = category(db, fixed, 'Huur');
  const netflix = category(db, fixed, '📺Netflix (27e)', { sortOrder: 1 });
  const boodschappen = category(db, daily, '🛒Boodschappen');
  const uitEten = category(db, daily, 'Uit eten', { sortOrder: 1 });
  setStart(db, '2026-11');
  return { db, checking, salaris, huur, netflix, boodschappen, uitEten, fixed, daily, inc };
}

function allocations(db: Db): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of all<{ month: string; category_id: number; assigned_cents: number }>(
    db, 'SELECT month, category_id, assigned_cents FROM budget_allocations ORDER BY month, category_id',
  )) out[`${r.month}:${r.category_id}`] = Number(r.assigned_cents);
  return out;
}

/** Allocations rebuilt from the move log: Σ moves in − moves out over the groups that are not undone. */
function allocationsFromLog(db: Db): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, v: number) => {
    out[k] = (out[k] ?? 0) + v;
    if (out[k] === 0) delete out[k];
  };
  for (const r of all<{ month: string; from_category_id: number | null; to_category_id: number | null; amount_cents: number }>(
    db, 'SELECT month, from_category_id, to_category_id, amount_cents FROM budget_moves WHERE undone = 0 ORDER BY id',
  )) {
    if (r.from_category_id !== null) add(`${r.month}:${r.from_category_id}`, -Number(r.amount_cents));
    if (r.to_category_id !== null) add(`${r.month}:${r.to_category_id}`, Number(r.amount_cents));
  }
  return out;
}

function moveRows(db: Db) {
  return all<{ group_id: string; month: string; from_category_id: number | null; to_category_id: number | null; amount_cents: number; kind: string; undone: number }>(
    db, 'SELECT group_id, month, from_category_id, to_category_id, amount_cents, kind, undone FROM budget_moves ORDER BY id',
  );
}

// ---------- assigning and moving ----------

test('setAssigned writes the value, logs the difference from or to RTA and deletes the row at 0', () => {
  const { db, huur } = setup();
  const g1 = setAssigned(db, '2026-12', huur, 120_000);
  assert.ok(g1);
  assert.equal(getAssigned(db, '2026-12', huur), 120_000);
  assert.deepEqual(moveRows(db).map((r) => [r.from_category_id, r.to_category_id, r.amount_cents, r.kind]), [[null, huur, 120_000, 'assign']]);

  assert.equal(setAssigned(db, '2026-12', huur, 120_000), null, 'unchanged value: nothing logged');
  assert.equal(moveRows(db).length, 1);

  const g2 = setAssigned(db, '2026-12', huur, 100_000);
  assert.ok(g2 && g2 !== g1);
  assert.deepEqual(moveRows(db).slice(-1).map((r) => [r.from_category_id, r.to_category_id, r.amount_cents]), [[huur, null, 20_000]]);

  setAssigned(db, '2026-12', huur, 0);
  assert.equal(get(db, 'SELECT 1 AS x FROM budget_allocations WHERE category_id = ?', huur), undefined, 'row deleted at 0');
  assert.equal(new Set(moveRows(db).map((r) => r.group_id)).size, 3, 'one group per action');

  setAssigned(db, '2026-12', huur, -5_000);
  assert.equal(getAssigned(db, '2026-12', huur), -5_000, 'negative Assigned is allowed');
});

test('setAssigned and moveMoney validate months, amounts and categories', () => {
  const { db, huur, salaris, boodschappen } = setup();
  throwsStatus(() => setAssigned(db, '2026-13', huur, 1), 400, /Maand/);
  throwsStatus(() => setAssigned(db, '2026-12', huur, 1.5), 400, /centen/);
  throwsStatus(() => setAssigned(db, '2026-12', huur, BUDGET_MAX_CENTS + 1), 400, /te groot/);
  throwsStatus(() => setAssigned(db, '2026-12', 9999, 100), 400, /bestaat niet/);
  throwsStatus(() => setAssigned(db, '2026-12', salaris, 100), 400, /uitgavencategorie/);
  throwsStatus(() => moveMoney(db, '2026-12', huur, huur, 100), 400, /verschillende/);
  throwsStatus(() => moveMoney(db, '2026-12', null, null, 100), 400);
  throwsStatus(() => moveMoney(db, '2026-12', huur, boodschappen, 0), 400, /groter dan 0/);
  throwsStatus(() => moveMoney(db, '2026-12', huur, boodschappen, -10), 400);
  throwsStatus(() => moveMoney(db, '2026-12', salaris, boodschappen, 10), 400, /uitgavencategorie/);
  setAssigned(db, '2026-12', huur, BUDGET_MAX_CENTS);
  throwsStatus(() => moveMoney(db, '2026-12', null, huur, 1), 400, /te groot/);
  assert.equal(getAssigned(db, '2026-12', huur), BUDGET_MAX_CENTS, 'refused move left nothing behind');
  assert.equal(moveRows(db).length, 1);
});

test('moveMoney between categories leaves X unchanged; moves from or to RTA shift X by the amount', () => {
  const { db, checking, salaris, huur, boodschappen } = setup();
  tx(db, checking, '2026-10-31', 50_000);
  tx(db, checking, '2026-11-25', 300_000, { categoryId: salaris });
  setAssigned(db, '2026-12', huur, 120_000);
  setAssigned(db, '2026-12', boodschappen, 40_000);
  const x = () => computeBudget(loadBudgetData(db, TODAY), '2026-12').months.get('2026-12')!;
  const before = x();

  moveMoney(db, '2026-12', huur, boodschappen, 10_000);
  assert.equal(getAssigned(db, '2026-12', huur), 110_000);
  assert.equal(getAssigned(db, '2026-12', boodschappen), 50_000);
  assert.equal(x().x, before.x);
  assert.equal(x().rta, before.rta);

  moveMoney(db, '2026-12', null, boodschappen, 5_000);
  assert.equal(x().x, before.x - 5_000);
  moveMoney(db, '2026-12', huur, null, 7_000);
  assert.equal(x().x, before.x + 2_000);
  const last = moveRows(db).slice(-3);
  assert.deepEqual(last.map((r) => [r.from_category_id, r.to_category_id, r.amount_cents, r.kind]), [
    [huur, boodschappen, 10_000, 'move'], [null, boodschappen, 5_000, 'assign'], [huur, null, 7_000, 'assign'],
  ]);
});

test('covering overspending is a move into the overspent category', () => {
  const { db, checking, huur, boodschappen } = setup();
  tx(db, checking, '2026-10-31', 100_000);
  setAssigned(db, '2026-12', boodschappen, 10_000);
  setAssigned(db, '2026-12', huur, 50_000);
  tx(db, checking, '2026-12-01', -14_000, { categoryId: boodschappen });
  const cell = () => computeBudget(loadBudgetData(db, TODAY), '2026-12').months.get('2026-12')!.categories.get(boodschappen)!;
  assert.equal(cell().available, -4_000);
  moveMoney(db, '2026-12', huur, boodschappen, 4_000);
  assert.equal(cell().available, 0);
  assert.equal(cell().cashOverspent, 0);
});

// ---------- applyAllocationChanges, undo and redo ----------

test('applyAllocationChanges logs one group across months; undo restores every month, redo re-applies', () => {
  const { db, huur, boodschappen, netflix } = setup();
  setAssigned(db, '2026-11', huur, 100_000);
  setAssigned(db, '2026-12', boodschappen, 30_000);
  const before = allocations(db);

  const g = applyAllocationChanges(db, [
    { month: '2026-11', categoryId: huur, toCents: 120_000 },
    { month: '2026-11', categoryId: netflix, toCents: 1_299 },
    { month: '2026-12', categoryId: boodschappen, toCents: 0 },
    { month: '2027-01', categoryId: huur, toCents: 120_000 },
    { month: '2026-12', categoryId: huur, toCents: 0 },                // unchanged: no line
  ], 'import');
  assert.ok(g);
  const rows = moveRows(db).filter((r) => r.group_id === g);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.kind === 'import'));
  const after = allocations(db);
  assert.equal(after[`2026-11:${huur}`], 120_000);
  assert.equal(after[`2026-12:${boodschappen}`], undefined);
  assert.equal(after[`2027-01:${huur}`], 120_000);

  const u = undo(db);
  assert.equal(u.groupId, g);
  assert.deepEqual(u.months, ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(allocations(db), before);
  assert.equal(canRedo(db), true);

  const r = redo(db);
  assert.equal(r.groupId, g);
  assert.deepEqual(allocations(db), after);
  assert.equal(canRedo(db), false);
  assert.deepEqual(allocationsFromLog(db), allocations(db));
});

test('undo/redo stack: redo only directly after undo; a new action discards the redo stack', () => {
  const { db, huur } = setup();
  const v = () => getAssigned(db, '2026-12', huur);
  assert.equal(canUndo(db), false);
  assert.deepEqual(undo(db), { groupId: null, months: [] });
  assert.deepEqual(redo(db), { groupId: null, months: [] });

  const a = setAssigned(db, '2026-12', huur, 100)!;
  const b = setAssigned(db, '2026-12', huur, 200)!;
  const c = setAssigned(db, '2026-12', huur, 300)!;
  assert.equal(undo(db).groupId, c);
  assert.equal(undo(db).groupId, b);
  assert.equal(v(), 100);
  assert.equal(canRedo(db), true);

  const d = setAssigned(db, '2026-12', huur, 150)!;          // new action: b and c can no longer be redone
  assert.equal(canRedo(db), false);
  assert.equal(redo(db).groupId, null);
  assert.equal(undo(db).groupId, d);
  assert.equal(undo(db).groupId, a, 'b and c are skipped: they are undone');
  assert.equal(v(), 0);
  assert.equal(canUndo(db), false);

  assert.equal(redo(db).groupId, a, 'redo order: the last undone first');
  assert.equal(v(), 100);
  assert.equal(redo(db).groupId, d, 'then d, never the discarded b or c');
  assert.equal(v(), 150);
  assert.equal(canRedo(db), false);

  const flags = Object.fromEntries(moveRows(db).map((r) => [r.group_id, r.undone]));
  assert.deepEqual([flags[a], flags[b], flags[c], flags[d]], [0, 2, 2, 0]);
  const listed = listMoves(db, 34);
  assert.deepEqual(listed.map((m) => [m.groupId, m.undone]), [[d, false], [c, true], [b, true], [a, false]]);
});

test('a no-op action keeps the redo stack', () => {
  const { db, huur } = setup();
  setAssigned(db, '2026-12', huur, 100);
  undo(db);
  assert.equal(setAssigned(db, '2026-12', huur, 0), null);
  assert.equal(canRedo(db), true);
});

test('random sequences of actions, undo and redo match a model stack, and allocations always equal the log', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const rnd = prng(seed);
    const { db, huur, boodschappen, netflix, uitEten } = setup();
    const cats = [huur, boodschappen, netflix, uitEten];
    const months = ['2026-11', '2026-12', '2027-01'];
    let state: Record<string, number> = {};
    const undoStack: Array<{ before: Record<string, number>; after: Record<string, number> }> = [];
    let redoStack: typeof undoStack = [];
    for (let step = 0; step < 60; step++) {
      const op = randInt(rnd, 0, 9);
      const before = allocations(db);
      let changed: string | null = null;
      if (op <= 2) {
        changed = setAssigned(db, months[randInt(rnd, 0, 2)], cats[randInt(rnd, 0, 3)], randInt(rnd, -3, 10) * 1_000);
      } else if (op <= 4) {
        const from = randInt(rnd, 0, 4);
        let to = randInt(rnd, 0, 4);
        if (to === from) to = (to + 1) % 5;
        changed = moveMoney(db, months[randInt(rnd, 0, 2)], from === 4 ? null : cats[from], to === 4 ? null : cats[to], randInt(rnd, 1, 5) * 500);
      } else if (op === 5) {
        const changes = Array.from({ length: randInt(rnd, 1, 5) }, () => ({
          month: months[randInt(rnd, 0, 2)], categoryId: cats[randInt(rnd, 0, 3)], toCents: randInt(rnd, 0, 8) * 1_000,
        }));
        changed = applyAllocationChanges(db, changes, 'auto:underfunded');
      } else if (op <= 7) {
        const u = undo(db);
        const top = undoStack.pop();
        assert.equal(u.groupId !== null, top !== undefined, `seed ${seed} step ${step}: undo availability`);
        if (top) {
          state = top.before;
          redoStack.push(top);
        }
      } else {
        const r = redo(db);
        const top = redoStack.pop();
        assert.equal(r.groupId !== null, top !== undefined, `seed ${seed} step ${step}: redo availability`);
        if (top) {
          state = top.after;
          undoStack.push(top);
        }
      }
      if (op <= 5 && changed !== null) {
        const after = allocations(db);
        assert.deepEqual(before, state, `seed ${seed} step ${step}: model in sync before the action`);
        undoStack.push({ before, after });
        redoStack = [];
        state = after;
      }
      assert.deepEqual(allocations(db), state, `seed ${seed} step ${step}: allocations match the model`);
      assert.deepEqual(allocationsFromLog(db), state, `seed ${seed} step ${step}: allocations equal the log`);
      assert.equal(canUndo(db), undoStack.length > 0);
      assert.equal(canRedo(db), redoStack.length > 0);
    }
  }
});

test('listMoves groups lines, names RTA and categories, and respects the day window', () => {
  const { db, huur, boodschappen, netflix } = setup();
  const g1 = setAssigned(db, '2026-12', huur, 50_000)!;
  const g2 = moveMoney(db, '2026-12', huur, boodschappen, 2_000)!;
  const g3 = applyAllocationChanges(db, [
    { month: '2026-12', categoryId: netflix, toCents: 1_300 },
    { month: '2026-12', categoryId: huur, toCents: 40_000 },
  ], 'auto:reset_available')!;
  const moves = listMoves(db, 34);
  assert.deepEqual(moves.map((m) => m.groupId), [g3, g2, g1]);
  const [m3, m2, m1] = moves;
  assert.equal(m1.kind, 'assign');
  assert.equal(m1.totalCents, 50_000);
  assert.deepEqual(m1.lines, [{ fromCategoryId: null, fromName: 'Klaar om toe te wijzen', toCategoryId: huur, toName: 'Huur', amountCents: 50_000 }]);
  assert.equal(m2.totalCents, 2_000, 'a move between categories shows the amount moved');
  assert.equal(m2.lines[0].toName, '🛒Boodschappen');
  assert.equal(m3.kind, 'auto:reset_available');
  assert.equal(m3.totalCents, 1_300 - 8_000, 'net amount taken from RTA');
  assert.equal(m3.lines.length, 2);
  assert.equal(m3.month, '2026-12');
  assert.match(m3.createdAt, /^\d{4}-\d{2}-\d{2}T/);

  run(db, "UPDATE budget_moves SET created_at = '2020-01-01T00:00:00.000Z' WHERE group_id = ?", g1);
  assert.deepEqual(listMoves(db, 34).map((m) => m.groupId), [g3, g2]);
});

// ---------- start month ----------

test('setStartMonth: sets the setting, refuses months after the earliest allocation or too far ahead', () => {
  const db = budgetDb();
  const g = group(db, 'Vast', 'expense');
  const huur = category(db, g, 'Huur');
  assert.equal(getStartMonth(db), null);
  setStartMonth(db, '2026-10', TODAY);
  assert.equal(getStartMonth(db), '2026-10');
  setAssigned(db, '2026-11', huur, 1_000);
  setStartMonth(db, '2026-11', TODAY);                        // equal to the earliest allocation: fine
  throwsStatus(() => setStartMonth(db, '2026-12', TODAY), 409, /november 2026/);
  setStartMonth(db, '2026-09', TODAY);                        // earlier: fine
  assert.equal(getStartMonth(db), '2026-09');
  throwsStatus(() => setStartMonth(db, '2027-02', TODAY), 400, /januari 2027/);
  throwsStatus(() => setStartMonth(db, '1999-12', TODAY), 400);
  throwsStatus(() => setStartMonth(db, '2026-1', TODAY), 400);

  const fresh = budgetDb();
  setStartMonth(fresh, '2027-01', TODAY);                     // next month is allowed
  assert.equal(getStartMonth(fresh), '2027-01');
});

// ---------- targets and snoozes ----------

test('parseTargetInput fills defaults per type and cadence and rejects bad input', () => {
  assert.deepEqual(parseTargetInput({ type: 'need', amountCents: 1_299, day: 27 }), {
    type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', amountCents: 1_299, day: 27, dueDate: null, repeat: true,
  });
  assert.deepEqual(parseTargetInput({ type: 'need', cadence: 'weekly', behavior: 'refill', amountCents: 12_500, day: 6, dueDate: '2027-01-01' }), {
    type: 'need', cadence: 'weekly', everyN: 1, behavior: 'refill', amountCents: 12_500, day: 6, dueDate: null, repeat: true,
  });
  assert.deepEqual(parseTargetInput({ type: 'need', cadence: 'yearly', amountCents: 60_000, dueDate: '2027-07-15', repeat: false, everyN: 3, day: 4 }), {
    type: 'need', cadence: 'yearly', everyN: 12, behavior: 'set_aside', amountCents: 60_000, day: null, dueDate: '2027-07-15', repeat: false,
  });
  assert.deepEqual(parseTargetInput({ type: 'need', cadence: 'custom', everyN: 3, amountCents: 30_000, dueDate: '2027-02-28' }), {
    type: 'need', cadence: 'custom', everyN: 3, behavior: 'set_aside', amountCents: 30_000, day: null, dueDate: '2027-02-28', repeat: true,
  });
  assert.deepEqual(parseTargetInput({ type: 'balance', amountCents: 500_000, cadence: 'monthly', behavior: 'refill', day: 3 }), {
    type: 'balance', cadence: null, everyN: 1, behavior: null, amountCents: 500_000, day: null, dueDate: null, repeat: true,
  });
  throwsStatus(() => parseTargetInput(null), 400);
  throwsStatus(() => parseTargetInput({ type: 'loan', amountCents: 100 }), 400, /Soort doel/);
  throwsStatus(() => parseTargetInput({ type: 'need', amountCents: 0 }), 400, /groter dan 0/);
  throwsStatus(() => parseTargetInput({ type: 'need', amountCents: 12.5 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'daily', amountCents: 100 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'need', behavior: 'spend', amountCents: 100 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'weekly', amountCents: 100 }), 400, /dag van de week/);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'weekly', amountCents: 100, day: 7 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'monthly', amountCents: 100, day: 32 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'yearly', amountCents: 100 }), 400, /datum/);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'custom', amountCents: 100, dueDate: '2027-01-01', everyN: 0 }), 400);
  throwsStatus(() => parseTargetInput({ type: 'balance', amountCents: 100, dueDate: '2027-02-30' }), 400, /ongeldig/);
  throwsStatus(() => parseTargetInput({ type: 'need', cadence: 'yearly', amountCents: 100, dueDate: '2027-01-01', repeat: 'ja' }), 400);
});

test('upsertTarget stores the target, sets the created month on update; deleteTarget removes snoozes too', () => {
  const { db, netflix, salaris } = setup();
  const t = upsertTarget(db, netflix, { type: 'need', amountCents: 1_299, day: 27 }, TODAY);
  assert.deepEqual(t, {
    categoryId: netflix, type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', amountCents: 1_299, day: 27,
    dueDate: null, repeat: true, createdMonth: '2026-12',
  });
  // A monthly target turned into a yearly one starts afresh: money assigned under the monthly goal is not progress.
  const t2 = upsertTarget(db, netflix, { type: 'need', cadence: 'yearly', amountCents: 15_588, dueDate: '2027-06-27' }, '2027-03-01');
  assert.equal(t2.createdMonth, '2027-03');
  assert.equal(t2.cadence, 'yearly');
  assert.equal(getTarget(db, netflix)?.amountCents, 15_588);
  throwsStatus(() => upsertTarget(db, salaris, { type: 'need', amountCents: 100 }, TODAY), 400, /uitgavengroep/);
  throwsStatus(() => upsertTarget(db, 9999, { type: 'need', amountCents: 100 }, TODAY), 404);

  setSnooze(db, netflix, '2026-12', true, TODAY);
  assert.equal(deleteTarget(db, netflix), true);
  assert.equal(getTarget(db, netflix), null);
  assert.equal(get(db, 'SELECT 1 AS x FROM target_snoozes WHERE category_id = ?', netflix), undefined);
  assert.equal(deleteTarget(db, netflix), false);
});

test('setSnooze: current month only, needs a target; waking up works for any month', () => {
  const { db, netflix, huur } = setup();
  upsertTarget(db, netflix, { type: 'need', amountCents: 1_299 }, TODAY);
  throwsStatus(() => setSnooze(db, huur, '2026-12', true, TODAY), 400, /geen doel/);
  throwsStatus(() => setSnooze(db, netflix, '2027-01', true, TODAY), 400, /huidige maand/);
  throwsStatus(() => setSnooze(db, 9999, '2026-12', true, TODAY), 404);
  setSnooze(db, netflix, '2026-12', true, TODAY);
  setSnooze(db, netflix, '2026-12', true, TODAY);             // idempotent
  const data = loadBudgetData(db, TODAY);
  assert.ok(data.snoozes.has(`${netflix}:2026-12`));
  const cm = computeBudget(data, '2026-12').months.get('2026-12')!.categories.get(netflix)!;
  assert.equal(cm.progress?.snoozed, true);
  assert.equal(cm.need, 0);
  setSnooze(db, netflix, '2026-12', false, TODAY);
  assert.equal(loadBudgetData(db, TODAY).snoozes.size, 0);
});

// ---------- deleting a category ----------

test('deleting a category with history needs a target category; then everything moves there', () => {
  const { db, checking, huur, boodschappen, uitEten, salaris } = setup();
  tx(db, checking, '2026-11-10', -2_000, { categoryId: uitEten });
  tx(db, checking, '2026-12-01', -3_500, { categoryId: uitEten });
  tx(db, checking, '2026-12-01', -1_000, { categoryId: boodschappen });
  setAssigned(db, '2026-11', uitEten, 5_000);
  setAssigned(db, '2026-11', boodschappen, 30_000);
  setAssigned(db, '2026-12', uitEten, 4_000);
  setAssigned(db, '2026-12', boodschappen, -5_000);           // sums to 0 in December: no row left
  moveMoney(db, '2026-12', huur, uitEten, 1_000);
  run(db, "INSERT INTO rules (field, operator, value, category_id) VALUES ('merchant_key', 'equals', 'pizzeria', ?)", uitEten);
  upsertTarget(db, uitEten, { type: 'need', amountCents: 6_000 }, TODAY);
  setSnooze(db, uitEten, '2026-12', true, TODAY);

  assert.equal(categoryHasHistory(db, uitEten), true);
  throwsStatus(() => deleteCategoryWithReassign(db, uitEten, null), 409, /Uit eten heeft transacties/);
  throwsStatus(() => deleteCategoryWithReassign(db, uitEten, uitEten), 400);
  throwsStatus(() => deleteCategoryWithReassign(db, uitEten, 9999), 400, /bestaat niet/);
  throwsStatus(() => deleteCategoryWithReassign(db, uitEten, salaris), 400, /ander soort/);
  throwsStatus(() => deleteCategoryWithReassign(db, 9999, null), 404);

  const budgetBefore = computeBudget(loadBudgetData(db, TODAY), '2026-12').months.get('2026-12')!;
  const res = deleteCategoryWithReassign(db, uitEten, boodschappen);
  assert.deepEqual(res, { reassignedTo: boodschappen, transactions: 2, allocations: 2, rules: 1, targetMoved: true });
  assert.equal(get(db, 'SELECT 1 AS x FROM categories WHERE id = ?', uitEten), undefined);
  assert.equal(Number(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?', boodschappen)!.n), 3);
  assert.equal(getAssigned(db, '2026-11', boodschappen), 35_000, 'allocations added up per month');
  assert.equal(get(db, "SELECT 1 AS x FROM budget_allocations WHERE month = '2026-12' AND category_id = ?", boodschappen), undefined);
  assert.equal(get<{ category_id: number }>(db, "SELECT category_id FROM rules WHERE value = 'pizzeria'")!.category_id, boodschappen);
  assert.equal(getTarget(db, boodschappen)?.amountCents, 6_000);
  assert.ok(loadBudgetData(db, TODAY).snoozes.has(`${boodschappen}:2026-12`));
  assert.deepEqual(allocationsFromLog(db), allocations(db), 'move log re-pointed');

  // Nothing leaves the plan: X and the total available are unchanged.
  const budgetAfter = computeBudget(loadBudgetData(db, TODAY), '2026-12').months.get('2026-12')!;
  assert.equal(budgetAfter.x, budgetBefore.x);
  assert.equal(budgetAfter.rta, budgetBefore.rta);

  // Undo of an older action still adds up after the merge.
  assert.notEqual(undo(db).groupId, null);
  while (canUndo(db)) undo(db);
  assert.deepEqual(allocations(db), {});
});

test('deleting into a category that has its own target keeps that target', () => {
  const { db, checking, boodschappen, uitEten } = setup();
  tx(db, checking, '2026-12-01', -1_000, { categoryId: uitEten });
  upsertTarget(db, uitEten, { type: 'need', amountCents: 6_000 }, TODAY);
  upsertTarget(db, boodschappen, { type: 'need', amountCents: 40_000 }, TODAY);
  const res = deleteCategoryWithReassign(db, uitEten, boodschappen);
  assert.equal(res.targetMoved, false);
  assert.equal(getTarget(db, boodschappen)?.amountCents, 40_000);
});

test('a category without history is deleted without reassignment; its rules go with it', () => {
  const { db, uitEten, huur } = setup();
  run(db, "INSERT INTO rules (field, operator, value, category_id) VALUES ('merchant_key', 'equals', 'pizzeria', ?)", uitEten);
  setAssigned(db, '2026-12', uitEten, 2_000);
  setAssigned(db, '2026-12', uitEten, 0);                     // assigned and taken back: no history left
  moveMoney(db, '2026-12', huur, uitEten, 500);
  moveMoney(db, '2026-12', uitEten, huur, 500);
  assert.equal(categoryHasHistory(db, uitEten), false);
  const res = deleteCategoryWithReassign(db, uitEten, null);
  assert.equal(res.reassignedTo, null);
  assert.equal(get(db, 'SELECT 1 AS x FROM categories WHERE id = ?', uitEten), undefined);
  assert.equal(get(db, "SELECT 1 AS x FROM rules WHERE value = 'pizzeria'"), undefined);
  // The log still adds up (lines to the deleted category now point at RTA) and undo keeps working.
  while (canUndo(db)) undo(db);
  assert.equal(getAssigned(db, '2026-12', huur), 0);
});
