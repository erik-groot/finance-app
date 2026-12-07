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

  // Each account's own first data point (investment: its first snapshot).
  assert.deepEqual(r.accounts.map((a) => a.firstDate), ['2026-10-31', '2026-10-31', '2026-11-05', '2026-11-15']);

  // The portfolio's first snapshot (15 November) is carried backwards: it is not yet tracked in October, and
  // counting it as 0 there would turn the start of tracking into growth.
  const [oct, nov] = r.points;
  assert.equal(oct.totalCents, 1_700_000);
  assert.equal(oct.liabilitiesCents, 0);
  assert.deepEqual(oct.byType, { checking: 200_000, savings: 1_000_000, credit_card: 0, investment: 500_000 });

  assert.equal(nov.assetsCents, 150_000 + 1_000_000 + 500_000);
  assert.equal(nov.liabilitiesCents, -30_000);
  assert.equal(nov.totalCents, nov.assetsCents + nov.liabilitiesCents);
  assert.deepEqual(nov.byType, { checking: 150_000, savings: 1_000_000, credit_card: -30_000, investment: 500_000 });
  assert.deepEqual(nov.byAccount, { [checking]: 150_000, [savings]: 1_000_000, [card]: -30_000, [inv]: 500_000 });
});

test('an investment account counts at its first snapshot before that snapshot; a 0 snapshot marks a real start', () => {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '42' });
  addSnapshot(db, checking, '2025-06-01', 100_000, 'bank');
  addSnapshot(db, inv, '2026-01-01', 2_000_000, 'manual');
  addSnapshot(db, inv, '2026-01-01', 1_999_999, 'computed'); // same date: manual wins
  addSnapshot(db, inv, '2026-02-01', 2_100_000, 'manual');

  const r = netWorthSeries(db, '2025-12-31', '2026-02-28', 'month');
  assert.deepEqual(r.points.map((p) => p.date), ['2025-12-31', '2026-01-31', '2026-02-28']);
  assert.deepEqual(r.points.map((p) => p.byAccount[String(inv)]), [2_000_000, 2_000_000, 2_100_000]);
  // The change over the period is the portfolio's own growth, not its whole value.
  assert.equal(r.points.at(-1)!.totalCents - r.points[0].totalCents, 100_000);
  assert.equal(r.accounts.find((a) => a.id === inv)!.firstDate, '2026-01-01');

  // A portfolio that really started: a snapshot of 0 on the day before keeps the earlier dates at 0.
  addSnapshot(db, inv, '2025-12-31', 0, 'manual');
  const started = netWorthSeries(db, '2025-11-30', '2026-01-31', 'month');
  assert.deepEqual(started.points.map((p) => p.byAccount[String(inv)]), [0, 0, 2_000_000]);

  // An investment account without snapshots stays at 0 and has no first date.
  const empty = addAccount(db, { name: 'Leeg', type: 'investment', portfolioNumber: '43' });
  const e = netWorthSeries(db, '2026-01-31', '2026-01-31', 'day');
  assert.equal(e.points[0].byAccount[String(empty)], 0);
  assert.equal(e.accounts.find((a) => a.id === empty)!.firstDate, null);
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
