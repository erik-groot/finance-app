// Budget store regressions: the created month of an edited target (old funding must not count as progress for
// a new goal) and undo / history after deleting a category (no net-zero self-moves). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, nowIso, run, type Db } from '../../server/db/db.ts';
import { computeBudget, loadBudgetData } from '../../server/budget/engine.ts';
import {
  canRedo, canUndo, deleteCategoryWithReassign, getAssigned, listMoves, moveMoney, redo, setAssigned, undo, upsertTarget,
} from '../../server/budget/store.ts';
import type { TargetProgress } from '../../shared/types.ts';
import { account, assign, budgetDb, category, cell, group, setStart, tx } from './helpers.ts';

function progress(db: Db, today: string, categoryId: number): TargetProgress {
  const month = today.slice(0, 7);
  const p = cell(computeBudget(loadBudgetData(db, today), month), month, categoryId).progress;
  assert.ok(p, 'category has a target');
  return p;
}

function months(from: string, count: number): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

function vakantieDb() {
  const db = budgetDb();
  const acc = account(db, { name: 'Betaal' });
  const g = group(db, 'Sparen');
  const vakantie = category(db, g, 'Vakantie');
  return { db, acc, vakantie };
}

// ---------- created month of an edited target ----------

test('editing a funded and spent one-off target after its due month starts the new goal afresh', () => {
  const { db, acc, vakantie } = vakantieDb();
  setStart(db, '2026-12');
  const oneOff = { type: 'need', cadence: 'custom', everyN: 1, repeat: false } as const;
  upsertTarget(db, vakantie, { ...oneOff, amountCents: 180_000, dueDate: '2027-06-30' }, '2026-12-02');
  assert.equal(progress(db, '2026-12-02', vakantie).requiredCents, 25_715);
  for (const m of months('2026-12', 7)) assign(db, m, vakantie, 25_715);
  tx(db, acc, '2027-06-15', -180_000, { categoryId: vakantie });

  const t = upsertTarget(db, vakantie, { ...oneOff, amountCents: 200_000, dueDate: '2028-06-30' }, '2027-07-01');
  assert.equal(t.createdMonth, '2027-07', 'the old period is over: the new goal starts now');
  const p = progress(db, '2027-07-01', vakantie);
  assert.equal(p.requiredCents, 16_667, '€ 2.000 over 12 months, not the € 200 left after the old € 1.800');
  assert.equal(p.overallLeftCents, 200_000);
  assert.equal(p.pct, 0);
});

test('turning a monthly target into a one-off does not count the monthly funding as progress', () => {
  const { db, acc, vakantie } = vakantieDb();
  setStart(db, '2026-01');
  upsertTarget(db, vakantie, { type: 'need', amountCents: 10_000 }, '2026-01-05');
  for (const m of months('2026-01', 11)) {
    assign(db, m, vakantie, 10_000);
    tx(db, acc, `${m}-20`, -10_000, { categoryId: vakantie });
  }
  const t = upsertTarget(db, vakantie, { type: 'need', cadence: 'custom', everyN: 1, repeat: false, amountCents: 180_000, dueDate: '2027-06-30' }, '2026-12-02');
  assert.equal(t.createdMonth, '2026-12');
  const p = progress(db, '2026-12-02', vakantie);
  assert.equal(p.requiredCents, 25_715);
  assert.equal(p.overallLeftCents, 180_000);
  assert.equal(p.pct, 0);
});

test('editing a dated target mid-period keeps the money assigned in the running period', () => {
  const { db, vakantie } = vakantieDb();
  setStart(db, '2026-12');
  const oneOff = { type: 'need', cadence: 'custom', everyN: 1, repeat: false, dueDate: '2027-06-30' } as const;
  upsertTarget(db, vakantie, { ...oneOff, amountCents: 180_000 }, '2026-12-02');
  for (const m of ['2026-12', '2027-01', '2027-02']) assign(db, m, vakantie, 25_715);

  // Raise the amount in March: the three months already assigned keep counting.
  const t = upsertTarget(db, vakantie, { ...oneOff, amountCents: 210_000 }, '2027-03-01');
  assert.equal(t.createdMonth, '2026-12');
  const p = progress(db, '2027-03-01', vakantie);
  assert.equal(p.requiredCents, Math.ceil((210_000 - 3 * 25_715) / 4));
  assert.equal(p.overallLeftCents, 210_000 - 3 * 25_715);

  // A repeating yearly target whose due date moves keeps the start of its current period.
  const { db: db2, vakantie: v2 } = vakantieDb();
  upsertTarget(db2, v2, { type: 'need', cadence: 'yearly', amountCents: 120_000, dueDate: '2025-06-30' }, '2025-01-10');
  // In December 2026 the running period is Jul 2026 .. Jun 2027.
  const moved = upsertTarget(db2, v2, { type: 'need', cadence: 'yearly', amountCents: 150_000, dueDate: '2027-08-31' }, '2026-12-02');
  assert.equal(moved.createdMonth, '2026-07');
});

// ---------- undo and history after deleting a category ----------

function deleteSetup() {
  const db = budgetDb();
  const acc = account(db, { name: 'Betaal' });
  const g = group(db, 'Vaste lasten');
  const huur = category(db, g, 'Huur');
  const tijdelijk = category(db, g, 'Tijdelijk');
  setStart(db, '2026-11');
  return { db, acc, g, huur, tijdelijk };
}

function noSelfMoves(db: Db): void {
  for (const m of listMoves(db, 34)) {
    for (const l of m.lines) assert.notEqual(l.fromName, l.toName, `group ${m.groupId} lists ${l.fromName} -> ${l.toName}`);
  }
}

/** Allocations rebuilt from the active move log. */
function fromLog(db: Db): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, v: number) => {
    out[k] = (out[k] ?? 0) + v;
    if (out[k] === 0) delete out[k];
  };
  for (const r of all<{ month: string; from_category_id: number | null; to_category_id: number | null; amount_cents: number }>(
    db, 'SELECT month, from_category_id, to_category_id, amount_cents FROM budget_moves WHERE undone = 0',
  )) {
    if (r.from_category_id !== null) add(`${r.month}:${r.from_category_id}`, -Number(r.amount_cents));
    if (r.to_category_id !== null) add(`${r.month}:${r.to_category_id}`, Number(r.amount_cents));
  }
  return out;
}

function allocs(db: Db): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of all<{ month: string; category_id: number; assigned_cents: number }>(db, 'SELECT month, category_id, assigned_cents FROM budget_allocations')) {
    out[`${r.month}:${r.category_id}`] = Number(r.assigned_cents);
  }
  return out;
}

test('after deleting a category without history, the first undo really undoes the previous action', () => {
  const { db, huur, tijdelijk } = deleteSetup();
  const g1 = setAssigned(db, '2026-12', huur, 50_000)!;
  setAssigned(db, '2026-12', tijdelijk, 10_000);
  setAssigned(db, '2026-12', tijdelijk, 0);
  deleteCategoryWithReassign(db, tijdelijk, null);

  noSelfMoves(db);
  assert.deepEqual(listMoves(db, 34).map((m) => m.groupId), [g1], 'the two Tijdelijk actions are net zero and gone');
  assert.equal(canUndo(db), true);
  const u = undo(db);
  assert.equal(u.groupId, g1);
  assert.equal(getAssigned(db, '2026-12', huur), 0);
  assert.equal(canUndo(db), false);
  assert.equal(redo(db).groupId, g1);
  assert.equal(getAssigned(db, '2026-12', huur), 50_000);
  assert.deepEqual(fromLog(db), allocs(db));
});

test('after deleting with reassignment, an old move between the two categories is not a "B -> B" undo step', () => {
  const { db, acc, huur, tijdelijk } = deleteSetup();
  tx(db, acc, '2026-12-01', -1_000, { categoryId: tijdelijk });   // history: reassignment required
  const g1 = setAssigned(db, '2026-12', tijdelijk, 10_000)!;
  const g2 = setAssigned(db, '2026-12', huur, 5_000)!;
  const g3 = moveMoney(db, '2026-12', tijdelijk, huur, 4_000)!;
  deleteCategoryWithReassign(db, tijdelijk, huur);

  noSelfMoves(db);
  const listed = listMoves(db, 34).map((m) => m.groupId);
  assert.ok(!listed.includes(g3), 'the move Tijdelijk -> Huur became Huur -> Huur and is gone');
  assert.deepEqual(listed, [g2, g1]);
  assert.equal(getAssigned(db, '2026-12', huur), 15_000);
  assert.deepEqual(fromLog(db), allocs(db));

  assert.equal(undo(db).groupId, g2);
  assert.equal(getAssigned(db, '2026-12', huur), 10_000);
  assert.equal(undo(db).groupId, g1);
  assert.equal(getAssigned(db, '2026-12', huur), 0);
  assert.equal(canUndo(db), false);
});

test('self-moves already in older data are skipped by undo, redo and the history', () => {
  const { db, huur } = deleteSetup();
  const g1 = setAssigned(db, '2026-12', huur, 50_000)!;
  const insert = (groupId: string, from: number | null, to: number | null, undone: number) => run(
    db,
    `INSERT INTO budget_moves (group_id, month, from_category_id, to_category_id, amount_cents, kind, undone, created_at)
     VALUES (?, '2026-12', ?, ?, 100, 'assign', ?, ?)`,
    groupId, from, to, undone, nowIso(),
  );
  insert('old-null', null, null, 0);
  insert('old-self', huur, huur, 0);

  assert.deepEqual(listMoves(db, 34).map((m) => m.groupId), [g1]);
  assert.equal(undo(db).groupId, g1, 'the newer self-move groups are skipped');
  assert.equal(getAssigned(db, '2026-12', huur), 0);
  assert.equal(canUndo(db), false, 'only self-moves left: nothing to undo');
  assert.equal(undo(db).groupId, null);

  insert('old-undone', huur, huur, 1);
  assert.equal(canRedo(db), true, 'g1 can be redone');
  assert.equal(redo(db).groupId, g1);
  assert.equal(canRedo(db), false, 'a redoable self-move group does not count');
  assert.equal(redo(db).groupId, null);
});

test('undo with an expected group (a toast\'s "Ongedaan maken") refuses when that group is no longer the newest', () => {
  const { db, huur, tijdelijk } = deleteSetup();
  const g1 = setAssigned(db, '2026-12', huur, 10_000)!;
  const g2 = setAssigned(db, '2026-12', tijdelijk, 20_000)!;
  // The older toast (Huur) must not undo the newer change (Tijdelijk).
  assert.throws(() => undo(db, g1), (e: { status?: number; message?: string }) => e.status === 409 && /iets anders gewijzigd/.test(e.message ?? ''));
  assert.equal(getAssigned(db, '2026-12', huur), 10_000, 'nothing undone');
  assert.equal(getAssigned(db, '2026-12', tijdelijk), 20_000, 'nothing undone');
  // The newest toast undoes exactly its own action; then the Huur toast is the newest and works.
  assert.equal(undo(db, g2).groupId, g2);
  assert.equal(getAssigned(db, '2026-12', tijdelijk), 0);
  assert.equal(undo(db, g1).groupId, g1);
  assert.equal(getAssigned(db, '2026-12', huur), 0);
  // Already undone elsewhere (toolbar): a stale toast gets the 409 instead of undoing something else.
  assert.throws(() => undo(db, g1), (e: { status?: number }) => e.status === 409);
  // Without an expected group (toolbar, menu, ⌘Z) undo keeps undoing the newest change.
  assert.equal(redo(db).groupId, g1);
  assert.equal(undo(db).groupId, g1);
});
