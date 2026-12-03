// Backups (file naming, retention, scheduling) and the Dutch CSV export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { run } from '../../server/db/db.ts';
import {
  backupFileName, backupSlotDue, pruneBackups, runBackup, startBackupSchedule, timeInZone,
} from '../../server/maintenance/backup.ts';
import { csvField, exportTransactionsCsv, formatCentsNl } from '../../server/maintenance/export.ts';
import { dateInZone } from '../../shared/dates.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const TZ = 'Europe/Amsterdam';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'finance-api-test-'));
}

test('runBackup writes a consistent copy named after the local date', async () => {
  const dir = tmp();
  try {
    const db = testDb();
    const acc = addAccount(db, { name: 'Betaalrekening', iban: 'NL91ABNA0417164300' });
    addTx(db, { accountId: acc, date: '2026-11-30', cents: -1234, description: 'Koffie' });

    const r = await runBackup(db, { backupDir: dir, timeZone: TZ });
    const expected = join(dir, backupFileName(dateInZone(new Date(), TZ)));
    assert.equal(r.file, expected);
    assert.ok(r.sizeBytes > 0);
    assert.deepEqual(readdirSync(dir), [backupFileName(dateInZone(new Date(), TZ))]); // no temp files left

    const copy = new DatabaseSync(r.file, { readOnly: true });
    const row = copy.prepare('SELECT amount_cents, description FROM transactions').get() as { amount_cents: number; description: string };
    copy.close();
    assert.deepEqual({ ...row }, { amount_cents: -1234, description: 'Koffie' });

    // A second backup on the same day replaces the file instead of failing.
    addTx(db, { accountId: acc, date: '2026-12-01', cents: 500, description: 'Terugbetaling' });
    const [a, b] = await Promise.all([runBackup(db, { backupDir: dir, timeZone: TZ }), runBackup(db, { backupDir: dir, timeZone: TZ })]);
    assert.equal(a.file, b.file);
    const copy2 = new DatabaseSync(r.file, { readOnly: true });
    const n = (copy2.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;
    copy2.close();
    assert.equal(n, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pruneBackups keeps the newest 14 daily files and never touches other files', () => {
  const dir = tmp();
  try {
    const names: string[] = [];
    for (let i = 1; i <= 20; i++) names.push(`finance-2026-11-${String(i).padStart(2, '0')}.db`);
    for (const n of names) writeFileSync(join(dir, n), 'x');
    writeFileSync(join(dir, 'finance.db'), 'live?'); // not a dated backup
    writeFileSync(join(dir, 'notes.txt'), 'keep me');
    const staleTmp = 'finance-2026-11-05.db.123.tmp';
    const freshTmp = 'finance-2026-11-21.db.456.tmp';
    writeFileSync(join(dir, staleTmp), 'x');
    writeFileSync(join(dir, freshTmp), 'x');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(dir, staleTmp), old, old);

    const deleted = pruneBackups(dir, 14);
    assert.deepEqual(deleted.sort(), [...names.slice(0, 6), staleTmp].sort());
    const left = readdirSync(dir).sort();
    assert.deepEqual(left, [...names.slice(6), freshTmp, 'finance.db', 'notes.txt'].sort());
    assert.deepEqual(pruneBackups(join(dir, 'missing')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backup slot logic and local time', () => {
  assert.equal(backupSlotDue('2026-12-02', '03:29', null), false);
  assert.equal(backupSlotDue('2026-12-02', '03:30', null), true);
  assert.equal(backupSlotDue('2026-12-02', '23:59', '2026-12-01'), true); // missed 03:30 (asleep): catch up
  assert.equal(backupSlotDue('2026-12-02', '10:00', '2026-12-02'), false);
  // 02:30 UTC is 03:30 in Amsterdam in winter (CET) and 04:30 in summer (CEST).
  assert.equal(timeInZone(new Date('2026-12-02T02:30:00Z'), TZ), '03:30');
  assert.equal(timeInZone(new Date('2026-07-02T02:30:00Z'), TZ), '04:30');
  assert.equal(timeInZone(new Date('2026-12-01T23:05:00Z'), TZ), '00:05');
});

test('startBackupSchedule: startup backup when missing, then once per day at 03:30', async () => {
  const dir = tmp();
  try {
    const db = testDb();
    // 01:00 local on 2026-12-02: today's backup is missing -> startup backup; slot still to come.
    let clock = new Date('2026-12-02T00:00:00Z');
    const results: Array<{ file: string } | null> = [];
    let notify: (() => void) | null = null;
    const next = () => new Promise<void>((resolve) => { notify = resolve; });
    let waiter = next();
    const stop = startBackupSchedule(
      { db, config: { backupDir: dir, timeZone: TZ } },
      {
        now: () => clock,
        intervalMs: 5,
        onResult: (r) => { results.push(r); notify?.(); },
      },
    );
    try {
      await waiter;
      assert.equal(results.length, 1, 'startup backup');
      assert.ok(results[0]);

      // Before 03:30 nothing more happens.
      clock = new Date('2026-12-02T02:00:00Z'); // 03:00 local
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(results.length, 1);

      // At 03:30 local the daily backup runs exactly once.
      waiter = next();
      clock = new Date('2026-12-02T02:31:00Z');
      await waiter;
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(results.length, 2);
    } finally {
      stop();
    }
    // The backup file name uses the real date (runBackup is not clock-injected); it must exist.
    assert.ok(readdirSync(dir).some((n) => /^finance-\d{4}-\d{2}-\d{2}\.db$/.test(n)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startBackupSchedule skips the startup backup when today already has one', async () => {
  const dir = tmp();
  try {
    mkdirSync(dir, { recursive: true });
    const today = dateInZone(new Date(), TZ);
    writeFileSync(join(dir, backupFileName(today)), 'existing');
    let called = 0;
    const stop = startBackupSchedule(
      { db: testDb(), config: { backupDir: dir, timeZone: TZ } },
      // A clock fixed after 03:30 on the real today: the slot counts as covered by the existing file.
      { now: () => new Date(`${today}T12:00:00Z`), intervalMs: 5, onResult: () => { called++; } },
    );
    await new Promise((r) => setTimeout(r, 40));
    stop();
    assert.equal(called, 0);
    assert.equal(existsSync(join(dir, backupFileName(today))), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('formatCentsNl and csvField', () => {
  assert.equal(formatCentsNl(-1234567), '-12345,67');
  assert.equal(formatCentsNl(5), '0,05');
  assert.equal(formatCentsNl(-5), '-0,05');
  assert.equal(formatCentsNl(0), '0,00');
  assert.equal(formatCentsNl(null), '');
  assert.equal(csvField('a;b'), '"a;b"');
  assert.equal(csvField('zei "hoi"'), '"zei ""hoi"""');
  assert.equal(csvField('regel 1\nregel 2'), '"regel 1\nregel 2"');
  assert.equal(csvField('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvField('-12,50', false), '-12,50');
  assert.equal(csvField('-korting'), "'-korting");
});

test('exportTransactionsCsv: BOM, Dutch header, semicolons, comma decimals, oldest first', () => {
  const db = testDb();
  const acc = addAccount(db, { name: 'Rabo Betaalrekening', iban: 'NL91ABNA0417164300' });
  const card = addAccount(db, { name: 'Creditcard', type: 'credit_card', cardLast4: '1234' });
  const cat = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
  addTx(db, { accountId: acc, date: '2026-11-03', cents: -4512, description: 'Albert Heijn 1234; Utrecht', counterpartyName: 'Albert Heijn', categoryId: cat });
  addTx(db, { accountId: acc, date: '2026-11-01', cents: 250000, description: 'Salaris november', counterpartyName: 'Voorbeeld BV', counterpartyIban: 'NL02RABO0300065264' });
  addTx(db, { accountId: card, date: '2026-11-02', cents: -1999, description: '=cmd', isTransfer: true, status: 'pending' });
  run(db, "UPDATE transactions SET notes = 'met \"aanhalingstekens\"' WHERE amount_cents = -4512");

  const csv = exportTransactionsCsv(db);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.at(-1), ''); // trailing CRLF
  const header = lines[0].split(';');
  assert.equal(header[0], 'Datum');
  assert.ok(header.includes('Bedrag'));
  assert.ok(header.includes('Categorie'));
  const col = (name: string) => header.indexOf(name);

  const rows = lines.slice(1, -1);
  assert.equal(rows.length, 3);
  assert.ok(rows[0].startsWith('2026-11-01;'));
  assert.ok(rows[1].startsWith('2026-11-02;'));
  assert.ok(rows[2].startsWith('2026-11-03;'));

  const salary = rows[0].split(';');
  assert.equal(salary[col('Bedrag')], '2500,00');
  assert.equal(salary[col('Rekeningnummer')], 'NL91ABNA0417164300');
  assert.equal(salary[col('Tegenrekening')], 'NL02RABO0300065264');
  assert.equal(salary[col('Eigen overboeking')], 'nee');
  assert.equal(salary[col('Status')], 'Geboekt');

  const cardRow = rows[1].split(';');
  assert.equal(cardRow[col('Bedrag')], '-19,99');
  assert.equal(cardRow[col('Rekeningnummer')], '**** 1234');
  assert.equal(cardRow[col('Omschrijving')], "'=cmd");
  assert.equal(cardRow[col('Eigen overboeking')], 'ja');
  assert.equal(cardRow[col('Status')], 'In behandeling');

  // The description contains a semicolon, so it is quoted; the notes contain quotes.
  assert.ok(rows[2].includes('"Albert Heijn 1234; Utrecht"'));
  assert.ok(rows[2].includes('Boodschappen;Dagelijks'));
  assert.ok(rows[2].includes('"met ""aanhalingstekens"""'));
});

test('exportTransactionsCsv on an empty database is just the header', () => {
  const csv = exportTransactionsCsv(testDb());
  assert.equal(csv.slice(1).split('\r\n').filter(Boolean).length, 1);
});
