// Colour helpers for charts. Pure.

/**
 * Sequential blue ramp (steps 100 → 700 of the validated palette), one hue light → dark. Heatmap cells
 * use it through CSS variables (--seq-0 … --seq-12, see styles): light mode maps near-zero to the
 * lightest step; dark mode flips the anchor so near-zero recedes into the dark surface and large
 * values are the brightest. Each step has a matching ink variable (--seq-ink-N) with enough contrast.
 */
export const SEQ_RAMP = ['#cde2fb', '#b7d3f6', '#9ec5f4', '#86b6ef', '#6da7ec', '#5598e7', '#3987e5', '#2a78d6', '#256abf', '#1c5cab', '#184f95', '#104281', '#0d366b'];

/** Step 0 … 12 for a magnitude t in [0, 1] (square-root scaled, so small values stay visible). Null = no fill. */
export function seqStep(t: number): number | null {
  if (!Number.isFinite(t) || t <= 0) return null;
  return Math.min(SEQ_RAMP.length - 1, Math.max(0, Math.round(Math.sqrt(Math.min(1, t)) * (SEQ_RAMP.length - 1))));
}

/** Inline style for a heatmap cell of magnitude t in [0, 1], or null for an empty cell. */
export function seqCell(t: number): { background: string; color: string } | null {
  const i = seqStep(t);
  return i === null ? null : { background: `var(--seq-${i})`, color: `var(--seq-ink-${i})` };
}

/** Neutral colour used for the folded "Overig" slice and uncategorised amounts. */
export const OTHER_COLOR = 'var(--series-other)';

/**
 * Keep the top `max - 1` items and fold the rest into one "Overig" item (only when more than `max`).
 * Items must already be sorted by value, descending.
 */
export function foldTail<T extends { value: number }>(items: T[], max: number, makeOther: (sum: number, count: number) => T): T[] {
  if (items.length <= max) return items;
  const head = items.slice(0, max - 1);
  const tail = items.slice(max - 1);
  const sum = tail.reduce((s, i) => s + i.value, 0);
  return [...head, makeOther(sum, tail.length)];
}
