// Small, pure chart math: scales, nice ticks, path builders, stacking. No DOM.

export type Pt = [number, number];

/** Linear map from domain [d0, d1] to range [r0, r1]. A zero-width domain maps to the range midpoint. */
export function linear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const span = d1 - d0;
  if (span === 0) return () => (r0 + r1) / 2;
  const k = (r1 - r0) / span;
  return (v: number) => r0 + (v - d0) * k;
}

/** A "nice" step (1, 2, 2.5, 5 × 10^k) at or above rawStep. */
export function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const base = 10 ** exp;
  const f = rawStep / base;
  // Small epsilon so floating point noise (e.g. 2.0000000004) does not jump a step
  const nice = f <= 1 + 1e-9 ? 1 : f <= 2 + 1e-9 ? 2 : f <= 2.5 + 1e-9 ? 2.5 : f <= 5 + 1e-9 ? 5 : 10;
  return nice * base;
}

/**
 * Nice ticks covering [min, max] with at most ~maxTicks intervals.
 * Returns the ticks plus the expanded domain (first and last tick).
 */
export function niceTicks(min: number, max: number, maxTicks = 4): { ticks: number[]; min: number; max: number; step: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { ticks: [0], min: 0, max: 1, step: 1 };
  if (min > max) [min, max] = [max, min];
  if (min === max) {
    // Flat series: give it some room around the value (or 0..1 for zero)
    if (min === 0) {
      max = 1;
    } else {
      const pad = Math.abs(min) * 0.1;
      min -= pad;
      max += pad;
    }
  }
  const step = niceStep((max - min) / Math.max(1, maxTicks));
  const lo = Math.floor(min / step + 1e-9) * step;
  const hi = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = lo, i = 0; v <= hi + step * 1e-6 && i < 100; v += step, i++) {
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : roundTo(v, step));
  }
  return { ticks, min: lo, max: hi, step };
}

export interface Ticks { ticks: number[]; min: number; max: number; step: number }

/**
 * Drop a nearly empty negative tick band. When the data dips below zero by less than a quarter of a
 * step (a small credit card debt under a large net worth), the domain ends just below the data instead
 * of a whole step lower, so most of the plot is not spent on empty space.
 */
export function tightenLow(t: Ticks, dataMin: number): Ticks {
  if (!(dataMin < 0) || t.ticks.length < 3 || t.ticks[0] >= 0) return t;
  if (dataMin < t.ticks[0] + t.step * 0.75) return t;
  return { ...t, ticks: t.ticks.slice(1), min: dataMin - t.step * 0.04 };
}

function roundTo(v: number, step: number): number {
  // Remove float noise relative to the step's magnitude
  const decimals = Math.max(0, -Math.floor(Math.log10(step)) + 2);
  return Number(v.toFixed(Math.min(decimals, 12)));
}

/** Domain for a value series. Includes 0 when `zero` is set or when the data sits close to zero. */
export function valueDomain(values: number[], opts: { zero?: boolean } = {}): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === Infinity) return [0, 1];
  if (opts.zero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  } else if (lo > 0 && lo < (hi - lo) * 0.6) {
    lo = 0; // close enough to zero: anchor at 0 to avoid exaggerating
  } else if (hi < 0 && -hi < (hi - lo) * 0.6) {
    hi = 0;
  }
  return [lo, hi];
}

/** Index of the element in ascending `xs` nearest to x. */
export function nearestIndex(xs: number[], x: number): number {
  const n = xs.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function linePath(pts: Pt[]): string {
  if (pts.length === 0) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${r1(p[0])},${r1(p[1])}`).join('');
}

/** Closed area between `top` and either a flat baseline y or a `bottom` line (same x order as top). */
export function areaPath(top: Pt[], bottom: number | Pt[]): string {
  if (top.length === 0) return '';
  const upper = linePath(top);
  if (typeof bottom === 'number') {
    const last = top[top.length - 1];
    const first = top[0];
    return `${upper}L${r1(last[0])},${r1(bottom)}L${r1(first[0])},${r1(bottom)}Z`;
  }
  const back = [...bottom].reverse().map((p) => `L${r1(p[0])},${r1(p[1])}`).join('');
  return `${upper}${back}Z`;
}

/**
 * Path for a bar with rounded data-end corners (radius r) and a square baseline end.
 * Works for bars above (y < base) and below (y > base) the baseline.
 */
export function barPath(x: number, w: number, y: number, base: number, r = 4): string {
  const h = Math.abs(base - y);
  if (h < 0.5 || w <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  if (y <= base) {
    // grows upward: round the top corners
    return `M${r1(x)},${r1(base)}V${r1(y + rr)}Q${r1(x)},${r1(y)} ${r1(x + rr)},${r1(y)}H${r1(x + w - rr)}Q${r1(x + w)},${r1(y)} ${r1(x + w)},${r1(y + rr)}V${r1(base)}Z`;
  }
  // grows downward: round the bottom corners
  return `M${r1(x)},${r1(base)}V${r1(y - rr)}Q${r1(x)},${r1(y)} ${r1(x + rr)},${r1(y)}H${r1(x + w - rr)}Q${r1(x + w)},${r1(y)} ${r1(x + w)},${r1(y - rr)}V${r1(base)}Z`;
}

/**
 * Diverging stack: positive values stack upward from 0, negative values stack downward.
 * series[s][i] = value of series s at point i. Returns per series/point [y0, y1].
 */
export function stackDiverging(series: number[][]): Array<Array<[number, number]>> {
  const n = series.length ? series[0].length : 0;
  const pos = new Array<number>(n).fill(0);
  const neg = new Array<number>(n).fill(0);
  return series.map((s) =>
    s.map((v, i) => {
      if (v >= 0) {
        const y0 = pos[i];
        pos[i] += v;
        return [y0, pos[i]] as [number, number];
      }
      const y0 = neg[i];
      neg[i] += v;
      return [y0, neg[i]] as [number, number];
    }),
  );
}

/**
 * Indices of a daily/weekly date series to label on the x axis: the first point of each month,
 * thinned to at most maxLabels (keeping an even month stride).
 */
export function monthTickIndices(dates: string[], maxLabels: number): number[] {
  const starts: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    if (i === 0 ? false : dates[i].slice(0, 7) !== dates[i - 1].slice(0, 7)) starts.push(i);
  }
  if (starts.length === 0) return dates.length ? [0] : [];
  if (maxLabels <= 0) return [];
  const stride = Math.max(1, Math.ceil(starts.length / maxLabels));
  // Prefer quarter-ish strides that read well (1, 2, 3, 6, 12)
  const nice = [1, 2, 3, 4, 6, 12, 24].find((s) => s >= stride) ?? stride;
  const out = starts.filter((idx) => {
    const m = Number(dates[idx].slice(5, 7)) - 1;
    return nice >= 12 ? m === 0 : m % nice === 0;
  });
  if (out.length > 0 && out.length <= maxLabels) return out;
  return starts.filter((_, k) => k % nice === 0).slice(0, maxLabels);
}

/** Evenly thin an index list so at most `max` remain (always keeps the first). */
export function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const stride = Math.ceil(items.length / max);
  return items.filter((_, i) => i % stride === 0);
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
