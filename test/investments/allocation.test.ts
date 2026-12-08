import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAllocation, buyPlan, deviationPoints, fullRebalanceCents, planBuys, targetWeights } from '../../shared/allocation.ts';
import type { AllocationConfig, MarketSegment, MarketWeights, Position } from '../../shared/types.ts';

// Synthetic capitalisations (round numbers, not real market data).
const market: MarketWeights = {
  sourceUrl: 'https://example.test/',
  fetchedAt: '2026-12-01T17:30:00.000Z',
  dataDate: '2026-11-30',
  caps: {
    nt: { world: 800, emerging_markets: 120, world_small_cap: 80 },
    msci: { world: 800, emerging_markets: 100, world_small_cap: 100 },
  },
};
const followMarket: AllocationConfig = { mode: 'market', basis: 'nt', manual: null };

const WORLD = 'NL0000000010';
const EM = 'NL0000000028';
const SMALL = 'NL0000000036';
const OTHER = 'NL0000000044';
const segments: Record<string, MarketSegment> = { [WORLD]: 'world', [EM]: 'emerging_markets', [SMALL]: 'world_small_cap' };

let nextId = 1;
const pos = (isin: string, valueCents: number | null, quantity = 1): Position => ({
  id: nextId++, accountId: 1, isin, name: `Fonds ${isin.slice(-2)}`, quantity, quoteKind: 'unit', priceSource: 'euronext',
  lastPrice: valueCents === null ? null : valueCents / 100, lastPriceDate: valueCents === null ? null : '2026-11-30', valueCents, asOf: '2026-11-01',
});

const near = (actual: number | null | undefined, expected: number) => assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);

test('target weights: market capitalisation over the held segments, per basis; own percentages are normalised', () => {
  const all: MarketSegment[] = ['world', 'emerging_markets', 'world_small_cap'];
  const nt = targetWeights(followMarket, market, all)!;
  near(nt.world, 0.8); near(nt.emerging_markets, 0.12); near(nt.world_small_cap, 0.08);
  const msci = targetWeights({ ...followMarket, basis: 'msci' }, market, all)!;
  near(msci.emerging_markets, 0.1); near(msci.world_small_cap, 0.1);

  // Two funds: weighed against each other only.
  const two = targetWeights(followMarket, market, ['world', 'emerging_markets'])!;
  near(two.world, 800 / 920); near(two.emerging_markets, 120 / 920);
  assert.equal(two.world_small_cap, undefined);

  const own = targetWeights({ mode: 'manual', basis: 'nt', manual: { world: 70, emerging_markets: 20, world_small_cap: 10 } }, null, ['world', 'emerging_markets'])!;
  near(own.world, 70 / 90); near(own.emerging_markets, 20 / 90);

  assert.equal(targetWeights(followMarket, null, all), null, 'nothing fetched yet');
  assert.equal(targetWeights(followMarket, market, []), null);
  assert.equal(targetWeights({ mode: 'manual', basis: 'nt', manual: null }, market, all), null);
  assert.equal(targetWeights({ mode: 'manual', basis: 'nt', manual: { world: 0, emerging_markets: 0, world_small_cap: 5 } }, market, ['world', 'emerging_markets']), null, 'held segments sum to 0');
});

test('allocation: positions grouped per segment in display order, with current and target weights', () => {
  const positions = [pos(SMALL, 50_000), pos(EM, 100_000), pos(WORLD, 600_000), pos(WORLD, 250_000), pos(OTHER, 999_999)];
  const a = buildAllocation(positions, segments, followMarket, market);
  assert.deepEqual(a.slices.map((s) => s.segment), ['world', 'emerging_markets', 'world_small_cap']);
  assert.equal(a.totalCents, 1_000_000, 'the fund without a segment is left out');
  assert.deepEqual(a.unassigned.map((p) => p.isin), [OTHER]);
  assert.equal(a.slices[0].positions.length, 2, 'two share classes of the same segment count together');
  assert.deepEqual(a.slices.map((s) => s.valueCents), [850_000, 100_000, 50_000]);
  near(a.slices[0].weight, 0.85); near(a.slices[0].target, 0.8);
  near(a.slices[2].weight, 0.05); near(a.slices[2].target, 0.08);
  assert.equal(a.missingPrice, false);
});

test('allocation: no targets before the weights are known; a missing price is flagged; an empty fund keeps its target', () => {
  const noMarket = buildAllocation([pos(WORLD, 100_000), pos(EM, 10_000)], segments, followMarket, null);
  assert.deepEqual(noMarket.slices.map((s) => s.target), [null, null]);
  assert.equal(buyPlan(noMarket, 10_000), null);

  const unpriced = buildAllocation([pos(WORLD, 100_000), pos(EM, null)], segments, followMarket, market);
  assert.equal(unpriced.missingPrice, true);
  assert.equal(unpriced.totalCents, 100_000);

  const starting = buildAllocation([pos(WORLD, 100_000), pos(SMALL, null, 0)], segments, followMarket, market);
  assert.equal(starting.missingPrice, false, 'quantity 0 needs no price');
  near(starting.slices[1].target, 80 / 880);
  near(starting.slices[1].weight, 0);

  const empty = buildAllocation([pos(WORLD, 0, 0), pos(EM, 0, 0)], segments, followMarket, market);
  assert.deepEqual(empty.slices.map((s) => s.weight), [0, 0]);
  assert.deepEqual(buildAllocation([], segments, followMarket, market).slices, []);
});

test('planBuys: enough money puts every fund exactly on target', () => {
  // 1000.00 total at 85 / 10 / 5, targets 80 / 12 / 8. Growing to 1062.50 makes 850 exactly 80%.
  const values = [85_000, 10_000, 5_000];
  const targets = [0.8, 0.12, 0.08];
  assert.equal(fullRebalanceCents(values, targets), 6_250);
  assert.deepEqual(planBuys(values, targets, 6_250), [0, 2_750, 3_500]);

  // More than needed: the surplus is spread by target weight, so the fund that was overweight is bought too.
  const buys = planBuys(values, targets, 106_250); // new total 2062.50
  assert.deepEqual(buys, [80_000, 14_750, 11_500]);
  assert.equal(buys.reduce((a, b) => a + b, 0), 106_250);
});

test('planBuys: too little money goes to the fund that lags most, never to an overweight fund', () => {
  const values = [85_000, 10_000, 5_000];
  const targets = [0.8, 0.12, 0.08];
  // Small caps are at 62.5% of their target, emerging markets at 83.3%: the first euros all go to small caps.
  assert.deepEqual(planBuys(values, targets, 1_000), [0, 0, 1_000]);
  // 16.67 brings small caps level with emerging markets (5000 + x = 0.08 × 10000 / 0.12); beyond that both grow.
  const buys = planBuys(values, targets, 4_000);
  assert.equal(buys[0], 0);
  assert.equal(buys[1] + buys[2], 4_000);
  // Both end at the same fraction of their target.
  assert.ok(Math.abs((10_000 + buys[1]) / 0.12 - (5_000 + buys[2]) / 0.08) < 20);
  assert.deepEqual(buys, [0, 1_400, 2_600]);
});

test('planBuys: whole cents that always add up; edge cases', () => {
  const thirds = planBuys([0, 0, 0], [1 / 3, 1 / 3, 1 / 3], 100);
  assert.equal(thirds.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual([...thirds].sort(), [33, 33, 34]);

  assert.deepEqual(planBuys([0, 0], [0.9, 0.1], 1_000), [900, 100], 'an empty portfolio is bought at target weights');
  assert.deepEqual(planBuys([500, 500], [0.5, 0.5], 0), [0, 0]);
  assert.deepEqual(planBuys([500, 500], [0.5, 0.5], -100), [0, 0]);
  assert.deepEqual(planBuys([500, 500], [0.5, 0.5], Number.NaN), [0, 0]);
  assert.deepEqual(planBuys([500, 500], [1, 0], 300), [300, 0], 'a target of 0 is never bought');
  assert.deepEqual(planBuys([], [], 300), []);

  for (const amount of [1, 7, 99, 12_345, 999_999]) {
    const buys = planBuys([123_456, 7_891, 2_345], [0.819, 0.104, 0.077], amount);
    assert.equal(buys.reduce((a, b) => a + b, 0), amount);
    assert.ok(buys.every((b) => Number.isInteger(b) && b >= 0));
  }
});

test('fullRebalanceCents: 0 when on target, null when buying can never get there', () => {
  assert.equal(fullRebalanceCents([800, 120, 80], [0.8, 0.12, 0.08]), 0);
  assert.equal(fullRebalanceCents([0, 0], [0.9, 0.1]), 0);
  assert.equal(fullRebalanceCents([500, 500], [1, 0]), null, 'a held fund with target 0 would have to be sold');
  assert.equal(fullRebalanceCents([500, 0], [1, 0]), 0);
  assert.equal(fullRebalanceCents([], []), null);
  // After buying the full amount every weight is on target to within a cent.
  const values = [8_312_345, 1_004_321, 611_111];
  const targets = [0.819, 0.104, 0.077];
  const amount = fullRebalanceCents(values, targets)!;
  const buys = planBuys(values, targets, amount);
  const total = values.reduce((a, b) => a + b, 0) + amount;
  values.forEach((v, i) => assert.ok(Math.abs((v + buys[i]) / total - targets[i]) < 1e-6));
  assert.ok(buys[0] <= 1, 'the overweight fund is not bought');
});

test('buyPlan: buy amounts and the weights after the purchase', () => {
  const a = buildAllocation([pos(WORLD, 85_000), pos(EM, 10_000), pos(SMALL, 5_000)], segments, followMarket, market);
  const plan = buyPlan(a, 6_250)!;
  assert.deepEqual(plan.map((r) => r.buyCents), [0, 2_750, 3_500]);
  near(plan[0].weightAfter, 0.8); near(plan[1].weightAfter, 0.12); near(plan[2].weightAfter, 0.08);
  const none = buyPlan(a, 0)!;
  assert.deepEqual(none.map((r) => r.buyCents), [0, 0, 0]);
  near(none[0].weightAfter, 0.85);
});

test('deviationPoints: the difference between the two weights as shown (one decimal)', () => {
  assert.equal(deviationPoints(0.834, 0.8192), 1.5);
  assert.equal(deviationPoints(0.098, 0.1038), -0.6);
  assert.equal(deviationPoints(0.0767, 0.0767), 0);
  // 83.44% vs 81.96% is 1.48 apart, but reads as 83,4% vs 82,0%: 1,4.
  assert.equal(deviationPoints(0.8344, 0.8196), 1.4);
  assert.ok(Object.is(deviationPoints(0.07666, 0.0767), 0), 'equal at the shown precision is on target');
});
