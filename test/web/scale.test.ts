import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  areaPath, barPath, linear, monthTickIndices, nearestIndex, niceStep, niceTicks, stackDiverging, tightenLow, valueDomain,
} from '../../web/src/lib/scale.ts';
import { addDays } from '../../shared/dates.ts';

test('niceStep picks 1/2/2.5/5 × 10^k', () => {
  assert.equal(niceStep(0.7), 1);
  assert.equal(niceStep(1.3), 2);
  assert.equal(niceStep(2.2), 2.5);
  assert.equal(niceStep(3), 5);
  assert.equal(niceStep(7), 10);
  assert.equal(niceStep(130_000), 200_000);
  assert.equal(niceStep(0), 1);
});

test('niceTicks covers the data with round values', () => {
  const t = niceTicks(1_234_56, 9_876_54, 4);
  assert.ok(t.min <= 1_234_56 && t.max >= 9_876_54);
  assert.equal(t.ticks[0], t.min);
  assert.equal(t.ticks[t.ticks.length - 1], t.max);
  assert.ok(t.ticks.length <= 6);
  for (let i = 1; i < t.ticks.length; i++) assert.equal(t.ticks[i] - t.ticks[i - 1], t.step);
});

test('niceTicks handles negatives, flat and zero series', () => {
  const neg = niceTicks(-250_00, 1_000_00, 4);
  assert.ok(neg.ticks.includes(0));
  assert.ok(neg.min <= -250_00);

  const flat = niceTicks(5000, 5000, 4);
  assert.ok(flat.min < 5000 && flat.max > 5000);

  const zero = niceTicks(0, 0, 4);
  assert.equal(zero.min, 0);
  assert.ok(zero.max > 0);
});

test('valueDomain anchors near-zero data at 0 but not distant data', () => {
  assert.deepEqual(valueDomain([100, 300]), [0, 300]);
  assert.deepEqual(valueDomain([10_000, 10_500]), [10_000, 10_500]);
  assert.deepEqual(valueDomain([10_000, 10_500], { zero: true }), [0, 10_500]);
  assert.deepEqual(valueDomain([]), [0, 1]);
  assert.deepEqual(valueDomain([-50, 20], { zero: true }), [-50, 20]);
});

test('linear maps and handles a zero-width domain', () => {
  const s = linear(0, 10, 100, 0);
  assert.equal(s(0), 100);
  assert.equal(s(10), 0);
  assert.equal(s(5), 50);
  assert.equal(linear(3, 3, 0, 10)(3), 5);
});

test('nearestIndex finds the closest x', () => {
  const xs = [0, 10, 20, 30];
  assert.equal(nearestIndex(xs, -5), 0);
  assert.equal(nearestIndex(xs, 4), 0);
  assert.equal(nearestIndex(xs, 6), 1);
  assert.equal(nearestIndex(xs, 29), 3);
  assert.equal(nearestIndex(xs, 99), 3);
  assert.equal(nearestIndex([], 3), -1);
  assert.equal(nearestIndex([7], 3), 0);
});

test('stackDiverging stacks positives up and negatives down independently', () => {
  const out = stackDiverging([
    [100, 50],
    [-30, 20],
    [40, -10],
  ]);
  assert.deepEqual(out[0], [[0, 100], [0, 50]]);
  assert.deepEqual(out[1], [[0, -30], [50, 70]]);
  assert.deepEqual(out[2], [[100, 140], [0, -10]]);
});

test('barPath rounds the data end and keeps the baseline square', () => {
  const up = barPath(10, 20, 30, 100, 4);
  assert.match(up, /^M10,100V34Q10,30 14,30H26Q30,30 30,34V100Z$/);
  const down = barPath(0, 10, 80, 50, 4);
  assert.match(down, /^M0,50V76/);
  assert.equal(barPath(0, 10, 50, 50), ''); // zero height draws nothing
});

test('areaPath closes to a baseline', () => {
  assert.equal(areaPath([[0, 10], [10, 5]], 20), 'M0,10L10,5L10,20L0,20Z');
  assert.equal(areaPath([], 0), '');
});

test('monthTickIndices labels month starts and thins long ranges', () => {
  const dates: string[] = [];
  for (let d = '2025-12-02'; d <= '2026-12-01'; d = addDays(d, 1)) dates.push(d);
  const ticks = monthTickIndices(dates, 6);
  assert.ok(ticks.length > 0 && ticks.length <= 6);
  for (const i of ticks) assert.equal(dates[i].slice(8), '01');

  const all = monthTickIndices(dates, 20);
  assert.equal(all.length, 12); // every month start from jan 2026 to dec 2026
});

test('tightenLow drops a nearly empty negative band but keeps real negatives', () => {
  // Net worth ~€65k with a €431 credit card debt: no whole -€20k band
  const t = tightenLow(niceTicks(-43_100, 6_500_000, 4), -43_100);
  assert.equal(t.ticks[0], 0);
  assert.ok(t.min < -43_100 && t.min > -200_000, `min ${t.min} hugs the data`);
  assert.equal(t.max, niceTicks(-43_100, 6_500_000, 4).max);
  // A substantial negative part keeps its tick
  const big = niceTicks(-1_500_000, 6_500_000, 4);
  assert.deepEqual(tightenLow(big, -1_500_000), big);
  // All-positive data is untouched
  const pos = niceTicks(100, 900, 4);
  assert.deepEqual(tightenLow(pos, 100), pos);
});
