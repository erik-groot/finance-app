// Allocation of an investment account over market segments, and buying back to the target without selling.
// Pure functions: the web app builds the Verdeling section with them, the tests pin the math.
// Weights are fractions (0..1), amounts are integer cents.
import type { AllocationConfig, MarketSegment, MarketWeights, Position } from './types.ts';

/** Display order: the large developed-markets fund first. */
export const MARKET_SEGMENTS: readonly MarketSegment[] = ['world', 'emerging_markets', 'world_small_cap'];

export function isMarketSegment(v: unknown): v is MarketSegment {
  return typeof v === 'string' && (MARKET_SEGMENTS as readonly string[]).includes(v);
}

export type SegmentWeights = Partial<Record<MarketSegment, number>>;

/**
 * Target weight of each held segment, summing to 1: its market capitalisation (or the user's own percentage)
 * divided by the total of the segments that are held. So with only two of the three funds the two are weighed
 * against each other. Null when the weights are not known yet (nothing fetched, or no usable own percentages).
 */
export function targetWeights(config: AllocationConfig, market: MarketWeights | null, held: readonly MarketSegment[]): SegmentWeights | null {
  const source = config.mode === 'manual' ? config.manual : market?.caps[config.basis];
  if (!source || held.length === 0) return null;
  let sum = 0;
  for (const s of held) {
    const v = source[s];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
    sum += v;
  }
  if (!(sum > 0)) return null;
  const out: SegmentWeights = {};
  for (const s of held) out[s] = source[s] / sum;
  return out;
}

export interface AllocationSlice {
  segment: MarketSegment;
  positions: Position[];
  valueCents: number;
  /** Share of the allocated total now (0 when nothing has a value yet). */
  weight: number;
  /** Target share; null while no target is known. */
  target: number | null;
}

export interface Allocation {
  slices: AllocationSlice[];
  totalCents: number;
  /** A position in a segment has no price yet, so its value is missing from the weights. */
  missingPrice: boolean;
  /** Positions that belong to no segment (left out of the allocation). */
  unassigned: Position[];
}

/**
 * Group the positions by segment. A position with quantity 0 still claims its segment: that is how a fund you
 * want to start buying gets a target.
 */
export function buildAllocation(
  positions: readonly Position[],
  segments: Readonly<Record<string, MarketSegment>>,
  config: AllocationConfig,
  market: MarketWeights | null,
): Allocation {
  const bySegment = new Map<MarketSegment, Position[]>();
  const unassigned: Position[] = [];
  for (const p of positions) {
    const s = segments[p.isin];
    if (!s) { unassigned.push(p); continue; }
    const list = bySegment.get(s);
    if (list) list.push(p);
    else bySegment.set(s, [p]);
  }
  const held = MARKET_SEGMENTS.filter((s) => bySegment.has(s));
  const targets = targetWeights(config, market, held);
  let missingPrice = false;
  const values = held.map((s) => bySegment.get(s)!.reduce((sum, p) => {
    if (p.valueCents === null && p.quantity > 0) missingPrice = true;
    return sum + (p.valueCents ?? 0);
  }, 0));
  const totalCents = values.reduce((a, b) => a + b, 0);
  const slices = held.map((segment, i): AllocationSlice => ({
    segment,
    positions: bySegment.get(segment)!,
    valueCents: values[i],
    weight: totalCents > 0 ? values[i] / totalCents : 0,
    target: targets ? targets[segment] ?? null : null,
  }));
  return { slices, totalCents, missingPrice, unassigned };
}

/**
 * Split a purchase over the slices so the result is as close to the targets as buying alone allows.
 * The fund that lags its target most is filled first, until it is as far along as the next one, and so on
 * ("water-filling" on value ÷ target); overweight funds get nothing. With enough money every fund lands exactly
 * on target. Returns whole cents per slice that add up to the amount.
 */
export function planBuys(valuesCents: readonly number[], targets: readonly number[], amountCents: number): number[] {
  const out = valuesCents.map(() => 0);
  const amount = Number.isFinite(amountCents) ? Math.max(0, Math.floor(amountCents)) : 0;
  const order = valuesCents.map((_, i) => i).filter((i) => targets[i] > 0);
  if (amount === 0 || order.length === 0) return out;
  const ratio = (i: number) => valuesCents[i] / targets[i];
  order.sort((a, b) => ratio(a) - ratio(b));

  // Buy the first k+1 funds up to a common level: fund i ends at targets[i] × level.
  let sumValues = 0;
  let sumTargets = 0;
  let level = 0;
  let k = 0;
  for (; k < order.length; k++) {
    sumValues += valuesCents[order[k]];
    sumTargets += targets[order[k]];
    level = (amount + sumValues) / sumTargets;
    if (k === order.length - 1 || level <= ratio(order[k + 1])) break;
  }
  const bought = order.slice(0, k + 1);
  const exact = bought.map((i) => Math.max(0, targets[i] * level - valuesCents[i]));

  // Whole cents: round down, then hand the leftover cents to the largest remainders.
  const cents = exact.map((x) => Math.floor(x + 1e-7));
  let left = amount - cents.reduce((a, b) => a + b, 0);
  const byRemainder = exact.map((x, j) => ({ j, rest: x - cents[j] })).sort((a, b) => b.rest - a.rest);
  for (let n = 0; left > 0; n++, left--) cents[byRemainder[n % byRemainder.length].j]++;
  bought.forEach((i, j) => { out[i] = cents[j]; });
  return out;
}

/**
 * The smallest purchase that puts every fund exactly on its target without selling: the portfolio has to grow
 * until the most overweight fund is back at its target share. Null when that can never happen (a held fund
 * with a target of 0) or when there is no target.
 */
export function fullRebalanceCents(valuesCents: readonly number[], targets: readonly number[]): number | null {
  if (valuesCents.length === 0) return null;
  let total = 0;
  for (let i = 0; i < valuesCents.length; i++) {
    if (!(targets[i] > 0)) {
      if (valuesCents[i] > 0 || !(targets[i] === 0)) return null;
      continue;
    }
    total = Math.max(total, valuesCents[i] / targets[i]);
  }
  const current = valuesCents.reduce((a, b) => a + b, 0);
  return Math.max(0, Math.ceil(total - current - 1e-7));
}

/**
 * How far a weight is from its target in percentage points (negative = below target). Both are first rounded to
 * one decimal, as they are shown, so the difference always matches the two numbers on screen.
 */
export function deviationPoints(weight: number, target: number): number {
  return (Math.round(weight * 1000) - Math.round(target * 1000)) / 10;
}

export interface BuyPlanRow {
  slice: AllocationSlice;
  buyCents: number;
  /** Share of the new total after the purchase. */
  weightAfter: number;
}

/** The buy plan per slice for an amount; null while no target is known. */
export function buyPlan(allocation: Allocation, amountCents: number): BuyPlanRow[] | null {
  const { slices } = allocation;
  if (slices.length === 0 || slices.some((s) => s.target === null)) return null;
  const values = slices.map((s) => s.valueCents);
  const buys = planBuys(values, slices.map((s) => s.target!), amountCents);
  const totalAfter = allocation.totalCents + buys.reduce((a, b) => a + b, 0);
  return slices.map((slice, i) => ({
    slice,
    buyCents: buys[i],
    weightAfter: totalAfter > 0 ? (values[i] + buys[i]) / totalAfter : 0,
  }));
}
