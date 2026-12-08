// Migration 004 (category ids are never reused): an existing database migrated from 003 keeps every row and
// reference, foreign keys keep working, and new category ids start above every id in use, including ids that
// rule split templates still mention for a category deleted earlier. Synthetic data only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, migrate, openDb, run, type Db } from '../../server/db/db.ts';
import { deleteCategoryWithReassign } from '../../server/budget/store.ts';
import { testDb } from '../helpers.ts';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../server/db/migrations');

/** A database as it was before migration 004: migrations 001-003 only. */
function db003(db: Db): Db {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
    if (f >= '004') break;
    db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
    run(db, 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', f, '2026-01-01T00:00:00Z');
  }
  return db;
}

/** Categories 1..5 with transactions, split lines, rules (one with a template), allocations, targets and moves. */
function seed(db: Db) {
  run(db, "INSERT INTO category_groups (id, name, kind) VALUES (1, 'Wonen', 'expense'), (2, 'Inkomsten', 'income')");
  for (const [id, g, name] of [[1, 1, 'Woonhuis'], [2, 1, 'Auto'], [3, 1, 'Inboedel'], [4, 2, 'Salaris'], [5, 1, 'Weg']] as const) {
    run(db, "INSERT INTO categories (id, group_id, name, color, note) VALUES (?, ?, ?, '#123456', ?)", id, g, name, `notitie ${name}`);
  }
  run(db, "INSERT INTO accounts (id, name, type) VALUES (1, 'Betaal', 'checking')");
  run(db, "INSERT INTO transactions (id, account_id, source, booking_date, amount_cents, description, category_id, category_source) VALUES (1, 1, 'manual', '2026-11-01', -1000, 'a', 1, 'manual')");
  run(db, "INSERT INTO transactions (id, account_id, source, booking_date, amount_cents, description, is_split, category_source) VALUES (2, 1, 'manual', '2026-11-02', -6000, 'b', 1, 'manual')");
  run(db, "INSERT INTO transaction_splits (transaction_id, category_id, amount_cents, sort_order) VALUES (2, 2, -4000, 0), (2, 3, -2000, 1)");
  run(db, "INSERT INTO rules (id, field, operator, value, category_id) VALUES (1, 'description', 'contains', 'x', 3)");
  // Category 5 was deleted before this migration; the template still mentions it (and id 7, deleted even earlier).
  run(db, `INSERT INTO rules (id, field, operator, value, split_json) VALUES (2, 'description', 'contains', 'polis', '[{"categoryId":1,"share":500000},{"categoryId":7,"share":500000}]')`);
  run(db, "INSERT INTO budget_allocations (month, category_id, assigned_cents) VALUES ('2026-11', 2, 5000), ('2026-11', 3, 700)");
  run(db, "INSERT INTO category_targets (category_id, type, cadence, behavior, amount_cents, created_month) VALUES (2, 'need', 'monthly', 'set_aside', 5000, '2026-11')");
  run(db, "INSERT INTO target_snoozes (category_id, month) VALUES (2, '2026-11')");
  run(db, "INSERT INTO budget_moves (group_id, month, from_category_id, to_category_id, amount_cents, kind) VALUES ('g1', '2026-11', NULL, 2, 5000, 'assign')");
  run(db, 'DELETE FROM categories WHERE id = 5');
}

const snapshot = (db: Db) => ({
  categories: all(db, 'SELECT * FROM categories ORDER BY id'),
  transactions: all(db, 'SELECT id, category_id, is_split FROM transactions ORDER BY id'),
  splits: all(db, 'SELECT transaction_id, category_id, amount_cents FROM transaction_splits ORDER BY id'),
  rules: all(db, 'SELECT id, category_id, split_json FROM rules ORDER BY id'),
  allocations: all(db, 'SELECT * FROM budget_allocations ORDER BY month, category_id'),
  targets: all(db, 'SELECT category_id, amount_cents FROM category_targets'),
  snoozes: all(db, 'SELECT * FROM target_snoozes'),
  moves: all(db, 'SELECT from_category_id, to_category_id, amount_cents FROM budget_moves'),
});

describe('migration 004: category ids are never reused', () => {
  it('keeps every row and reference, keeps foreign keys working, and hands out ids above every id in use', () => {
    const db = db003(new DatabaseSync(':memory:'));
    seed(db);
    const before = snapshot(db);
    // Before the migration SQLite reuses the highest id: a new category would get 5 again.
    assert.equal(get<{ n: number }>(db, 'SELECT MAX(id) + 1 AS n FROM categories')!.n, 5);

    migrate(db);
    assert.ok(get(db, "SELECT 1 AS x FROM schema_migrations WHERE version = '004_category_ids.sql'"));
    assert.deepEqual(snapshot(db), before, 'no data changed');
    assert.match(get<{ sql: string }>(db, "SELECT sql FROM sqlite_master WHERE name = 'categories'")!.sql, /AUTOINCREMENT/);
    assert.equal(Number(get<{ foreign_keys: number }>(db, 'PRAGMA foreign_keys')!.foreign_keys), 1, 'foreign keys are back on');
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.equal(get(db, "SELECT name FROM sqlite_master WHERE name = 'categories_new'"), undefined);

    // New ids skip 5 (deleted) and 7 (still in a template).
    const id = run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Vakantie')").lastInsertRowid;
    assert.equal(id, 8);
    run(db, 'DELETE FROM categories WHERE id = 8');
    assert.equal(run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Vakantie')").lastInsertRowid, 9, 'a deleted id is not handed out again');

    // The other tables' foreign keys now point to the rebuilt table, with their ON DELETE actions.
    assert.throws(() => run(db, 'INSERT INTO budget_allocations (month, category_id, assigned_cents) VALUES (?, 999, 1)', '2026-12'), /FOREIGN KEY/);
    run(db, 'DELETE FROM categories WHERE id = 3');
    assert.equal(get(db, 'SELECT 1 AS x FROM rules WHERE id = 1'), undefined, 'rules.category_id cascades');
    assert.equal(get<{ c: number | null }>(db, 'SELECT category_id AS c FROM transaction_splits WHERE amount_cents = -2000')!.c, null, 'split lines set NULL');
    assert.equal(get(db, "SELECT 1 AS x FROM budget_allocations WHERE category_id = 3"), undefined, 'allocations cascade');
    run(db, 'DELETE FROM categories WHERE id = 2');
    assert.equal(get(db, 'SELECT 1 AS x FROM category_targets WHERE category_id = 2'), undefined, 'targets cascade');
    assert.deepEqual(all(db, 'SELECT from_category_id, to_category_id FROM budget_moves').map((r) => [r.from_category_id, r.to_category_id]), [[null, null]], 'moves set NULL');
    run(db, 'DELETE FROM category_groups WHERE id = 2');
    assert.equal(get(db, 'SELECT 1 AS x FROM categories WHERE id = 4'), undefined, 'categories still cascade from their group');
  });

  it('migrates a WAL database file opened by openDb, and a fresh database gets AUTOINCREMENT too', () => {
    const dir = mkdtempSync(join(tmpdir(), 'finance-mig-'));
    try {
      const file = join(dir, 'finance.db');
      const old = db003(new DatabaseSync(file));
      seed(old);
      old.close();
      const db = openDb(file);
      assert.equal(run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Nieuw')").lastInsertRowid, 8);
      assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
      assert.equal(Number(get<{ foreign_keys: number }>(db, 'PRAGMA foreign_keys')!.foreign_keys), 1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const fresh = testDb();
    assert.match(get<{ sql: string }>(fresh, "SELECT sql FROM sqlite_master WHERE name = 'categories'")!.sql, /AUTOINCREMENT/);
    assert.ok(all(fresh, 'SELECT version FROM schema_migrations ORDER BY version').map((r) => r.version).includes('004_category_ids.sql'));
  });

  it('a migration that needs foreign keys off refuses to run inside a transaction', () => {
    const db = db003(new DatabaseSync(':memory:'));
    db.exec('BEGIN');
    assert.throws(() => migrate(db), /binnen een transactie/);
    db.exec('ROLLBACK');
    assert.equal(get(db, "SELECT 1 AS x FROM schema_migrations WHERE version = '004_category_ids.sql'"), undefined);
  });

  it('deleting the highest category and adding a new one never gives the new one the old id', () => {
    const db = testDb();
    run(db, "INSERT INTO category_groups (id, name, kind) VALUES (1, 'Wonen', 'expense')");
    const a = run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Woonhuis')").lastInsertRowid;
    const b = run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Auto')").lastInsertRowid;
    deleteCategoryWithReassign(db, b, null);
    const c = run(db, "INSERT INTO categories (group_id, name) VALUES (1, 'Vakantie')").lastInsertRowid;
    assert.ok(c > b, `new id ${c} must be above the deleted ${b}`);
    assert.ok(a < b);
  });
});

describe('migration 005: woning/hypotheek flag', () => {
  it('marks existing loans named "Hypotheek…" and nothing else', () => {
    const db = db003(new DatabaseSync(':memory:'));
    const add = (name: string, type: string) => run(db, 'INSERT INTO accounts (name, type) VALUES (?, ?)', name, type);
    add('Hypotheekdeel 1', 'loan');
    add('Hypotheek (oud)', 'other');
    add('Studieschuld', 'loan');
    migrate(db);
    const rows = all<{ name: string; is_housing: number }>(db, 'SELECT name, is_housing FROM accounts ORDER BY id');
    assert.deepEqual(rows.map((r) => [r.name, Number(r.is_housing)]), [['Hypotheekdeel 1', 1], ['Hypotheek (oud)', 0], ['Studieschuld', 0]]);
  });
});
