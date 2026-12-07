// Calm category colours (DESIGN.md §2) and the emoji/name split used by category tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calmCategoryColor, categoryVars, CALM_SPEC, hexToOklch, oklchToHex, parseHex, splitEmoji, tileInitial } from '../../web/src/lib/colors.ts';

/** Channel-wise distance between two hex colours (0…255). */
function dist(a: string, b: string): number {
  const pa = parseHex(a)!;
  const pb = parseHex(b)!;
  return Math.max(...pa.map((v, i) => Math.abs(v - pb[i]) * 255));
}

test('parseHex accepts 3- and 6-digit hex and rejects the rest', () => {
  assert.deepEqual(parseHex('#ffffff'), [1, 1, 1]);
  assert.deepEqual(parseHex('000'), [0, 0, 0]);
  assert.equal(parseHex('#12345'), null);
  assert.equal(parseHex('rgb(1,2,3)'), null);
  assert.equal(parseHex(null), null);
});

test('OKLCH round-trips sRGB colours', () => {
  for (const hex of ['#3b82f6', '#eab308', '#22c55e', '#64748b', '#000000', '#ffffff', '#f3f1ec']) {
    assert.ok(dist(oklchToHex(hexToOklch(hex)!), hex) <= 1, hex);
  }
  const blue = hexToOklch('#3b82f6')!;
  assert.ok(Math.abs(blue.l - 0.623) < 0.01 && blue.c > 0.18 && Math.abs(blue.h - 259.8) < 1.5, JSON.stringify(blue));
});

test('calmCategoryColor matches the tints in design/mockups/final/KIT.md', () => {
  // [stored, tile light, tile dark, fill light, fill dark]
  const kit: Array<[string, string, string, string, string]> = [
    ['#3B82F6', '#E8F1FE', '#252E3D', '#6681AD', '#8FACDB'], // Huur
    ['#EAB308', '#F9EFDA', '#352D1C', '#947D4A', '#C0A873'], // Energie
    ['#22C55E', '#E3F6E6', '#233226', '#5F8D68', '#89B992'], // Boodschappen
    ['#F97316', '#FFECE3', '#3B2921', '#A67259', '#D39D82'], // Uit eten
    ['#64748B', '#E8F1FE', '#242E3D', '#718199', '#9BACC5'], // Wegenbelasting (grey-blue)
    ['#78716C', '#F6EEE9', '#322C28', '#867F7A', '#B1A9A4'], // Gemeentelijke belastingen (warm grey)
  ];
  for (const [stored, tl, td, fl, fd] of kit) {
    const c = calmCategoryColor(stored)!;
    assert.ok(dist(c.light.tile, tl) <= 2, `${stored} tile light ${c.light.tile} vs ${tl}`);
    assert.ok(dist(c.dark.tile, td) <= 2, `${stored} tile dark ${c.dark.tile} vs ${td}`);
    assert.ok(dist(c.light.fill, fl) <= 2, `${stored} fill light ${c.light.fill} vs ${fl}`);
    assert.ok(dist(c.dark.fill, fd) <= 2, `${stored} fill dark ${c.dark.fill} vs ${fd}`);
  }
});

test('calm tints keep the hue, fix the lightness and cap the chroma', () => {
  const c = calmCategoryColor('#ef4444')!;
  const base = hexToOklch('#ef4444')!;
  for (const [role, theme] of [['tile', 'light'], ['tile', 'dark'], ['fill', 'light'], ['fill', 'dark'], ['ink', 'light'], ['ink', 'dark']] as const) {
    const o = hexToOklch(c[theme][role])!;
    assert.ok(Math.abs(o.l - CALM_SPEC[role][theme]) < 0.01, `${role}/${theme} lightness ${o.l}`);
    assert.ok(o.c <= CALM_SPEC[role].maxC + 0.004, `${role}/${theme} chroma ${o.c}`);
    assert.ok(Math.abs(o.h - base.h) < 4, `${role}/${theme} hue ${o.h} vs ${base.h}`);
  }
  // A grey stays grey (no invented hue).
  const grey = calmCategoryColor('#808080')!;
  assert.ok(hexToOklch(grey.light.fill)!.c < 0.004);
});

test('calmCategoryColor and categoryVars fall back to neutral for missing colours', () => {
  assert.equal(calmCategoryColor(null), null);
  assert.equal(calmCategoryColor('blue'), null);
  assert.deepEqual(categoryVars(undefined), {});
  const v = categoryVars('#22c55e');
  assert.deepEqual(Object.keys(v).sort(), ['--cat-fill-d', '--cat-fill-l', '--cat-ink-d', '--cat-ink-l', '--cat-tile-d', '--cat-tile-l']);
  for (const value of Object.values(v)) assert.match(value, /^#[0-9a-f]{6}$/);
});

test('splitEmoji takes the leading emoji off without changing the name', () => {
  assert.deepEqual(splitEmoji('🛒 Boodschappen'), { emoji: '🛒', label: 'Boodschappen' });
  assert.deepEqual(splitEmoji('⚡️ Energie'), { emoji: '⚡️', label: 'Energie' });       // with variation selector
  assert.deepEqual(splitEmoji('🛡️Zorgverzekering'), { emoji: '🛡️', label: 'Zorgverzekering' }); // no space
  assert.deepEqual(splitEmoji('👨‍👩‍👧 Gezin'), { emoji: '👨‍👩‍👧', label: 'Gezin' });     // ZWJ sequence
  assert.deepEqual(splitEmoji('🇳🇱 Vakantie NL'), { emoji: '🇳🇱', label: 'Vakantie NL' }); // flag
  assert.deepEqual(splitEmoji('👍🏽 Goed'), { emoji: '👍🏽', label: 'Goed' });            // skin tone
  assert.deepEqual(splitEmoji('Maandelijks Vast'), { emoji: null, label: 'Maandelijks Vast' });
  assert.deepEqual(splitEmoji('2026 Verbouwing'), { emoji: null, label: '2026 Verbouwing' }, 'digits are not emoji');
  assert.deepEqual(splitEmoji('Uit eten 🍽️'), { emoji: null, label: 'Uit eten 🍽️' }, 'only a leading emoji is split off');
  assert.deepEqual(splitEmoji('🎄'), { emoji: '🎄', label: '🎄' }, 'an emoji-only name keeps a readable label');
  assert.deepEqual(splitEmoji('🧾  Gemeentelijke  belastingen'), { emoji: '🧾', label: 'Gemeentelijke  belastingen' }, 'inner spacing is untouched');
  assert.deepEqual(splitEmoji(''), { emoji: null, label: '' });
});

test('splitEmoji drops the whole run of leading emoji from the label; the tile keeps the first one', () => {
  // The user's own categories: a second and third emoji used to stay in the label ("👗👚Kleding").
  assert.deepEqual(splitEmoji('🎩👗👚Kleding'), { emoji: '🎩', label: 'Kleding' });
  assert.deepEqual(splitEmoji('🪴🐈Tuin & Dier'), { emoji: '🪴', label: 'Tuin & Dier' });
  assert.deepEqual(splitEmoji('🎩 👗 👚 Kleding'), { emoji: '🎩', label: 'Kleding' }, 'spaces between the emoji go too');
  assert.deepEqual(splitEmoji('🇳🇱🧀 Kaas'), { emoji: '🇳🇱', label: 'Kaas' }, 'a flag counts as one emoji');
  assert.deepEqual(splitEmoji('👨‍👩‍👧⚡️Gezin & energie'), { emoji: '👨‍👩‍👧', label: 'Gezin & energie' }, 'ZWJ sequence, then one with a variation selector');
  assert.deepEqual(splitEmoji('🎄🎅'), { emoji: '🎄', label: '🎄🎅' }, 'an emoji-only name keeps the full name as its label');
  assert.deepEqual(splitEmoji('🎄 🎅 '), { emoji: '🎄', label: '🎄 🎅 ' });
  assert.deepEqual(splitEmoji('🛒 Boodschappen 🥦'), { emoji: '🛒', label: 'Boodschappen 🥦' }, 'emoji after the text stay');
  assert.deepEqual(splitEmoji('🛒 2 personen'), { emoji: '🛒', label: '2 personen' }, 'a plain digit is not a keycap emoji');
});

test('tileInitial uses the first letter or digit', () => {
  assert.equal(tileInitial('boodschappen'), 'B');
  assert.equal(tileInitial('  ëten'), 'Ë');
  assert.equal(tileInitial('2026 Verbouwing'), '2');
  assert.equal(tileInitial('—'), '?');
});
