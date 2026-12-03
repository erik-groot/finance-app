import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Db = DatabaseSync;
export type SqlParam = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Open (and migrate) the SQLite database file. */
export function openDb(file: string): Db {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  migrate(db);
  return db;
}

/** In-memory database with the full schema, for tests. */
export function openMemoryDb(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

/** First line of a migration that rebuilds a table other tables refer to (SQLite's 12-step schema change). */
const FOREIGN_KEYS_OFF = /^--\s*migrate:\s*foreign_keys\s*=\s*off\s*$/i;

function foreignKeysOn(db: Db): boolean {
  return Number(get<{ foreign_keys: number }>(db, 'PRAGMA foreign_keys')?.foreign_keys) === 1;
}

/**
 * Apply the pending migrations, each in its own transaction. A migration whose first line is
 * `-- migrate: foreign_keys=off` runs with foreign key enforcement off (so DROP TABLE does not cascade to the rows
 * that refer to it), must not add foreign key violations (checked before commit), and restores the setting.
 */
export function migrate(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  const applied = new Set(all<{ version: string }>(db, 'SELECT version FROM schema_migrations').map((r) => r.version));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    const fkOff = FOREIGN_KEYS_OFF.test(sql.split('\n', 1)[0]);
    const restoreFk = fkOff && foreignKeysOn(db);
    if (restoreFk) {
      db.exec('PRAGMA foreign_keys = OFF');
      // The pragma is a no-op inside a transaction; never rebuild a table with enforcement still on.
      if (foreignKeysOn(db)) throw new Error(`Migratie ${f} kan niet binnen een transactie worden uitgevoerd`);
    }
    try {
      transaction(db, () => {
        // Only violations the migration itself causes count (rows are identified by table and rowid).
        const violations = () => new Set(all<Record<string, unknown>>(db, 'PRAGMA foreign_key_check').map((r) => `${r.table}|${r.rowid}|${r.parent}|${r.fkid}`));
        const before = fkOff ? violations() : null;
        db.exec(sql);
        if (before) {
          const added = [...violations()].filter((v) => !before.has(v));
          if (added.length > 0) throw new Error(`Migratie ${f} laat ${added.length} ongeldige verwijzing(en) achter`);
        }
        run(db, 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', f, nowIso());
      });
    } finally {
      if (restoreFk) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

export function all<T = Row>(db: Db, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function get<T = Row>(db: Db, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

export function run(db: Db, sql: string, ...params: SqlParam[]): { changes: number; lastInsertRowid: number } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}

/** Named-parameter variants: allNamed(db, 'SELECT ... WHERE a = $a', { a: 1 }) */
export function allNamed<T = Row>(db: Db, sql: string, params: Record<string, SqlParam>): T[] {
  return db.prepare(sql).all(params) as T[];
}
export function getNamed<T = Row>(db: Db, sql: string, params: Record<string, SqlParam>): T | undefined {
  return db.prepare(sql).get(params) as T | undefined;
}
export function runNamed(db: Db, sql: string, params: Record<string, SqlParam>): { changes: number; lastInsertRowid: number } {
  const r = db.prepare(sql).run(params);
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}

const depth = new WeakMap<Db, number>();

/** Run fn inside a transaction. Nested calls use savepoints. Rolls back on throw. */
export function transaction<T>(db: Db, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  const sp = `sp_${d}`;
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const result = fn();
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  } finally {
    depth.set(db, d);
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function getSetting(db: Db, key: string): string | null {
  return get<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string | null): void {
  if (value === null) run(db, 'DELETE FROM settings WHERE key = ?', key);
  else run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Online backup to a file (safe while the app is running). */
export async function backupTo(db: Db, file: string): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  await backup(db, file);
}

export const bool = (v: unknown): boolean => v === 1 || v === 1n || v === true;
