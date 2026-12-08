// Timer-based scheduler: bank sync at config.syncTimes (local wall-clock time) and the investment price
// refresh on weekdays at 18:30, followed by the market weights for the allocation (at most once a day, and only
// when a held fund uses them). One timer, re-armed after each tick and at most an hour ahead, so clock
// changes and sleep are picked up. Timer callbacks never throw.
import type { AppContext } from '../app.ts';
import { get } from '../db/db.ts';
import { allocationInUse, refreshMarketWeights, SCHEDULED_MAX_AGE_MS } from '../investments/allocation.ts';
import { refreshPrices } from '../investments/positions.ts';
import { bankConfigured } from './context.ts';
import { syncAll } from './sync.ts';
import { nextRunAt } from './time.ts';

export { nextRunAt, zonedTimeToUtc } from './time.ts';

export const PRICE_REFRESH_TIME = '18:30';
const MAX_DELAY_MS = 60 * 60_000;

export interface SchedulerOptions {
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Job overrides (tests). */
  runSync?: () => Promise<unknown>;
  runPrices?: () => Promise<unknown>;
  runWeights?: () => Promise<unknown>;
}

export function startScheduler(ctx: AppContext, opts: SchedulerOptions = {}): () => void {
  const { db, config } = ctx;
  const now = opts.now ?? (() => new Date());
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  });
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  const syncJob = opts.runSync ?? (async () => {
    if (!bankConfigured(config).configured) return;
    if (!get(db, `SELECT 1 AS x FROM bank_connections WHERE status = 'active' LIMIT 1`)) return;
    const runs = await syncAll(ctx, 'scheduled');
    for (const r of runs) console.log(`[bank] scheduled sync: ${r.status}${r.message ? ` - ${r.message}` : ''}`);
  });
  const priceJob = opts.runPrices ?? (async () => {
    if (!get(db, `SELECT 1 AS x FROM positions p JOIN securities s ON s.id = p.security_id WHERE s.price_source = 'euronext' AND p.quantity > 0 LIMIT 1`)) return;
    const r = await refreshPrices(ctx);
    console.log(`[investments] price refresh: ${r.updated} updated${r.errors.length ? `, ${r.errors.length} problem(s): ${r.errors.join(' | ')}` : ''}`);
  });
  const weightsJob = opts.runWeights ?? (async () => {
    if (!allocationInUse(db)) return;
    const r = await refreshMarketWeights(ctx, { maxAgeMs: SCHEDULED_MAX_AGE_MS });
    if (r.fetched) console.log('[investments] market weights refreshed');
    else if (r.error) console.log(`[investments] market weights not refreshed: ${r.error}`);
  });

  let stopped = false;
  let timer: unknown = null;
  let busy = false;
  let nextSync = nextRunAt(config.syncTimes, config.timeZone, now());
  let nextPrices = nextRunAt([PRICE_REFRESH_TIME], config.timeZone, now(), { weekdaysOnly: true });

  if (!bankConfigured(config).configured) console.log('[bank] Enable Banking not configured: scheduled bank sync is off');

  const runJob = async (name: string, job: () => Promise<unknown>) => {
    try {
      await job();
    } catch (err) {
      console.error(`[scheduler] ${name} failed`, err);
    }
  };

  const arm = () => {
    if (stopped) return;
    const t = now().getTime();
    const due = Math.min(nextSync?.getTime() ?? Infinity, nextPrices?.getTime() ?? Infinity);
    const delay = Number.isFinite(due) ? Math.min(MAX_DELAY_MS, Math.max(1000, due - t)) : MAX_DELAY_MS;
    timer = setTimer(() => { void tick(); }, delay);
  };

  const tick = async () => {
    timer = null;
    if (stopped) return;
    if (busy) { arm(); return; }
    busy = true;
    try {
      const t = now();
      if (nextSync && t.getTime() >= nextSync.getTime()) {
        nextSync = nextRunAt(config.syncTimes, config.timeZone, t);
        await runJob('bank sync', syncJob);
      }
      if (nextPrices && t.getTime() >= nextPrices.getTime()) {
        nextPrices = nextRunAt([PRICE_REFRESH_TIME], config.timeZone, t, { weekdaysOnly: true });
        await runJob('price refresh', priceJob);
        await runJob('market weights', weightsJob);
      }
    } catch (err) {
      console.error('[scheduler] tick failed', err);
    } finally {
      busy = false;
      arm();
    }
  };

  arm();
  return () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}
