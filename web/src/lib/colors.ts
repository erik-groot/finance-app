// Colour helpers for charts and category identity. Pure (no DOM), unit tested in test/web/colors.test.ts.

/**
 * Sequential ramp for heatmaps, one hue (the ink-blue accent, OKLCH h ≈ 258) from paper-light to deep ink.
 * Cells use it through CSS variables (--seq-0 … --seq-12, see styles/tokens.css): light mode maps near-zero
 * to the lightest step; dark mode flips the anchor so near-zero recedes into the dark surface and large
 * values are the brightest. Each step has a matching ink variable (--seq-ink-N) with enough contrast.
 * These hex values document the light ramp; the CSS tokens are the source of truth.
 */
export const SEQ_RAMP = ['#e6ebf3', '#d7dfeb', '#c7d2e3', '#b6c4da', '#a5b6d1', '#94a7c7', '#8399bd', '#728ab2', '#627ca8', '#536e9c', '#456090', '#385283', '#2c4475'];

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

// ---------- OKLCH (Björn Ottosson's OKLab, sRGB D65) ----------

export interface Oklch { l: number; c: number; h: number }

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** '#3b82f6' / '#38F' → [r, g, b] in 0…1, or null for anything that is not a 3- or 6-digit hex colour. */
export function parseHex(hex: string | null | undefined): [number, number, number] | null {
  if (typeof hex !== 'string') return null;
  let s = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

export function hexToOklch(hex: string): Oklch | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const c = Math.sqrt(A * A + B * B);
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

/** OKLCH → linear-free sRGB channels (0…1, may be out of gamut). */
function oklchToRgb({ l: L, c, h }: Oklch): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const A = c * Math.cos(hr);
  const B = c * Math.sin(hr);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ].map(toGamma) as [number, number, number];
}

const inGamut = (rgb: [number, number, number]): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/** OKLCH → hex. Out-of-gamut colours keep L and h and lose chroma until they fit (no hue shift from clipping). */
export function oklchToHex(color: Oklch): string {
  let rgb = oklchToRgb(color);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = color.c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToRgb({ ...color, c: mid }))) lo = mid; else hi = mid;
    }
    rgb = oklchToRgb({ ...color, c: lo });
  }
  return toHex(rgb);
}

// ---------- calm category colours (DESIGN.md §2) ----------

export interface CalmColor {
  /** Squircle behind the emoji. */
  tile: string;
  /** Chart fills (donut, treemap, ranked bars) and the category's single-focus charts. */
  fill: string;
  /** Glyph or initial on the tile when the name has no emoji. */
  ink: string;
}

/** Target lightness and maximum chroma per role and theme (DESIGN.md §2, "Category colour"). */
export const CALM_SPEC = {
  tile: { light: 0.955, dark: 0.30, maxC: 0.030 },
  fill: { light: 0.60, dark: 0.74, maxC: 0.075 },
  ink: { light: 0.45, dark: 0.82, maxC: 0.07 },
} as const;

/**
 * Derive calm tints from a stored (often bright Tailwind) category colour: same hue, fixed lightness,
 * capped chroma. The stored colour itself is never changed. Null for a missing or invalid colour
 * (the UI then uses the neutral --sunken tile).
 */
export function calmCategoryColor(hex: string | null | undefined): { light: CalmColor; dark: CalmColor } | null {
  const base = hex ? hexToOklch(hex) : null;
  if (!base) return null;
  // Hue is meaningless for greys; keep it stable so tints do not jump between near-identical greys.
  const h = base.c < 0.002 ? 0 : base.h;
  const make = (theme: 'light' | 'dark'): CalmColor => ({
    tile: oklchToHex({ l: CALM_SPEC.tile[theme], c: Math.min(base.c, CALM_SPEC.tile.maxC), h }),
    fill: oklchToHex({ l: CALM_SPEC.fill[theme], c: Math.min(base.c, CALM_SPEC.fill.maxC), h }),
    ink: oklchToHex({ l: CALM_SPEC.ink[theme], c: Math.min(base.c, CALM_SPEC.ink.maxC), h }),
  });
  return { light: make('light'), dark: make('dark') };
}

/**
 * Inline custom properties for a category (put them on a row, tile or chart element; CSS picks light or
 * dark): --cat-tile-l/-d, --cat-fill-l/-d, --cat-ink-l/-d. Empty object when the colour is missing, so
 * every consumer falls back to its neutral default. Add class "cat" to get the theme-resolved
 * --cat-tile / --cat-fill / --cat-ink on that element and its children.
 */
export function categoryVars(hex: string | null | undefined): Record<string, string> {
  const c = calmCategoryColor(hex);
  if (!c) return {};
  return {
    '--cat-tile-l': c.light.tile, '--cat-tile-d': c.dark.tile,
    '--cat-fill-l': c.light.fill, '--cat-fill-d': c.dark.fill,
    '--cat-ink-l': c.light.ink, '--cat-ink-d': c.dark.ink,
  };
}

// ---------- emoji in names ----------

// One emoji at the start: a flag (two regional indicators), a keycap, or a pictographic emoji with optional
// variation selector / skin tone, ZWJ joins and tag characters (subdivision flags).
const LEADING_EMOJI = /^(?:\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*[\u{E0020}-\u{E007F}]*)/u;

/**
 * Split a stored category/group name into its leading emoji and the rest, without changing the stored name:
 * '🛒 Boodschappen' → { emoji: '🛒', label: 'Boodschappen' }. The tile shows the first emoji; the label drops the
 * whole run of leading emoji and the whitespace around them, so '🎩👗👚Kleding' → { emoji: '🎩', label: 'Kleding' }
 * and every label in a list starts with its text. A name without a leading emoji → { emoji: null, label: name }.
 * A name that is only emoji keeps the full name as the label, so there is always something to read.
 * (Edit fields show the stored name, never this label.)
 */
export function splitEmoji(name: string): { emoji: string | null; label: string } {
  const s = name ?? '';
  const first = LEADING_EMOJI.exec(s);
  if (!first) return { emoji: null, label: s };
  let rest = s.slice(first[0].length);
  for (;;) {
    rest = rest.replace(/^\s+/, '');
    const next = LEADING_EMOJI.exec(rest);
    if (!next) break;
    rest = rest.slice(next[0].length);
  }
  return { emoji: first[0], label: rest === '' ? s : rest };
}

/** First letter of a label for a tile without emoji ('Boodschappen' → 'B'); '?' when there is none. */
export function tileInitial(label: string): string {
  const m = /[\p{L}\p{N}]/u.exec(label ?? '');
  return m ? m[0].toLocaleUpperCase('nl-NL') : '?';
}
