import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startScheduler } from '../../server/bank/scheduler.ts';
import { testDb } from '../helpers.ts';
import { testConfig } from './fake-eb.ts';

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

test('scheduler fires the sync at local slot times and the price refresh at 18:30 on weekdays', async () => {
  const db = testDb();
  const config = testConfig();
  let now = new Date('2026-12-01T06:14:00Z'); // Tuesday 07:14 local
  const timers: Array<{ fn: () => void; ms: number; id: number }> = [];
  const cleared: unknown[] = [];
  let syncs = 0;
  let prices = 0;
  let failNextSync = false;
  const stop = startScheduler({ db, config }, {
    now: () => now,
    setTimer: (fn, ms) => { const id = timers.length + 1; timers.push({ fn, ms, id }); return id; },
    clearTimer: (h) => { cleared.push(h); },
    runSync: async () => { syncs++; if (failNextSync) { failNextSync = false; throw new Error('boom'); } },
    runPrices: async () => { prices++; },
  });

  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60_000, 'first slot is 07:15');

  now = new Date('2026-12-01T06:15:00Z');
  timers[0].fn();
  await flush();
  assert.equal(syncs, 1);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 3_600_000, 'next wake-up capped at an hour (13:15 is six hours away)');

  // An hour later nothing is due; the scheduler just re-arms.
  now = new Date('2026-12-01T07:15:00Z');
  timers[1].fn();
  await flush();
  assert.equal(syncs, 1);
  assert.equal(prices, 0);

  // Woken late (machine slept): the missed 13:15 sync and the 18:30 price refresh each run once.
  now = new Date('2026-12-01T17:31:00Z');
  failNextSync = true;
  timers.at(-1)!.fn();
  await flush();
  assert.equal(syncs, 2);
  assert.equal(prices, 1, 'a failing sync does not stop the price refresh');
  assert.equal(timers.at(-1)!.ms, 1_000 * 60 * 44, 'next is the 19:15 sync');

  stop();
  assert.deepEqual(cleared, [timers.at(-1)!.id]);
  timers.at(-1)!.fn();
  await flush();
  assert.equal(syncs, 2, 'nothing runs after stop');
});

test('default jobs are quiet no-ops without configuration, connections or positions', async () => {
  const db = testDb();
  const config = testConfig({ ENABLE_BANKING_APP_ID: '' });
  let now = new Date('2026-12-01T17:29:59Z');
  const armed: Array<{ fn: () => void; ms: number }> = [];
  const stop = startScheduler({ db, config }, { now: () => now, setTimer: (fn, ms) => { armed.push({ fn, ms }); return armed.length; }, clearTimer: () => {} });
  assert.equal(armed[0].ms, 1000, 'price refresh due in one second (minimum delay)');
  now = new Date('2026-12-01T18:15:00Z'); // both the 18:30 refresh and the 19:15 sync are due
  armed[0].fn();
  await flush();
  assert.equal(armed.length, 2, 're-armed after running the (empty) jobs');
  stop();
});
