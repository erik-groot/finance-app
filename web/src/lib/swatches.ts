// Colour choices for categories and accounts (Categorieën, Rekening wijzigen). Pure: no DOM.
// The stored hex stays what the user picked; the UI only ever shows its calm derivation (DESIGN.md §2).
import { hexToOklch } from './colors.ts';

/**
 * The swatches to offer: the palette, with the current stored colour first when it is not one of them
 * (seeded or older colours), so the picker always shows what is selected. Compared case-insensitively.
 */
export function swatchOptions(value: string | null | undefined, palette: readonly string[]): string[] {
  const cur = value?.trim().toLowerCase() ?? '';
  const list = palette.map((c) => c.toLowerCase());
  if (!/^#[0-9a-f]{6}$/.test(cur) || list.includes(cur)) return list;
  return [cur, ...list];
}

/**
 * Dutch colour word for a hex (the swatch's accessible name): grijs, rood, oranje, geel, groen, blauwgroen, blauw,
 * paars, roze; "donker…" for deep colours (OKLCH L < 0.55).
 */
export function hueName(hex: string): string {
  const c = hexToOklch(hex);
  if (!c) return 'kleur';
  const base = (() => {
    if (c.c < 0.045) return 'grijs';
    const h = c.h;
    if (h < 15 || h >= 345) return 'roze';
    if (h < 40) return 'rood';
    if (h < 75) return 'oranje';
    if (h < 105) return 'geel';
    if (h < 170) return 'groen';
    if (h < 225) return 'blauwgroen';
    if (h < 280) return 'blauw';
    if (h < 320) return 'paars';
    return 'roze';
  })();
  return c.l < 0.55 ? `donker${base}` : base;
}
