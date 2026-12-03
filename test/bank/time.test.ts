import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRunAt, slotsRemainingToday, zonedTimeToUtc } from '../../server/bank/time.ts';

const AMS = 'Europe/Amsterdam';
const TIMES = ['07:15', '13:15', '19:15'];
const iso = (d: Date | null) => d?.toISOString() ?? null;

test('local wall-clock times map to the right instant on both sides of a DST change', () => {
  // Spring forward: Sunday 28 March 2027, 02:00 CET -> 03:00 CEST.
  assert.equal(iso(zonedTimeToUtc('2027-03-27', '07:15', AMS)), '2027-03-27T06:15:00.000Z');
  assert.equal(iso(zonedTimeToUtc('2027-03-28', '07:15', AMS)), '2027-03-28T05:15:00.000Z');
  // Fall back: Sunday 25 October 2026, 03:00 CEST -> 02:00 CET.
  assert.equal(iso(zonedTimeToUtc('2026-10-24', '19:15', AMS)), '2026-10-24T17:15:00.000Z');
  assert.equal(iso(zonedTimeToUtc('2026-10-25', '07:15', AMS)), '2026-10-25T06:15:00.000Z');
  // A time inside the spring-forward gap moves forward by the gap; an ambiguous time takes the later one.
  assert.equal(iso(zonedTimeToUtc('2027-03-28', '02:30', AMS)), '2027-03-28T01:30:00.000Z');
  assert.equal(iso(zonedTimeToUtc('2026-10-25', '02:30', AMS)), '2026-10-25T01:30:00.000Z');
});

test('next sync run crosses the DST change at local time', () => {
  // Saturday 27 March 2027 20:00 CET -> Sunday 07:15 CEST.
  assert.equal(iso(nextRunAt(TIMES, AMS, new Date('2027-03-27T19:00:00Z'))), '2027-03-28T05:15:00.000Z');
  // Sunday 13:15 CEST is 11:15 UTC.
  assert.equal(iso(nextRunAt(TIMES, AMS, new Date('2027-03-28T05:15:00Z'))), '2027-03-28T11:15:00.000Z');
  // Saturday 24 October 2026 20:00 CEST -> Sunday 07:15 CET.
  assert.equal(iso(nextRunAt(TIMES, AMS, new Date('2026-10-24T18:00:00Z'))), '2026-10-25T06:15:00.000Z');
  // Late on a December evening -> tomorrow morning.
  assert.equal(iso(nextRunAt(TIMES, AMS, new Date('2026-12-01T22:00:00Z'))), '2026-12-02T06:15:00.000Z');
  assert.equal(nextRunAt([], AMS, new Date()), null);
});

test('weekday-only schedule skips the weekend; remaining slots today', () => {
  // Friday 4 December 2026 19:00 local -> Monday 7 December 18:30 local.
  assert.equal(iso(nextRunAt(['18:30'], AMS, new Date('2026-12-04T18:00:00Z'), { weekdaysOnly: true })), '2026-12-07T17:30:00.000Z');
  assert.equal(iso(nextRunAt(['18:30'], AMS, new Date('2026-12-04T10:00:00Z'), { weekdaysOnly: true })), '2026-12-04T17:30:00.000Z');
  assert.equal(slotsRemainingToday(TIMES, AMS, new Date('2026-12-01T06:00:00Z')), 3); // 07:00 local
  assert.equal(slotsRemainingToday(TIMES, AMS, new Date('2026-12-01T06:15:00Z')), 2); // exactly 07:15
  assert.equal(slotsRemainingToday(TIMES, AMS, new Date('2026-12-01T20:00:00Z')), 0);
});
