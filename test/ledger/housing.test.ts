import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../../server/db/db.ts';
import { createAccount, listAccountSummaries, updateAccount } from '../../server/ledger/accounts.ts';
import { netWorthSeries } from '../../server/ledger/networth.ts';
import { dashboard } from '../../server/ledger/reports.ts';
import { readSettings, SETTINGS_KEY } from '../../server/ledger/settings.ts';
import { addAccount, addSnapshot, testDb } from '../helpers.ts';

function setIncludeHousing(db: ReturnType<typeof testDb>, on: boolean): void {
  setSetting(db, SETTINGS_KEY, JSON.stringify({ ...readSettings(db), includeHousing: on }));
}

function fixture() {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const house = addAccount(db, { name: 'Woning', type: 'other', isHousing: true });
  const mortgage = addAccount(db, { name: 'Hypotheekdeel 1', type: 'loan', isHousing: true });
  const car = addAccount(db, { name: 'Autolening', type: 'loan' });
  addSnapshot(db, checking, '2026-10-31', 500_000, 'bank');
  addSnapshot(db, house, '2026-01-01', 40_000_000, 'manual');
  addSnapshot(db, mortgage, '2026-01-01', -30_000_000, 'manual');
  addSnapshot(db, car, '2026-01-01', -1_000_000, 'manual');
  return { db, checking, house, mortgage, car };
}

test('woning/hypotheek accounts count by default and drop out together when the switch is off', () => {
  const { db, checking, house, mortgage, car } = fixture();
  assert.equal(readSettings(db).includeHousing, true);

  let r = netWorthSeries(db, '2026-11-30', '2026-11-30', 'day');
  assert.deepEqual(r.accounts.map((a) => a.id), [checking, house, mortgage, car]);
  assert.equal(r.points[0].totalCents, 500_000 + 40_000_000 - 30_000_000 - 1_000_000);

  setIncludeHousing(db, false);
  r = netWorthSeries(db, '2026-11-30', '2026-11-30', 'day');
  assert.deepEqual(r.accounts.map((a) => a.id), [checking, car]);
  assert.equal(r.points[0].totalCents, 500_000 - 1_000_000);
  assert.deepEqual(r.points[0].byType, { checking: 500_000, loan: -1_000_000 });

  const d = dashboard(db, '2026-11-30');
  assert.equal(d.netWorth.totalCents, -500_000);
  // The first data point of what is left (the car loan from 1 January), not the house.
  assert.equal(d.netWorth.firstDataDate, '2026-01-01');

  const counts = Object.fromEntries(listAccountSummaries(db, '2026-11-30').map((a) => [a.id, a.countsInNetWorth]));
  assert.deepEqual(counts, { [checking]: true, [house]: false, [mortgage]: false, [car]: true });
});

test('firstDataDate ignores woning/hypotheek history while they are switched off', () => {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const house = addAccount(db, { name: 'Woning', type: 'other', isHousing: true });
  addSnapshot(db, house, '2018-01-01', 30_000_000, 'manual');
  addSnapshot(db, checking, '2026-06-30', 100_000, 'bank');
  assert.equal(dashboard(db, '2026-11-30').netWorth.firstDataDate, '2018-01-01');
  setIncludeHousing(db, false);
  assert.equal(dashboard(db, '2026-11-30').netWorth.firstDataDate, '2026-06-30');
});

test('isHousing is set on create and update, and "niet in vermogen" still wins', () => {
  const db = testDb();
  const a = createAccount(db, { name: 'Bouwdepot', type: 'other', isHousing: true });
  assert.equal(a.isHousing, true);
  assert.equal(createAccount(db, { name: 'Overig', type: 'other' }).isHousing, false);
  const b = updateAccount(db, a.id, { isHousing: false, includeInNetWorth: false });
  assert.equal(b.isHousing, false);
  assert.throws(() => updateAccount(db, a.id, { isHousing: 'ja' as unknown as boolean }), /woning of hypotheek/);
  const summary = listAccountSummaries(db, '2026-11-30').find((x) => x.id === a.id)!;
  assert.equal(summary.countsInNetWorth, false);
});
