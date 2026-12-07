// Pure chart geometry for the hand-written SVG charts: donut slices (≤ 6 named + "Zonder categorie" + "Overige
// categorieën", no similar hues side by side), arc paths, the direct-label layout with leader lines, and the
// value axis of the bar chart (one exceptional month must not flatten the others). No DOM; tested in
// test/web/charts.test.ts.
import { hexToOklch } from '../../lib/colors.ts';

// ---------- text metrics (estimates; SVG text is not measured in the DOM) ----------

/** Approximate advance of `s` in the system font at `px` (SF Pro / system-ui, weight 400–500). */
export function textWidth(s: string, px = 13): number {
  let em = 0;
  for (const ch of s) {
    if (/\s/u.test(ch)) em += 0.27; // also the no-break spaces in money ("€ 1.234,56")
    else if (/[iljI.,:;'|!]/.test(ch)) em += 0.26;
    else if (/[frt/()-]/.test(ch)) em += 0.36;
    else if (/[mwMW@%&]/.test(ch)) em += 0.82;
    else if (/[A-Z]/.test(ch)) em += 0.66;
    else if (/[0-9€]/.test(ch)) em += 0.58;
    else if (/\p{Extended_Pictographic}/u.test(ch)) em += 1.2;
    else em += 0.53;
  }
  return Math.ceil(em * px);
}

/**
 * Wrap a label into lines no wider than maxW, breaking at spaces and after "/" or "-" (names are never cut
 * inside a word and never ellipsised). A single word longer than maxW keeps its own line.
 */
export function wrapLabel(s: string, maxW: number, px = 13): string[] {
  if (textWidth(s, px) <= maxW) return [s];
  const tokens = s.split(/(?<=[\s/-])/u);
  const lines: string[] = [];
  let cur = '';
  for (const t of tokens) {
    const next = cur + t;
    if (cur && textWidth(next.trimEnd(), px) > maxW) {
      lines.push(cur.trimEnd());
      cur = t.trimStart();
    } else {
      cur = next;
    }
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines;
}

// ---------- donut slices ----------

export interface DonutItem {
  key: string;
  label: string;
  value: number;
  color: string | null;
  /** The money without a category: always its own slice (hatched, neutral), never part of the rest. */
  uncategorised?: boolean;
}

/** Stored colours that would land on near-identical calm fills (same hue family, or both near-grey). */
export function similarHue(a: string | null, b: string | null, minDeg = 28): boolean {
  const ca = a ? hexToOklch(a) : null;
  const cb = b ? hexToOklch(b) : null;
  if (!ca || !cb) return false;
  const greyA = ca.c < 0.04;
  const greyB = cb.c < 0.04;
  if (greyA || greyB) return greyA && greyB;
  const d = Math.abs(ca.h - cb.h) % 360;
  return Math.min(d, 360 - d) < minDeg;
}

/**
 * Keep the size order but never put two similar hues next to each other (DESIGN §2 palette note): when the
 * next item clashes with the previous one, the first later item that does not clash moves up.
 */
export function separateHues<T extends { color: string | null }>(items: T[]): T[] {
  const rest = [...items];
  const out: T[] = [];
  while (rest.length) {
    const prev = out[out.length - 1];
    let i = prev ? rest.findIndex((x) => !similarHue(prev.color, x.color)) : 0;
    if (i < 0) i = 0;
    out.push(rest.splice(i, 1)[0]);
  }
  return out;
}

export const OTHER_KEY = '_other';
/** Label of the rest slice. Not "Overig": that is a common stored category name and would read as that category. */
export const OTHER_LABEL = 'Overige categorieën';
export const UNCATEGORISED_LABEL = 'Zonder categorie';

/**
 * Donut slices: the largest `maxNamed` coloured items (largest first, hues separated), the uncategorised item
 * as its own slice in size order (not counted towards `maxNamed`, colour null, labelled "Zonder categorie"), and
 * one rest slice (key OTHER_KEY, colour null) for the smaller categories and items without a colour. Folding the
 * uncategorised money into the rest would hide it: on real data it can be the largest share by far.
 */
export function donutItems(items: DonutItem[], maxNamed = 6, otherLabel = OTHER_LABEL): DonutItem[] {
  const sorted = items.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const shown: DonutItem[] = [];
  let named = 0;
  let rest = 0;
  for (const x of sorted) {
    if (x.uncategorised) {
      const prev = shown.find((y) => y.uncategorised);
      if (prev) prev.value += x.value;
      else shown.push({ ...x, label: UNCATEGORISED_LABEL, color: null });
    } else if (x.color && named < maxNamed) {
      shown.push(x);
      named++;
    } else {
      rest += x.value;
    }
  }
  const out = separateHues(shown);
  if (rest > 0) out.push({ key: OTHER_KEY, label: otherLabel, value: rest, color: null });
  return out;
}

// ---------- arcs ----------

export interface Arc { a0: number; a1: number; mid: number }

/** Angles (radians, clockwise from 12 o'clock) for values; zero/negative values get an empty arc. */
export function donutArcs(values: number[]): Arc[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  let a = 0;
  return values.map((v) => {
    const sweep = total > 0 ? (Math.max(0, v) / total) * Math.PI * 2 : 0;
    const arc = { a0: a, a1: a + sweep, mid: a + sweep / 2 };
    a += sweep;
    return arc;
  });
}

/** Point at angle a (clockwise from 12 o'clock) on a circle. */
export function polar(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

const f = (n: number) => String(Math.round(n * 100) / 100);

/** Ring segment between radii r0 < r1 from a0 to a1 (clockwise from 12 o'clock). */
export function ringPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const sweep = Math.min(a1 - a0, Math.PI * 2 - 1e-4);
  const end = a0 + sweep;
  const large = sweep > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, end);
  const [x2, y2] = polar(cx, cy, r0, end);
  const [x3, y3] = polar(cx, cy, r0, a0);
  return `M${f(x0)} ${f(y0)}A${r1} ${r1} 0 ${large} 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${r0} ${r0} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`;
}

// ---------- direct labels ----------

export interface DonutLabelIn { name: string; pct: string; mid: number }
export interface DonutLabelOut {
  side: 'l' | 'r';
  /** Text anchor x (start on the right side, end on the left side). */
  x: number;
  /** Baselines of the name lines, then the percentage. */
  lines: Array<{ text: string; y: number }>;
  pctY: number;
  /** Leader line: ring → elbow → text. */
  lead: Array<[number, number]>;
}
export interface DonutLayout { width: number; height: number; cx: number; cy: number; r1: number; r0: number; labels: DonutLabelOut[] }

const LINE_H = 15;   // name line (13px) and percentage line (12px)
const GAP_V = 3;     // between label blocks on one side
const GAP_H = 16;    // ring edge → text
const PAD = 6;       // top/bottom breathing room

interface Block { i: number; side: 'l' | 'r'; mid: number; lines: string[]; want: number; top: number; h: number; w: number }

/**
 * Layout for a donut with direct labels (name + percentage, leader lines) inside `width`. Largest slices
 * first from 12 o'clock; labels sit left or right of the ring by the slice's mid angle, are stacked without
 * overlap and hug the ring (a label near the top or bottom sits closer to the centre). The ring shrinks
 * from maxR towards minR until the labels fit; names that still do not fit wrap onto more lines.
 * The SVG height follows from the label stacks.
 */
export function layoutDonut(items: DonutLabelIn[], width: number, opts: { maxR?: number; minR?: number; thickness?: number } = {}): DonutLayout {
  const maxR = opts.maxR ?? 70;
  const minR = Math.min(maxR, opts.minR ?? 46);
  const comfy = Math.min(maxR, Math.max(minR, 58));
  // Preference: a big ring with names on one line, then a big ring with wrapped names, then smaller rings.
  const radii = (hi: number, lo: number) => { const out: number[] = []; for (let r = hi; r >= lo; r -= 3) out.push(r); return out; };
  const plans: Array<{ r: number; wrap: boolean }> = [
    ...radii(maxR, comfy).map((r) => ({ r, wrap: false })),
    ...radii(maxR, comfy).map((r) => ({ r, wrap: true })),
    ...radii(comfy - 3, minR).map((r) => ({ r, wrap: false })),
    ...radii(comfy - 3, minR).map((r) => ({ r, wrap: true })),
  ];
  let best: { r: number; blocks: Block[]; extL: number; extR: number } = { r: minR, blocks: [], extL: minR, extR: minR };
  for (const p of plans) {
    let blocks = stack(items, p.r, null);
    if (p.wrap) {
      // Wrap only the names that stick out: a side may use what the other side does not need.
      const natural = extents(blocks, p.r);
      const half = width / 2;
      const allowL = width - Math.min(natural.extR, half);
      const allowR = width - Math.min(natural.extL, half);
      const breaks = blocks.map((b) => {
        const off = labelOffset(b, p.r);
        const allow = b.side === 'l' ? allowL : allowR;
        return off + b.w + 2 > allow ? Math.max(44, allow - off - 2) : null;
      });
      blocks = stack(items, p.r, breaks);
    }
    best = { r: p.r, blocks, ...extents(blocks, p.r) };
    if (best.extL + best.extR <= width) break;
  }
  const { r, blocks, extL, extR } = best;
  const thickness = opts.thickness ?? Math.max(16, Math.round(r * 0.33));
  const cx = Math.round(extL + Math.max(0, width - extL - extR) / 2);
  let minY = -r;
  let maxY = r;
  for (const b of blocks) { minY = Math.min(minY, b.top); maxY = Math.max(maxY, b.top + b.h); }
  const cy = Math.round(PAD - minY);
  const height = Math.ceil(maxY - minY + 2 * PAD);
  const labels: DonutLabelOut[] = [];
  for (const b of [...blocks].sort((a, c) => a.i - c.i)) {
    const off = labelOffset(b, r);
    const x = b.side === 'r' ? cx + off : cx - off;
    const anchorY = cy + b.top + LINE_H / 2 - 1;
    const [ax, ay] = polar(cx, cy, r + 2, items[b.i].mid);
    const dir = b.side === 'r' ? 1 : -1;
    const ex = x - dir * 9;
    const lead: Array<[number, number]> = [[ax, ay], [ex, anchorY], [x - dir * 4, anchorY]];
    const lines = b.lines.map((text, k) => ({ text, y: cy + b.top + 11 + k * LINE_H }));
    labels.push({ side: b.side, x, lines, pctY: cy + b.top + 11 + b.lines.length * LINE_H, lead });
  }
  return { width, height, cx, cy, r1: r, r0: r - thickness, labels };
}

/**
 * Distance from the centre to a label's inner text edge: clear of the ring across the label's height, and
 * outside the point where its leader leaves the ring, so a leader never runs through its own text (labels
 * above or below the ring would otherwise sit right next to the centre line).
 */
function labelOffset(b: Block, r: number): number {
  const leaderStart = (b.side === 'r' ? 1 : -1) * (r + 2) * Math.sin(b.mid);
  return Math.max(ringHalfWidth(r, b.top, b.top + b.h) + GAP_H, leaderStart + 10);
}

/** Half the ring's horizontal extent across the vertical band [y0, y1] (relative to the centre). */
function ringHalfWidth(r: number, y0: number, y1: number): number {
  if (y0 <= 0 && y1 >= 0) return r;
  const y = Math.min(Math.abs(y0), Math.abs(y1));
  return y >= r ? 0 : Math.sqrt(r * r - y * y);
}

/** Stack the labels per side; `wrapAt[i]` (a width) wraps label i, null keeps it on one line. */
function stack(items: DonutLabelIn[], r: number, wrapAt: Array<number | null> | null): Block[] {
  const blocks: Block[] = items.map((it, i) => {
    const side: 'l' | 'r' = it.mid < Math.PI ? 'r' : 'l';
    const maxW = wrapAt?.[i] ?? null;
    const lines = maxW !== null ? wrapLabel(it.name, maxW) : [it.name];
    const h = lines.length * LINE_H + LINE_H;
    const want = -(r + 8) * Math.cos(it.mid) - LINE_H / 2; // first line centred on the slice direction
    const w = Math.max(textWidth('100%', 12), ...lines.map((s) => textWidth(s)));
    return { i, side, mid: it.mid, lines, want, top: want, h, w };
  });
  for (const side of ['l', 'r'] as const) {
    const col = blocks.filter((b) => b.side === side).sort((a, b) => a.want - b.want);
    for (let k = 1; k < col.length; k++) col[k].top = Math.max(col[k].want, col[k - 1].top + col[k - 1].h + GAP_V);
    // Pull the column back up by half of how far it was pushed past the ring, keeping the order.
    const last = col[col.length - 1];
    if (last) {
      const over = last.top + last.h - Math.max(r, last.want + last.h);
      if (over > 0) {
        const shift = over / 2;
        col[col.length - 1].top -= shift;
        for (let k = col.length - 2; k >= 0; k--) col[k].top = Math.min(col[k].top, col[k + 1].top - col[k].h - GAP_V);
      }
    }
  }
  return blocks;
}

function extents(blocks: Block[], r: number): { extL: number; extR: number } {
  let extL = r;
  let extR = r;
  for (const b of blocks) {
    const e = labelOffset(b, r) + b.w;
    if (b.side === 'l') extL = Math.max(extL, e); else extR = Math.max(extR, e);
  }
  return { extL: Math.ceil(extL) + 2, extR: Math.ceil(extR) + 2 };
}

// ---------- donut centre figure ----------

/**
 * The centre figure that fits inside the ring with `margin` px clear on both sides: the first of `candidates`
 * (most precise first, e.g. '€ 17.514,22' then '€ 17.514') that fits at 15px, else at 13px; null when even the
 * shortest does not fit or the hole is too small for two lines. One rule for every width, so the figure does not
 * come and go between a 375 and a 390pt phone.
 */
export function fitCenter(candidates: string[], r0: number, margin = 7): { text: string; px: number } | null {
  if (r0 < 30) return null;
  // The two lines sit around the centre, so the usable chord is a little shorter than the diameter.
  const chord = 2 * Math.sqrt(Math.max(0, r0 * r0 - 12 * 12)) - 2 * margin;
  for (const px of [15, 13]) {
    for (const text of candidates) if (textWidth(text, px) <= chord) return { text, px };
  }
  return null;
}

// ---------- bar chart value axis ----------

/**
 * Upper bound for a bar chart's value axis when one or two exceptional months would flatten all the others
 * (a house sale: € 108.000 in a year of € 7.000 months leaves 3px bars). `monthMax` is the largest bar per
 * month. Returns null when nothing has to be cut; otherwise the cap (the largest remaining month plus
 * `headroom`), and the bars above it are drawn to the top of the plot with a break mark and their value.
 *
 * A month is exceptional when it is more than `ratio` times the next month down. At most one month is cut with
 * 6–11 months of data and two from 12 months; with fewer than 6 months nothing is: there is no "normal" yet.
 */
export function outlierCap(monthMax: number[], opts: { ratio?: number; headroom?: number } = {}): number | null {
  const ratio = opts.ratio ?? 3;
  const headroom = opts.headroom ?? 1.25;
  const v = monthMax.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => b - a);
  const maxCut = Math.min(2, Math.floor(v.length / 6));
  for (let k = 1; k <= maxCut; k++) {
    if (v[k - 1] > ratio * v[k]) return v[k] * headroom;
  }
  return null;
}

/**
 * Fit a "nice" axis to the data where nice round ends cost too much room: the small preview chart (two ticks
 * double the axis: € 200.000 for € 108.000 of data) and an axis that is capped for an exceptional month (its top
 * is a cut-off anyway). An end tick that lies far beyond the data is dropped and the axis ends just past the
 * data instead; ticks within the data stay as they are. At least two ticks remain.
 */
export function trimTicks<T extends { ticks: number[]; min: number; max: number; step: number }>(t: T, dataMin: number, dataMax: number): T {
  let { ticks, min, max } = t;
  const far = t.step * 0.4;
  if (ticks.length >= 3 && dataMax > 0 && ticks[ticks.length - 1] - dataMax > far) {
    ticks = ticks.slice(0, -1);
    max = Math.max(ticks[ticks.length - 1], dataMax * 1.06);
  }
  if (ticks.length >= 3 && dataMin < 0 && dataMin - ticks[0] > far) {
    ticks = ticks.slice(1);
    min = Math.min(ticks[0], dataMin * 1.06);
  }
  return ticks === t.ticks ? t : { ...t, ticks, min, max };
}
