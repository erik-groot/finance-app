import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import { dayOfWeek, netWorthSeries, pointDates } from '../../server/ledger/networth.ts';
import { addAccount, addSnapshot, addTx, testDb } from '../helpers.ts';

test('pointDates: days, week ends (Sunday) and month ends, with a partial last period ending on "to"', () => {
  assert.deepEqual(pointDates('2026-11-28', '2026-12-01', 'day'), ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
  assert.equal(dayOfWeek('2026-11-29'), 0); // a Sunday
  // Wed 2026-11-04 .. Tue 2026-12-01
  assert.deepEqual(pointDates('2026-11-04', '2026-12-01', 'week'), ['2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29', '2026-12-01']);
  // Range ending exactly on a Sunday: no duplicate last point.
  assert.deepEqual(pointDates('2026-11-23', '2026-11-29', 'week'), ['2026-11-29']);
  // Range within one week, no Sunday: just "to".
  assert.deepEqual(pointDates('2026-11-24', '2026-11-26', 'week'), ['2026-11-26']);
  assert.deepEqual(pointDates('2026-09-15', '2026-12-01', 'month'), ['2026-09-30', '2026-10-31', '2026-11-30', '2026-12-01']);
  assert.deepEqual(pointDates('2026-01-10', '2026-02-28', 'month'), ['2026-01-31', '2026-02-28']);
  assert.deepEqual(pointDates('2026-02-01', '2026-01-01', 'day'), []);
});

test('netWorthSeries: totals, assets, liabilities, byType and byAccount', () => {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const savings = addAccount(db, { name: 'Spaar', type: 'savings', iban: 'NL02RABO0300065264' });
  const card = addAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '9876' });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '42' });
  const excluded = addAccount(db, { name: 'Gezamenlijk', iban: 'NL91ABNA0417164300', includeInNetWorth: false });

  addSnapshot(db, checking, '2026-10-31', 200_000, 'bank');
  addTx(db, { accountId: checking, date: '2026-11-10', cents: -50_000 });
  addSnapshot(db, savings, '2026-10-31', 1_000_000, 'csv');
  addTx(db, { accountId: card, date: '2026-11-05', cents: -30_000 });
  addSnapshot(db, inv, '2026-11-15', 500_000, 'manual');
  addSnapshot(db, excluded, '2026-10-31', 9_999_999, 'bank');

  const r = netWorthSeries(db, '2026-10-31', '2026-11-30', 'month');
  assert.deepEqual(r.accounts.map((a) => a.id), [checking, savings, card, inv]);
  assert.deepEqual(r.points.map((p) => p.date), ['2026-10-31', '2026-11-30']);

  const [oct, nov] = r.points;
  assert.equal(oct.totalCents, 1_200_000);
  assert.equal(oct.liabilitiesCents, 0);
  assert.deepEqual(oct.byType, { checking: 200_000, savings: 1_000_000, credit_card: 0, investment: 0 });

  assert.equal(nov.assetsCents, 150_000 + 1_000_000 + 500_000);
  assert.equal(nov.liabilitiesCents, -30_000);
  assert.equal(nov.totalCents, nov.assetsCents + nov.liabilitiesCents);
  assert.deepEqual(nov.byType, { checking: 150_000, savings: 1_000_000, credit_card: -30_000, investment: 500_000 });
  assert.deepEqual(nov.byAccount, { [checking]: 150_000, [savings]: 1_000_000, [card]: -30_000, [inv]: 500_000 });
});

test('an overdrawn checking account counts as a liability', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: 'NL00RABO0123456789' });
  addTx(db, { accountId: checking, date: '2026-11-01', cents: -12_345 });
  const [p] = netWorthSeries(db, '2026-11-01', '2026-11-01', 'day').points;
  assert.equal(p.assetsCents, 0);
  assert.equal(p.liabilitiesCents, -12_345);
  assert.equal(p.totalCents, -12_345);
});

test('archived accounts: kept while they hold money in the range, dropped when always empty', () => {
  const db = testDb();
  const active = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const closed = addAccount(db, { name: 'Oude spaar', type: 'savings', iban: 'NL02RABO0300065264' });
  addSnapshot(db, active, '2026-01-01', 10_000, 'bank');
  addSnapshot(db, closed, '2026-01-01', 50_000, 'csv');
  addTx(db, { accountId: closed, date: '2026-06-01', cents: -50_000 }); // emptied, then archived
  run(db, 'UPDATE accounts SET is_archived = 1 WHERE id = ?', closed);

  const history = netWorthSeries(db, '2026-01-01', '2026-12-01', 'month');
  assert.ok(history.accounts.some((a) => a.id === closed));
  assert.equal(history.points[0].totalCents, 60_000);
  assert.equal(history.points.at(-1)!.totalCents, 10_000);

  const recent = netWorthSeries(db, '2026-07-01', '2026-12-01', 'week');
  assert.deepEqual(recent.accounts.map((a) => a.id), [active]);
  assert.ok(recent.points.every((p) => p.totalCents === 10_000 && !(String(closed) in p.byAccount)));
});

test('netWorthSeries validates its input with Dutch errors', () => {
  const db = testDb();
  const is400 = (err: unknown) => err instanceof HttpError && err.status === 400;
  assert.throws(() => netWorthSeries(db, '2026-13-01', '2026-12-01', 'day'), is400);
  assert.throws(() => netWorthSeries(db, '2026-12-02', '2026-12-01', 'day'), is400);
  assert.throws(() => netWorthSeries(db, '2026-01-01', '2026-12-01', 'year' as 'day'), is400);
  assert.deepEqual(netWorthSeries(db, '2026-12-01', '2026-12-01', 'day'), {
    accounts: [],
    points: [{ date: '2026-12-01', totalCents: 0, assetsCents: 0, liabilitiesCents: 0, byType: {}, byAccount: {} }],
  });
});
