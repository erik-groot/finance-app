// The stored allocation settings, the cached market weights and their HTTP API (real app, in-memory database,
// a fake marketcaps.site). Fixtures are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { getSetting, setSetting } from '../../server/db/db.ts';
import {
  allocationInUse, getAllocation, KNOWN_FUND_SEGMENTS, MANUAL_MAX_AGE_MS, refreshMarketWeights, SCHEDULED_MAX_AGE_MS, updateAllocation,
} from '../../server/investments/allocation.ts';
import { upsertPosition } from '../../server/investments/positions.ts';
import { startScheduler } from '../../server/bank/scheduler.ts';
import type { AllocationResponse } from '../../shared/types.ts';
import { addAccount, testDb } from '../helpers.ts';

const config = loadConfig({
  DATA_DIR: '/nonexistent-test-dir', TZ: 'Europe/Amsterdam', PUBLIC_URL: '', ALLOWED_LOGINS: '', ENABLE_BANKING_APP_ID: '', ENABLE_BANKING_KEY_PATH: '', DEV_NO_AUTH: '1',
});

const KNOWN_WORLD = 'NL0013654742';
const KNOWN_SMALL = 'NL0013552078';
const OTHER = 'IE00B4L5Y983';

/** A page in the shape the parser expects, with the given world capitalisation for the screened funds. */
const sitePage = (ntWorld = '76,000,000.00') => `<div id="portfolio-msci"><table>
<tr><th>Index</th><th>Market cap</th></tr>
<tr><td>MSCI World</td><td>80,000,000.00</td></tr><tr><td>MSCI World Small Cap</td><td>10,000,000.00</td></tr><tr><td>MSCI Emerging Markets</td><td>10,000,000.00</td></tr>
</table></div><div id="portfolio-nt"><table>
<tr><th>Fund</th><th>ESG exclusions</th><th>Adjusted market cap</th></tr>
<tr><td>Northern Trust World Screened Equity</td><td>5.0 %</td><td>${ntWorld}</td></tr>
<tr><td>Northern Trust World Small Cap Low Carbon Equity</td><td>20.0 %</td><td>8,000,000.00</td></tr>
<tr><td>Northern Trust Emerging Markets Screened Equity</td><td>5.0 %</td><td>9,500,000.00</td></tr>
</table></div><div id="indices"><table>
<tr><th>Index</th><th>Market cap</th><th>Last updated</th></tr>
<tr><td>World</td><td>1</td><td>NOV 30, 2026</td></tr><tr><td>World Small Cap</td><td>1</td><td>NOV 30, 2026</td></tr><tr><td>Emerging Markets</td><td>1</td><td>NOV 30, 2026</td></tr>
</table></div>`;

function fakeSite() {
  const state = { calls: 0, respond: (): Response => new Response(sitePage()) };
  const fetchImpl = (async () => { state.calls++; return state.respond(); }) as unknown as typeof fetch;
  return { state, fetchImpl };
}

test('the built-in list covers every share class once per segment pair', () => {
  const counts = Object.values(KNOWN_FUND_SEGMENTS).reduce<Record<string, number>>((acc, s) => ({ ...acc, [s]: (acc[s] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { world: 2, emerging_markets: 2, world_small_cap: 2 });
  assert.ok(Object.keys(KNOWN_FUND_SEGMENTS).every((isin) => /^NL\d{10}$/.test(isin)));
});

test('defaults, known funds and the user\'s own choices', () => {
  const db = testDb();
  const acc = addAccount(db, { name: 'Beleggen', type: 'investment' });
  assert.deepEqual(getAllocation(db), { config: { mode: 'market', basis: 'nt', manual: null }, market: null, marketError: null, segments: {} });
  assert.equal(allocationInUse(db), false);

  upsertPosition(db, { accountId: acc, isin: KNOWN_WORLD, quantity: 10 });
  upsertPosition(db, { accountId: acc, isin: OTHER, quantity: 5 });
  assert.deepEqual(getAllocation(db).segments, { [KNOWN_WORLD]: 'world' }, 'a known fund needs no setup');
  assert.equal(allocationInUse(db), true);

  let a = updateAllocation(db, { basis: 'msci', segments: { [OTHER]: 'emerging_markets', [KNOWN_WORLD]: null } });
  assert.equal(a.config.basis, 'msci');
  assert.deepEqual(a.segments, { [OTHER]: 'emerging_markets' }, 'a known fund can be left out');

  a = updateAllocation(db, { segments: { [KNOWN_WORLD]: 'world', [OTHER]: null } });
  assert.deepEqual(a.segments, { [KNOWN_WORLD]: 'world' });
  assert.deepEqual(JSON.parse(getSetting(db, 'investment_allocation')!).segments, {}, 'only what differs from the built-in list is stored');
  assert.equal(a.config.basis, 'msci', 'a patch leaves the other settings alone');

  assert.throws(() => updateAllocation(db, { mode: 'manual' }), /eigen percentages/);
  a = updateAllocation(db, { mode: 'manual', manual: { world: 70, emerging_markets: 20, world_small_cap: 10 } });
  assert.deepEqual(a.config, { mode: 'manual', basis: 'msci', manual: { world: 70, emerging_markets: 20, world_small_cap: 10 } });
  a = updateAllocation(db, { mode: 'market' });
  assert.equal(a.config.mode, 'market');
  assert.deepEqual(a.config.manual, { world: 70, emerging_markets: 20, world_small_cap: 10 }, 'own percentages are kept for later');
});

test('damaged stored settings fall back to the defaults', () => {
  const db = testDb();
  setSetting(db, 'investment_allocation', '{"mode":"manual","basis":"x","manual":{"world":"80"},"segments":{"nope":"world","NL0013654742":"moon"}}');
  setSetting(db, 'market_weights', '{"weights":{"fetchedAt":"2026-12-01T00:00:00Z","sourceUrl":"x","caps":{"nt":{"world":1}}},"error":5,"checkedAt":"gisteren"}');
  assert.deepEqual(getAllocation(db), { config: { mode: 'market', basis: 'nt', manual: null }, market: null, marketError: null, segments: {} });
  setSetting(db, 'investment_allocation', 'not json');
  setSetting(db, 'market_weights', '[]');
  assert.equal(getAllocation(db).config.mode, 'market');
});

test('refreshMarketWeights caches the weights, throttles checks and keeps the old weights when a fetch fails', async () => {
  const db = testDb();
  const { state, fetchImpl } = fakeSite();
  let now = new Date('2026-12-01T17:30:00Z');
  const ctx = { db, config, fetchImpl, now: () => now };

  assert.deepEqual(await refreshMarketWeights(ctx, { maxAgeMs: SCHEDULED_MAX_AGE_MS }), { fetched: true, error: null });
  const first = getAllocation(db).market!;
  assert.equal(first.fetchedAt, '2026-12-01T17:30:00.000Z');
  assert.equal(first.dataDate, '2026-11-30');
  assert.deepEqual(first.caps.nt, { world: 76_000_000, emerging_markets: 9_500_000, world_small_cap: 8_000_000 });
  assert.deepEqual(first.caps.msci, { world: 80_000_000, emerging_markets: 10_000_000, world_small_cap: 10_000_000 });

  // Within the maximum age nothing is fetched.
  now = new Date('2026-12-02T10:00:00Z');
  assert.deepEqual(await refreshMarketWeights(ctx, { maxAgeMs: SCHEDULED_MAX_AGE_MS }), { fetched: false, error: null });
  assert.equal(state.calls, 1);

  // The next day the site is down: the previous weights stay, with the reason.
  now = new Date('2026-12-02T17:30:00Z');
  state.respond = () => new Response('down', { status: 502 });
  const failed = await refreshMarketWeights(ctx, { maxAgeMs: SCHEDULED_MAX_AGE_MS });
  assert.equal(failed.fetched, false);
  assert.match(failed.error!, /foutcode 502/);
  assert.equal(state.calls, 2);
  assert.deepEqual(getAllocation(db).market, first);
  assert.match(getAllocation(db).marketError!, /foutcode 502/);

  // A failed check counts for the throttle too; asking by hand a minute later tries again.
  now = new Date('2026-12-02T17:30:30Z');
  await refreshMarketWeights(ctx, { maxAgeMs: MANUAL_MAX_AGE_MS });
  assert.equal(state.calls, 2);
  now = new Date('2026-12-02T17:32:00Z');
  state.respond = () => new Response(sitePage('77,000,000.00'));
  assert.deepEqual(await refreshMarketWeights(ctx, { maxAgeMs: MANUAL_MAX_AGE_MS }), { fetched: true, error: null });
  assert.equal(getAllocation(db).market!.caps.nt.world, 77_000_000);
  assert.equal(getAllocation(db).marketError, null);

  // A changed page layout never replaces good weights.
  now = new Date('2026-12-03T17:32:00Z');
  state.respond = () => new Response('<html>nieuw</html>');
  assert.match((await refreshMarketWeights(ctx)).error!, /anders dan verwacht/);
  assert.equal(getAllocation(db).market!.caps.nt.world, 77_000_000);
});

test('scheduler: the weights follow the price refresh, only when a held fund uses them', async () => {
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const db = testDb();
  const acc = addAccount(db, { name: 'Beleggen', type: 'investment' });
  const { state, fetchImpl } = fakeSite();
  let now = new Date('2026-12-01T17:29:00Z'); // Tuesday 18:29 local
  const timers: Array<() => void> = [];
  const stop = startScheduler({ db, config, fetchImpl }, {
    now: () => now, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {}, runSync: async () => {}, runPrices: async () => {},
  });
  now = new Date('2026-12-01T17:30:00Z');
  timers.at(-1)!();
  await flush();
  assert.equal(state.calls, 0, 'no fund with a segment: the site is not asked');

  upsertPosition(db, { accountId: acc, isin: KNOWN_SMALL, quantity: 3 });
  now = new Date('2026-12-02T17:30:00Z');
  timers.at(-1)!();
  await flush();
  assert.equal(state.calls, 1);
  assert.equal(getAllocation(db).market!.dataDate, '2026-11-30');
  stop();
});

test('API: first use fetches the weights once; settings are validated', async () => {
  const db = testDb();
  const { state, fetchImpl } = fakeSite();
  const { server } = createApp({ db, config, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, json?: unknown) => {
    const res = await fetch(base + path, { method, headers: json === undefined ? {} : { 'Content-Type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, body: (await res.json()) as AllocationResponse & { error?: string } };
  };
  try {
    let r = await call('GET', '/api/investments/allocation');
    assert.equal(r.status, 200);
    assert.equal(r.body.market, null);
    assert.equal(state.calls, 0, 'nothing to weigh yet: no request to the site');

    const acc = addAccount(db, { name: 'Beleggen', type: 'investment' });
    upsertPosition(db, { accountId: acc, isin: KNOWN_WORLD, quantity: 10 });
    upsertPosition(db, { accountId: acc, isin: OTHER, quantity: 5 });
    r = await call('GET', '/api/investments/allocation');
    assert.equal(state.calls, 1);
    assert.equal(r.body.market!.caps.nt.world, 76_000_000);
    assert.deepEqual(r.body.segments, { [KNOWN_WORLD]: 'world' });
    await call('GET', '/api/investments/allocation');
    assert.equal(state.calls, 1, 'later views use the cache');

    r = await call('PATCH', '/api/investments/allocation', { basis: 'msci', segments: { [OTHER.toLowerCase()]: 'world_small_cap' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.config.basis, 'msci');
    assert.deepEqual(r.body.segments, { [OTHER]: 'world_small_cap', [KNOWN_WORLD]: 'world' });

    r = await call('PATCH', '/api/investments/allocation', { mode: 'manual', manual: { world: 75, emerging_markets: 15, world_small_cap: 10 } });
    assert.deepEqual(r.body.config, { mode: 'manual', basis: 'msci', manual: { world: 75, emerging_markets: 15, world_small_cap: 10 } });

    for (const bad of [
      { mode: 'auto' },
      { basis: 'ftse' },
      { manual: { world: 80, emerging_markets: 20 } },
      { manual: { world: 0, emerging_markets: 0, world_small_cap: 0 } },
      { manual: { world: 101, emerging_markets: 0, world_small_cap: 0 } },
      { segments: { NL0010273215: 'world' } },          // valid ISIN, unknown security
      { segments: { [OTHER]: 'moon' } },
      { segments: ['world'] },
    ]) {
      const res = await call('PATCH', '/api/investments/allocation', bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.ok(res.body.error);
    }
    assert.equal((await call('GET', '/api/investments/allocation')).body.config.mode, 'manual', 'rejected patches change nothing');

    // A manual refresh right after the first fetch is throttled; the answer is still the current state.
    r = await call('POST', '/api/investments/allocation/refresh');
    assert.equal(r.status, 200);
    assert.equal(state.calls, 1);
    assert.equal(r.body.market!.caps.msci.world, 80_000_000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
