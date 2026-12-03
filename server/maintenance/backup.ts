// Daily SQLite backups: data/backups/finance-YYYY-MM-DD.db, the newest 14 are kept.
// A backup is made at 03:30 local time, and at startup when today's file is missing. The scheduler
// checks once a minute instead of sleeping until 03:30, so DST changes, clock jumps and a Mac that
// was asleep at 03:30 are handled (the backup then runs as soon as the process notices).
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import { backupTo, type Db } from '../db/db.ts';
import { dateInZone } from '../../shared/dates.ts';

export const BACKUP_KEEP = 14;
export const BACKUP_TIME = '03:30';
const BACKUP_FILE_RE = /^finance-(\d{4}-\d{2}-\d{2})\.db$/;
const CHECK_INTERVAL_MS = 60_000;

type BackupConfig = Pick<Config, 'backupDir' | 'timeZone'>;

export function backupFileName(date: string): string {
  return `finance-${date}.db`;
}

/** 'HH:MM' (24h) of an instant in the given time zone. */
export function timeInZone(d: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

// Serialise backups per target directory: the schedule and POST /api/backup may coincide.
const inFlight = new Map<string, Promise<{ file: string; sizeBytes: number }>>();

/**
 * Online backup of the live database to `<backupDir>/finance-<today>.db` (today in the configured time zone).
 * Writes to a temporary file first and renames it, so a crash never leaves a half-written backup under the
 * real name. A second backup on the same day replaces the first. Afterwards old backups are pruned.
 */
export function runBackup(db: Db, config: BackupConfig): Promise<{ file: string; sizeBytes: number }> {
  const key = config.backupDir;
  const running = inFlight.get(key);
  // Chain behind a running backup instead of failing, so the caller still gets a fresh file.
  const p = (running ? running.catch(() => undefined) : Promise.resolve()).then(() => doBackup(db, config));
  const tracked = p.finally(() => {
    if (inFlight.get(key) === tracked) inFlight.delete(key);
  });
  inFlight.set(key, tracked);
  return tracked;
}

async function doBackup(db: Db, config: BackupConfig): Promise<{ file: string; sizeBytes: number }> {
  const date = dateInZone(new Date(), config.timeZone);
  mkdirSync(config.backupDir, { recursive: true });
  const file = join(config.backupDir, backupFileName(date));
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await backupTo(db, tmp);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  const sizeBytes = statSync(file).size;
  pruneBackups(config.backupDir, BACKUP_KEEP);
  return { file, sizeBytes };
}

/**
 * Keep the newest `keep` daily backups (by the date in the file name) and delete the rest, plus leftover
 * temporary files from interrupted backups. Files that do not match the naming scheme are never touched.
 * Returns the deleted file names.
 */
export function pruneBackups(dir: string, keep: number = BACKUP_KEEP): string[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir);
  const deleted: string[] = [];
  const backups = names.filter((n) => BACKUP_FILE_RE.test(n)).sort().reverse(); // ISO dates sort lexically
  for (const name of backups.slice(Math.max(0, keep))) {
    rmSync(join(dir, name), { force: true });
    deleted.push(name);
  }
  for (const name of names) {
    if (!/^finance-\d{4}-\d{2}-\d{2}\.db\.\d+\.tmp$/.test(name)) continue;
    // Only remove temp files that are clearly stale (a running backup may own a fresh one).
    try {
      if (Date.now() - statSync(join(dir, name)).mtimeMs > 60 * 60 * 1000) {
        rmSync(join(dir, name), { force: true });
        deleted.push(name);
      }
    } catch { /* vanished meanwhile */ }
  }
  return deleted;
}

/** Is the daily slot due? `lastSlotDate` is the local date whose 03:30 backup already ran (or was covered). */
export function backupSlotDue(localDate: string, localTime: string, lastSlotDate: string | null): boolean {
  return localTime >= BACKUP_TIME && lastSlotDate !== localDate;
}

export interface BackupScheduleOptions {
  /** Clock (tests). */
  now?: () => Date;
  /** How often to check whether a backup is due (tests). */
  intervalMs?: number;
  /** Called after every scheduled backup attempt (tests, logging). */
  onResult?: (result: { file: string; sizeBytes: number } | null, error: unknown) => void;
}

/**
 * Start the backup schedule. Returns a stop function. Runs one backup right away when today's file is
 * missing, then one every day at 03:30 local time.
 */
export function startBackupSchedule(ctx: { db: Db; config: BackupConfig }, opts: BackupScheduleOptions = {}): () => void {
  const { db, config } = ctx;
  const now = opts.now ?? (() => new Date());
  let stopped = false;
  let lastSlotDate: string | null = null;

  const run = (reason: string) => {
    runBackup(db, config).then(
      (r) => {
        console.log(`[backup] ${reason}: ${r.file} (${Math.round(r.sizeBytes / 1024)} kB)`);
        opts.onResult?.(r, null);
      },
      (err) => {
        console.error(`[backup] ${reason} failed`, err);
        opts.onResult?.(null, err);
      },
    );
  };

  const start = now();
  const today = dateInZone(start, config.timeZone);
  // If today's slot has already passed, a missing backup is made right now and counts for today.
  if (timeInZone(start, config.timeZone) >= BACKUP_TIME) lastSlotDate = today;
  if (!existsSync(join(config.backupDir, backupFileName(today)))) run('startup backup');

  const timer = setInterval(() => {
    if (stopped) return;
    const t = now();
    const date = dateInZone(t, config.timeZone);
    if (backupSlotDue(date, timeInZone(t, config.timeZone), lastSlotDate)) {
      lastSlotDate = date;
      run('daily backup');
    }
  }, opts.intervalMs ?? CHECK_INTERVAL_MS);
  timer.unref();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
