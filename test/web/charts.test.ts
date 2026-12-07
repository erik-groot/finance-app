// Chart geometry for the hand-written SVG charts (web/src/components/charts/logic.ts): donut slices (≤ 6 named +
// "Zonder categorie" + "Overige categorieën", similar hues never side by side), arcs, the direct-label layout
// (kit.css "Donut", DESIGN.md §2/§6) and the bar chart's value axis with exceptional months.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { niceTicks } from '../../web/src/lib/scale.ts';
import {
  donutArcs, donutItems, fitCenter, layoutDonut, OTHER_KEY, OTHER_LABEL, outlierCap, polar, ringPath, separateHues, similarHue,
  textWidth, trimTicks, UNCATEGORISED_LABEL, wrapLabel,
} from '../../web/src/components/charts/logic.ts';

test('textWidth grows with the text and the font size', () => {
  assert.ok(textWidth('Boodschappen') > textWidth('Huur'));
  assert.ok(textWidth('Huur', 15) > textWidth('Huur', 12));
  assert.equal(textWidth(''), 0);
  assert.equal(textWidth('€\u00a01,00'), textWidth('€ 1,00')); // money uses a no-break space
});

test('wrapLabel breaks at spaces and slashes, never inside a word', () => {
  assert.deepEqual(wrapLabel('Huur', 200), ['Huur']);
  const lines = wrapLabel('Gemeentelijke belastingen', 100);
  assert.deepEqual(lines, ['Gemeentelijke', 'belastingen']);
  assert.deepEqual(wrapLabel('Huur/Hypotheek', 60), ['Huur/', 'Hypotheek']);
  assert.deepEqual(wrapLabel('Zorgverzekering', 20), ['Zorgverzekering']); // one long word keeps its line
});

test('similarHue: same hue family or both grey', () => {
  assert.equal(similarHue('#EAB308', '#F59E0B'), true); // Energie vs Brandstof (yellow/amber)
  assert.equal(similarHue('#3B82F6', '#22C55E'), false); // blue vs green
  assert.equal(similarHue('#78716C', '#737373'), true); // two near-greys
  assert.equal(similarHue('#737373', '#3B82F6'), false); // grey next to a colour is fine
  assert.equal(similarHue(null, '#22C55E'), false);
});

test('separateHues keeps the size order but never puts two similar hues next to each other', () => {
  const items = [
    { key: 'a', color: '#EAB308' }, // yellow
    { key: 'b', color: '#F59E0B' }, // amber (similar to a)
    { key: 'c', color: '#3B82F6' }, // blue
  ];
  assert.deepEqual(separateHues(items).map((x) => x.key), ['a', 'c', 'b']);
  assert.deepEqual(separateHues([{ key: 'x', color: '#3B82F6' }, { key: 'y', color: '#22C55E' }]).map((x) => x.key), ['x', 'y']);
});

test('donutItems: at most 6 named slices, largest first; uncategorised is its own slice, the rest "Overige categorieën"', () => {
  const hues = ['#3B82F6', '#22C55E', '#EF4444', '#8B5CF6', '#06B6D4', '#EAB308', '#EC4899', '#14B8A6'];
  const items = hues.map((color, i) => ({ key: `c${i}`, label: `Cat ${i}`, value: 1000 - i * 100, color }));
  items.push({ key: 'none', label: 'Niet gecategoriseerd', value: 550, color: null as unknown as string, uncategorised: true } as typeof items[number]);
  items.push({ key: 'nocolor', label: 'Kleurloos', value: 20, color: null as unknown as string });
  items.push({ key: 'zero', label: 'Leeg', value: 0, color: '#000000' });
  const out = donutItems(items, 6);
  assert.equal(out.length, 8); // 6 named + uncategorised + rest
  assert.equal(out[0].key, 'c0');
  // Uncategorised keeps its place in the size order (between 600 and 500), does not use up a named slot and is
  // labelled by the chart, not by the server's row name.
  const none = out.find((x) => x.uncategorised)!;
  assert.equal(none.key, 'none');
  assert.equal(none.label, UNCATEGORISED_LABEL);
  assert.equal(none.value, 550);
  assert.equal(none.color, null);
  assert.deepEqual(out.map((x) => x.key), ['c0', 'c1', 'c2', 'c3', 'c4', 'none', 'c5', OTHER_KEY]);
  const other = out[out.length - 1];
  assert.equal(other.label, OTHER_LABEL);
  assert.equal(other.value, 400 + 300 + 20); // c6, c7 and the item without a colour; never the uncategorised money
  assert.equal(out.reduce((s, x) => s + x.value, 0), items.reduce((s, x) => s + x.value, 0));
  assert.ok(out.every((x) => x.key !== 'zero'));
});

test('donutItems: a large uncategorised share leads the ring instead of hiding in the rest', () => {
  // Real data: 59% without a category, the largest category 8%, a long tail.
  const items = [
    { key: 'none', label: 'Niet gecategoriseerd', value: 124_921_86, color: '#9aa0a6', uncategorised: true },
    { key: '1', label: 'Hypotheek (1e)', value: 16_284_61, color: '#6366F1' },
    { key: '2', label: 'Boodschappen', value: 12_237_85, color: '#F97316' },
    { key: '3', label: 'Opvang/BSO (27e)', value: 10_421_72, color: '#0EA5E9' },
    ...Array.from({ length: 12 }, (_, i) => ({ key: `t${i}`, label: `Staart ${i}`, value: 3_000_00 - i * 100_00, color: '#22C55E' })),
  ];
  const out = donutItems(items);
  const total = out.reduce((s, x) => s + x.value, 0);
  assert.equal(out[0].key, 'none');
  assert.equal(out[0].label, 'Zonder categorie');
  assert.ok(out[0].value / total > 0.5);
  const other = out.find((x) => x.key === OTHER_KEY)!;
  assert.ok(other.value / total < 0.2, 'the rest slice holds only the small categories');
  assert.equal(out.filter((x) => x.key !== OTHER_KEY && !x.uncategorised).length, 6);
});

test('donutItems: the rest slice cannot be mistaken for a stored category named "Overig"', () => {
  // categoryLabel() strips the emoji, so "❓Overig" is listed as "Overig".
  const hues = ['#3B82F6', '#22C55E', '#EF4444', '#8B5CF6', '#06B6D4', '#EAB308', '#EC4899'];
  const items = hues.map((color, i) => ({ key: `c${i}`, label: i === 2 ? 'Overig' : `Cat ${i}`, value: 1000 - i * 100, color }));
  const out = donutItems(items, 6);
  const stored = out.find((x) => x.key === 'c2')!;
  const rest = out.find((x) => x.key === OTHER_KEY)!;
  assert.equal(stored.label, 'Overig');
  assert.equal(rest.label, 'Overige categorieën');
  assert.notEqual(rest.label, stored.label);
  assert.equal(new Set(out.map((x) => x.label)).size, out.length);
});

test('donutArcs: clockwise from 12 o\'clock, proportional, zero/negative values empty', () => {
  const arcs = donutArcs([1, 1, 2, 0, -5]);
  assert.equal(arcs[0].a0, 0);
  assert.ok(Math.abs(arcs[1].a1 - Math.PI) < 1e-9);
  assert.ok(Math.abs(arcs[2].a1 - 2 * Math.PI) < 1e-9);
  assert.equal(arcs[3].a1 - arcs[3].a0, 0);
  assert.equal(arcs[4].a1 - arcs[4].a0, 0);
  const [x, y] = polar(100, 100, 50, 0);
  assert.ok(Math.abs(x - 100) < 1e-9 && Math.abs(y - 50) < 1e-9);
});

test('ringPath: a closed ring segment, a full circle does not collapse', () => {
  assert.match(ringPath(50, 50, 30, 40, 0, Math.PI / 2), /^M50 10A40 40 0 0 1 90 50L80 50A30 30 0 0 0 50 20Z$/);
  assert.match(ringPath(50, 50, 30, 40, 0, Math.PI * 2), /A40 40 0 1 1/);
});

test('layoutDonut: labels fit the width, do not overlap per side and sit outside their leader start', () => {
  const values = [41, 26, 7, 5, 5, 3, 13];
  const names = ['Huur/Hypotheek', 'Boodschappen', 'Online winkels', 'Energie', 'Zorgverzekering', 'Openbaar vervoer', 'Overig'];
  const arcs = donutArcs(values);
  for (const width of [326, 300, 420]) {
    const L = layoutDonut(names.map((name, i) => ({ name, pct: `${values[i]}%`, mid: arcs[i].mid })), width);
    assert.equal(L.labels.length, names.length);
    for (const [i, l] of L.labels.entries()) {
      const w = Math.max(...l.lines.map((s) => textWidth(s.text)), textWidth('100%', 12));
      if (l.side === 'r') assert.ok(l.x + w <= width + 1, `${names[i]} fits right (${width})`);
      else assert.ok(l.x - w >= -1, `${names[i]} fits left (${width})`);
      // the leader starts on the ring and ends beside the text, never inside it
      const start = l.lead[0][0];
      if (l.side === 'r') assert.ok(l.x >= start + 4, `${names[i]} right of its leader`);
      else assert.ok(l.x <= start - 4, `${names[i]} left of its leader`);
      assert.ok(l.pctY > l.lines[l.lines.length - 1].y);
    }
    for (const side of ['l', 'r'] as const) {
      const col = L.labels.filter((l) => l.side === side).sort((a, b) => a.lines[0].y - b.lines[0].y);
      for (let k = 1; k < col.length; k++) assert.ok(col[k].lines[0].y > col[k - 1].pctY, `no overlap on side ${side} (${width})`);
    }
    assert.ok(L.r0 > 0 && L.r1 > L.r0);
    assert.ok(L.height > 2 * L.r1);
  }
});

test('fitCenter: the full figure when it fits, else without cents, else smaller; one rule for every ring', () => {
  assert.deepEqual(fitCenter(['€ 3.086,54', '€ 3.087'], 47), { text: '€ 3.086,54', px: 15 });
  // A long figure in a small ring falls back to the short form instead of disappearing.
  const tight = fitCenter(['€ 17.514,22', '€ 17.514'], 40)!;
  assert.equal(tight.text, '€ 17.514');
  assert.ok(textWidth(tight.text, tight.px) <= 2 * 40 - 14, 'clear of the ring on both sides');
  assert.equal(fitCenter(['€ 1.234.567,89'], 31), null);
  assert.equal(fitCenter(['€ 5'], 20), null); // no room for two lines
});

test('outlierCap: ordinary months set the scale; nothing is cut without a clear outlier', () => {
  const k = (n: number) => Math.round(n * 100_000); // thousands of euros in cents
  // No outlier: the largest month is not far beyond the next (holiday pay is not an outlier).
  assert.equal(outlierCap([7, 7.2, 6.4, 8, 7, 7.5, 14, 7, 6.9, 7.1, 7, 3].map(k)), null);
  // One outlier month (a house sale): the scale follows the largest ordinary month, with headroom.
  const real = [11.9, 6.6, 6.5, 6.4, 13.2, 14.5, 7.2, 7.1, 22.8, 108.2, 9.6, 1.2].map(k);
  const cap = outlierCap(real)!;
  assert.equal(cap, k(22.8) * 1.25);
  assert.equal(real.filter((v) => v > cap).length, 1);
  assert.equal(niceTicks(0, cap, 3).max, k(30)); // typical € 7.000 months reach about a quarter of the plot
  // The outlier in the running (last) month is cut the same way: position does not matter.
  assert.equal(outlierCap([7, 7, 6, 8, 7, 7, 9, 7, 7, 7, 7, 96].map(k)), k(9) * 1.25);
  // Two outlier months of similar size are both cut.
  const two = [7, 7, 6, 8, 7, 104, 9, 7, 96, 7, 7, 7].map(k);
  assert.equal(outlierCap(two), k(9) * 1.25);
  assert.equal(two.filter((v) => v > outlierCap(two)!).length, 2);
  // Never more than two months, and only one with less than a year of data.
  assert.equal(outlierCap([7, 100, 6, 100, 7, 100, 9, 7, 7, 7, 7, 7].map(k)), null);
  assert.equal(outlierCap([7, 104, 6, 96, 7, 8, 7].map(k)), null);
  assert.equal(outlierCap([7, 104, 6, 8, 7, 8, 7].map(k)), k(8) * 1.25);
  // Too little history to know what is normal; months without data do not count.
  assert.equal(outlierCap([7, 104, 6, 8, 7].map(k)), null);
  assert.equal(outlierCap([0, 0, 0, 0, 0, 0, 0, 7, 104, 6, 8, 7].map(k)), null);
  assert.equal(outlierCap([]), null);
});

test('trimTicks: the axis ends just past the data instead of on a round tick far beyond it', () => {
  // € 108.000 of data with two ticks: 0 / 100.000 / 200.000 becomes 0 / 100.000 with the axis just above the data.
  const t = trimTicks(niceTicks(0, 10_815_655, 2), 0, 10_815_655);
  assert.deepEqual(t.ticks, [0, 10_000_000]);
  assert.equal(t.min, 0);
  assert.ok(t.max >= 10_815_655 && t.max < 12_000_000);
  // Data close under the top tick keeps it.
  const full = niceTicks(0, 800_000, 2);
  assert.equal(trimTicks(full, 0, 800_000), full);
  // A capped axis with a net line that dips below zero: -20.000 / 0 / 20.000 / 40.000 becomes 0 / 20.000, the
  // axis running from just under the dip to just over the cap.
  const capped = trimTicks(niceTicks(-820_000, 2_850_000, 3), -820_000, 2_850_000);
  assert.deepEqual(capped.ticks, [0, 2_000_000]);
  assert.ok(capped.min < -820_000 && capped.min > -1_000_000);
  assert.ok(capped.max > 2_850_000 && capped.max < 3_100_000);
  // A dip that fills most of its band keeps the negative tick.
  const deep = trimTicks(niceTicks(-1_700_000, 3_900_000, 3), -1_700_000, 3_900_000);
  assert.equal(deep.ticks[0], -2_000_000);
  assert.equal(deep.min, -2_000_000);
  // Two ticks only: nothing to drop.
  const flat = { ticks: [0, 100], min: 0, max: 100, step: 100 };
  assert.equal(trimTicks(flat, 0, 10), flat);
});
