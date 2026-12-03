// Wiring of the budget screen that unit tests of logic.ts cannot see: the desk breakpoint against the CSS,
// and the components using the shared rules. Reads the sources; no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DESK_MEDIA_QUERY, DESK_MIN_WIDTH } from '../../web/src/components/budget/logic.ts';

const WEB = resolve(import.meta.dirname, '..', '..', 'web', 'src');
const read = (p: string) => readFileSync(resolve(WEB, p), 'utf8');
const css = read('styles/index.css');
const px = (re: RegExp, what: string): number => {
  const m = re.exec(css);
  assert.ok(m, `${what} not found in index.css`);
  return Number(m[1]);
};

test('the desk layout (table + inspector) only starts where the table fits next to the inspector', () => {
  const sidebar = px(/--sidebar-w:\s*(\d+)px/, '--sidebar-w');
  const inspector = px(/\.bud-desk\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*(\d+)px/, '.bud-desk inspector column');
  const gap = px(/\.bud-desk\s*\{[^}]*gap:\s*(\d+)px/, '.bud-desk gap');
  const numMin = px(/\.bud-table td\.num,\s*\.bud-table th\.num\s*\{[^}]*min-width:\s*(\d+)px/, 'number column min-width');
  const padding = 2 * 32; // .content at >= 900px: padding 8px 32px
  // Category column min-content (218px) + three number columns; the last one grows with the pill (measured ~129px).
  const table = 218 + 3 * numMin + 12;
  assert.ok(sidebar + padding + table + gap + inspector <= DESK_MIN_WIDTH, `${sidebar + padding + table + gap + inspector} > ${DESK_MIN_WIDTH}`);
  // Regression: from 900px the table ran under the inspector (overlap 313px at 900, 189px at 1024).
  assert.ok(sidebar + padding + table + gap + inspector > 1024);
});

test('no narrower .bud-desk override is left in the CSS, and the table never paints over the inspector', () => {
  for (const m of css.matchAll(/@media[^{]*max-width:\s*(\d+)px[^{]*\{([^{}]*\{[^}]*\})*[^}]*\}/g)) {
    assert.ok(!m[0].includes('.bud-desk') || Number(m[1]) >= DESK_MIN_WIDTH, `a .bud-desk rule below ${DESK_MIN_WIDTH}px: ${m[0].slice(0, 120)}`);
  }
  assert.match(css, /\.bud-tablecard\s*\{[^}]*overflow-x:\s*clip/);
});

test('Budget.tsx switches layouts with DESK_MEDIA_QUERY', () => {
  const src = read('views/Budget.tsx');
  assert.match(src, /useMediaQuery\(DESK_MEDIA_QUERY\)/);
  assert.doesNotMatch(src, /useMediaQuery\('\(min-width: 900px\)'\)/);
  assert.equal(DESK_MEDIA_QUERY, '(min-width: 1280px)');
});

test('auto-assign menus use strategyAllowed; toasts undo their own group', () => {
  for (const f of ['components/budget/Inspector.tsx', 'components/budget/AutoAssign.tsx']) {
    const src = read(f);
    assert.match(src, /strategyAllowed\(s, m\)/, f);
    assert.doesNotMatch(src, /reset_available' \|\| m\.month >= m\.currentMonth/, f);
  }
  const actions = read('components/budget/actions.ts');
  assert.doesNotMatch(actions, /run: \(\) => void undo\(\)/, 'a toast must pass its group to undo()');
  assert.match(actions, /undo\(groupId\)/);
});
