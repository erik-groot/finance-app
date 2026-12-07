// Allocation settings and the cached market weights behind the Verdeling section of an investment account.
// Both live in the settings table as JSON: the user's choices under 'investment_allocation', the weights last
// read from marketcaps.site under 'market_weights' (with the error of the latest failed attempt, so the app
// keeps working on the previous weights and can say why they are old).
import type { AppContext } from '../app.ts';
import { isMarketSegment, MARKET_SEGMENTS } from '../../shared/allocation.ts';
import type { AllocationConfig, AllocationResponse, MarketSegment, MarketWeights } from '../../shared/types.ts';
import { all, get, getSetting, setSetting, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { fetchMarketWeights } from './marketcaps.ts';

const CONFIG_KEY = 'investment_allocation';
const WEIGHTS_KEY = 'market_weights';

/** The scheduled refresh skips a check when the last one is this recent (the source changes once a month). */
export const SCHEDULED_MAX_AGE_MS = 20 * 3_600_000;
/** A refresh the user asks for is not repeated within a minute. */
export const MANUAL_MAX_AGE_MS = 60_000;

/**
 * Funds whose segment is known, so they need no setup: the Northern Trust FGR index funds Dutch banks offer
 * (every share class). Other funds get a segment in the app.
 */
export const KNOWN_FUND_SEGMENTS: Readonly<Record<string, MarketSegment>> = {
  NL0011225305: 'world',            // NT World Screened Equity Index FGR Feeder Fund A
  NL0013654742: 'world',            // NT World Screened Equity Index FGR Feeder Fund I
  NL0011515424: 'emerging_markets', // NT Emerging Markets Screened Equity Index FGR Fund A
  NL0014040289: 'emerging_markets', // NT Emerging Markets Screened Equity Index FGR Fund G
  NL0013552078: 'world_small_cap',  // NT World Small Cap Low Carbon Equity Index FGR Feeder Fund A
  NL0013474307: 'world_small_cap',  // NT World Small Cap ESG Low Carbon Index FGR Fund E
};

/** The user's choice per ISIN; 'none' keeps a known fund out of the allocation. */
type SegmentChoice = MarketSegment | 'none';
interface StoredConfig extends AllocationConfig {
  segments: Record<string, SegmentChoice>;
}
interface StoredWeights {
  weights: MarketWeights | null;
  error: string | null;
  /** When the source was last asked, successfully or not. */
  checkedAt: string | null;
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const DEFAULT_CONFIG: Readonly<AllocationConfig> = { mode: 'market', basis: 'nt', manual: null };

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Own percentages: three finite numbers of 0..100 with a positive sum; anything else is null. */
export function parseManualWeights(v: unknown): Record<MarketSegment, number> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out = {} as Record<MarketSegment, number>;
  let sum = 0;
  for (const s of MARKET_SEGMENTS) {
    const n = o[s];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) return null;
    out[s] = n;
    sum += n;
  }
  return sum > 0 ? out : null;
}

/** Stored choices merged over the defaults; invalid stored values fall back to the default. */
function readStored(db: Db): StoredConfig {
  const out: StoredConfig = { ...DEFAULT_CONFIG, segments: {} };
  const s = parseJson(getSetting(db, CONFIG_KEY));
  if (!s) return out;
  if (s.mode === 'market' || s.mode === 'manual') out.mode = s.mode;
  if (s.basis === 'nt' || s.basis === 'msci') out.basis = s.basis;
  out.manual = parseManualWeights(s.manual);
  if (out.mode === 'manual' && !out.manual) out.mode = 'market';
  if (s.segments && typeof s.segments === 'object' && !Array.isArray(s.segments)) {
    for (const [isin, choice] of Object.entries(s.segments as Record<string, unknown>)) {
      if (ISIN_RE.test(isin) && (choice === 'none' || isMarketSegment(choice))) out.segments[isin] = choice;
    }
  }
  return out;
}

function readWeights(db: Db): StoredWeights {
  const out: StoredWeights = { weights: null, error: null, checkedAt: null };
  const s = parseJson(getSetting(db, WEIGHTS_KEY));
  if (!s) return out;
  if (typeof s.error === 'string') out.error = s.error;
  if (typeof s.checkedAt === 'string' && !Number.isNaN(Date.parse(s.checkedAt))) out.checkedAt = s.checkedAt;
  const w = s.weights as MarketWeights | null | undefined;
  const capsOk = (c: unknown): boolean => !!c && typeof c === 'object' && MARKET_SEGMENTS.every((seg) => {
    const n = (c as Record<string, unknown>)[seg];
    return typeof n === 'number' && Number.isFinite(n) && n > 0;
  });
  if (w && typeof w === 'object' && typeof w.fetchedAt === 'string' && typeof w.sourceUrl === 'string' && w.caps && capsOk(w.caps.nt) && capsOk(w.caps.msci)) {
    out.weights = {
      sourceUrl: w.sourceUrl,
      fetchedAt: w.fetchedAt,
      dataDate: typeof w.dataDate === 'string' ? w.dataDate : null,
      caps: {
        nt: { world: w.caps.nt.world, emerging_markets: w.caps.nt.emerging_markets, world_small_cap: w.caps.nt.world_small_cap },
        msci: { world: w.caps.msci.world, emerging_markets: w.caps.msci.emerging_markets, world_small_cap: w.caps.msci.world_small_cap },
      },
    };
  }
  return out;
}

/** Segment per ISIN of every known security: the user's choice wins over the built-in list. */
function resolveSegments(db: Db, choices: Record<string, SegmentChoice>): Record<string, MarketSegment> {
  const out: Record<string, MarketSegment> = {};
  for (const { isin } of all<{ isin: string }>(db, 'SELECT isin FROM securities ORDER BY isin')) {
    const choice = choices[isin] ?? KNOWN_FUND_SEGMENTS[isin] ?? 'none';
    if (choice !== 'none') out[isin] = choice;
  }
  return out;
}

export function getAllocation(db: Db): AllocationResponse {
  const { segments, ...config } = readStored(db);
  const w = readWeights(db);
  return { config, market: w.weights, marketError: w.error, segments: resolveSegments(db, segments) };
}

export interface AllocationPatch {
  mode?: AllocationConfig['mode'];
  basis?: AllocationConfig['basis'];
  manual?: Record<MarketSegment, number>;
  /** Per ISIN: a segment, or null to leave the fund out. */
  segments?: Record<string, MarketSegment | null>;
}

export function updateAllocation(db: Db, patch: AllocationPatch): AllocationResponse {
  const next = readStored(db);
  if (patch.manual) next.manual = patch.manual;
  if (patch.basis) next.basis = patch.basis;
  if (patch.mode) next.mode = patch.mode;
  if (next.mode === 'manual' && !next.manual) throw new HttpError(400, 'Vul eerst je eigen percentages in');
  for (const [isin, segment] of Object.entries(patch.segments ?? {})) {
    const choice: SegmentChoice = segment ?? 'none';
    // Only what differs from the built-in list is stored.
    if (choice === (KNOWN_FUND_SEGMENTS[isin] ?? 'none')) delete next.segments[isin];
    else next.segments[isin] = choice;
  }
  setSetting(db, CONFIG_KEY, JSON.stringify(next));
  return getAllocation(db);
}

/** True when a position's fund belongs to a segment, i.e. the allocation is in use and needs market weights. */
export function allocationInUse(db: Db): boolean {
  const segments = resolveSegments(db, readStored(db).segments);
  return all<{ isin: string }>(db, 'SELECT DISTINCT s.isin FROM securities s JOIN positions p ON p.security_id = s.id').some((r) => segments[r.isin] !== undefined);
}

/** True when the source was never asked yet (first use after an update). */
export function marketWeightsNeverChecked(db: Db): boolean {
  return readWeights(db).checkedAt === null;
}

/**
 * Read the market weights from the source and cache them, unless the last check (successful or not) is younger
 * than `maxAgeMs`. A failure keeps the previous weights and stores the reason. Never throws.
 */
export async function refreshMarketWeights(
  ctx: AppContext & { fetchImpl?: typeof fetch; now?: () => Date },
  opts: { maxAgeMs?: number } = {},
): Promise<{ fetched: boolean; error: string | null }> {
  const { db } = ctx;
  const now = ctx.now ? ctx.now() : new Date();
  const prev = readWeights(db);
  if (prev.checkedAt && now.getTime() - Date.parse(prev.checkedAt) < (opts.maxAgeMs ?? 0)) return { fetched: false, error: prev.error };
  const checkedAt = now.toISOString();
  try {
    const weights = await fetchMarketWeights(ctx.fetchImpl, now);
    setSetting(db, WEIGHTS_KEY, JSON.stringify({ weights, error: null, checkedAt } satisfies StoredWeights));
    return { fetched: true, error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    setSetting(db, WEIGHTS_KEY, JSON.stringify({ weights: prev.weights, error, checkedAt } satisfies StoredWeights));
    return { fetched: false, error };
  }
}

/** For callers that only need to know whether a security exists (PATCH validation). */
export function securityExists(db: Db, isin: string): boolean {
  return get(db, 'SELECT 1 AS x FROM securities WHERE isin = ?', isin) !== undefined;
}
