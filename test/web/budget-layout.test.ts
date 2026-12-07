// Wiring of the budget screen that unit tests of logic.ts cannot see: the desk breakpoint against the CSS,
// and the components using the shared rules. Reads the sources; no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DESK_MEDIA_QUERY, DESK_MIN_WIDTH } from '../../web/src/components/budget/logic.ts';

const WEB = resolve(import.meta.dirname, '..', '..', 'web', 'src');
const read = (p: string) => readFileSync(resolve(WEB, p), 'utf8');
/** index.css only @imports the partials; concatenate them in import (= cascade) order. */
const css = [...read('styles/index.css').matchAll(/@import\s+"\.\/([^"]+)";/g)]
  .map((m) => read(`styles/${m[1]}`))
  .join('\n');
const px = (re: RegExp, what: string): number => {
  const m = re.exec(css);
  assert.ok(m, `${what} not found in the stylesheets`);
  return Number(m[1]);
};

/**
 * Opening tags of the JSX elements that hold a formatted amount (`{formatCents(…)}` / `{eur(…)}`) as a child while
 * neither they nor an ancestor in the same expression carry class "amt": privacy mode only blurs `.amt`.
 * A small JSX reader, enough for these sources: it tracks open elements (attributes may hold `=>`, `<` and nested
 * braces) and skips generics (`useState<number>`). Amounts in attributes and template strings are not children.
 */
function bareAmounts(src: string): string[] {
  const out: string[] = [];
  const stack: Array<{ tag: string; amt: boolean }> = [];
  const isAmount = /^\{(?:formatCents|eur)\(/;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '{' && isAmount.test(src.slice(i, i + 14)) && !/[$=]/.test(src[i - 1] ?? '')) {
      const el = stack.findLast((x) => x.tag !== '<>');
      // Known exception: ActivityAmount's link is rendered inside a dd.amt by its caller.
      if (el && !stack.some((x) => x.amt) && !el.tag.includes('class="act-link"')) out.push(el.tag);
      continue;
    }
    if (c !== '<') continue;
    if (src.startsWith('</', i)) { stack.pop(); i = src.indexOf('>', i); if (i < 0) break; continue; }
    if (src.startsWith('<>', i)) { stack.push({ tag: '<>', amt: false }); i++; continue; }
    if (!/[A-Za-z]/.test(src[i + 1] ?? '') || /[\w.)\]]/.test(src[i - 1] ?? '')) continue; // a comparison or a generic
    let j = i + 1;
    let depth = 0;
    let quote = '';
    for (; j < src.length; j++) {
      const d = src[j];
      if (quote) { if (d === quote) quote = ''; continue; }
      if (d === '"' || d === "'" || d === '`') quote = d;
      else if (d === '{') depth++;
      else if (d === '}') depth--;
      else if (d === '>' && depth === 0) break;
    }
    const tag = src.slice(i, j + 1);
    if (!tag.endsWith('/>')) stack.push({ tag, amt: /\bamt\b/.test(tag) });
    i = j;
  }
  return out;
}

test('the desk layout (table + inspector) only starts where the table fits next to the inspector', () => {
  // Grafiet & Papier shell: the sidebar floats inset (--sidebar-inset from the window edge) and the content
  // column is padded --desk-pad-x on both sides, so the space left of the table is inset + sidebar + pad
  // (it used to be a 248px sidebar flush to the edge plus 32px padding per side).
  const sidebar = px(/--sidebar-w:\s*(\d+)px/, '--sidebar-w') + px(/--sidebar-inset:\s*(\d+)px/, '--sidebar-inset');
  const inspector = px(/\.bud-desk\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*(\d+)px/, '.bud-desk inspector column');
  const gap = px(/\.bud-desk\s*\{[^}]*gap:\s*(\d+)px/, '.bud-desk gap');
  const padding = 2 * px(/--desk-pad-x:\s*(\d+)px/, '--desk-pad-x'); // .content at >= 900px: --desk-pad-x left (after the sidebar) and right
  // Grafiet & Papier table (desktop-budget.html): a CSS grid instead of a <table>. Its columns come from
  // `.tcol { --cols: <tile>px minmax(0, 1fr) <n>px <n>px <n>px }` with a 12px column gap and 16px row padding; it
  // used to read the min-width of `.bud-table td.num` (218px category + 3 × number column + 12).
  const cols = /\.tcol\s*\{[^}]*--cols:\s*(\d+)px\s+minmax\(0,\s*1fr\)\s+(\d+)px\s+(\d+)px\s+(\d+)px/.exec(css);
  assert.ok(cols, '.tcol --cols not found in the stylesheets');
  const [tile, a, b, c] = cols.slice(1).map(Number);
  const rowPad = 2 * px(/\.trw\s*\{[^}]*padding:\s*\d+px\s+(\d+)px/, '.trw padding');
  // The category column needs room for a name and the 136px bar (the meta line wraps under it): 160px minimum.
  const table = rowPad + tile + 4 * 12 + 160 + a + b + c;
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

test('the desktop key handler asks budgetKeyAction, with open glass menus counted as overlays', () => {
  const src = read('views/Budget.tsx');
  assert.match(src, /budgetKeyAction\(e, \{/);
  assert.match(src, /document\.querySelector\(KEY_OVERLAY_SELECTOR\)/);
  assert.match(src, /keyFocus\(t, props\.cat\)/);
  // Regression: the only guard was `dialog[open]`, which the portalled toolbar menu (div[role=menu]) does not match,
  // so ↑/↓ moved the selected category behind the open menu and Enter never reached its items.
  assert.doesNotMatch(src, /querySelector\('dialog\[open\]'\)/);
  const menu = read('page.tsx');
  assert.match(menu, /class="glass glass-menu" role="menu"/, 'ToolbarMenu is still the kind of layer KEY_OVERLAY_SELECTOR names');
});

test('privacy: money in the assign mode, the RTA breakdown and the toasts carries class "amt"', () => {
  // .privacy only blurs .amt, so a formatted amount written as plain JSX text stays readable.
  const assign = read('components/budget/AssignMode.tsx');
  assert.doesNotMatch(assign, /\beur\(|formatCents\(/, 'amounts go through <Eur>, <Amount> or <AmtText>');
  assert.match(assign, /<AmtText text=\{r\.hint\} \/>/, 'the server hint ("Toegewezen € 200 · besteed € 160")');
  assert.ok((assign.match(/<Eur cents=/g) ?? []).length >= 6);
  const parts = read('components/budget/parts.tsx');
  assert.match(parts, /export function Eur\(props: \{ cents: number \}\): JSX\.Element \{\s*return <span class="amt">\{eur\(props\.cents\)\}<\/span>;/);
  assert.match(parts, /<small><AmtText text=\{r\.sub\} \/><\/small>/, '"waarvan startsaldo € …"');
  // A native tooltip cannot be blurred.
  assert.doesNotMatch(parts, /title=\{label\}/);
  assert.match(read('app.tsx'), /<span class="toast-text"><AmtText text=\{t\.text\} \/><\/span>/);
  // Every budget component: a formatted amount written as a JSX child sits inside an element with class "amt".
  const files = ['views/Budget.tsx', ...readdirSync(resolve(WEB, 'components/budget')).filter((f) => f.endsWith('.tsx')).map((f) => `components/budget/${f}`)];
  assert.ok(files.length > 15);
  for (const f of files) assert.deepEqual(bareAmounts(read(f)), [], f);
  // The scanner itself: it sees what this check exists for, and accepts the wrapped forms.
  assert.deepEqual(bareAmounts('<button onClick={() => go(1)}>+ {eur(need)}</button>'), ['<button onClick={() => go(1)}>']);
  assert.deepEqual(bareAmounts('<p><b>x</b> samen {formatCents(total)}</p>'), ['<p>']);
  assert.deepEqual(bareAmounts("<b class={cx('amt', n < 0 && 'neg')}>{formatCents(n)}</b>"), []);
  assert.deepEqual(bareAmounts('<p>Wijs <span class="amt">{formatCents(a)}</span> toe, <i title={formatCents(a)}>{`${formatCents(a)}`.length}</i></p>'), []);
  // The field you are typing in is readable while amounts are hidden.
  assert.match(css, /\.privacy \.amt:focus-within\s*\{\s*filter:\s*none/); // an <input class="amt"> or a wrapper like a split part
});

test('category names hyphenate (Dutch compounds) instead of breaking at an arbitrary letter', () => {
  assert.match(read('../index.html'), /<html lang="nl"/, 'hyphens: auto needs the document language');
  const budget = read('styles/views/budget.css');
  const rule = /\n([^{}\n]*\.brow-name[^{}]*)\{([^}]*hyphens:\s*auto[^}]*)\}/.exec(budget);
  assert.ok(rule, 'a rule that hyphenates .brow-name');
  for (const sel of ['.brow-name', '.trw-name', '.ghead .group-name', '.ip-title', '.as-name']) assert.ok(rule[1].split(',').map((x) => x.trim()).includes(sel), sel);
  assert.match(rule[2], /-webkit-hyphens:\s*auto/);
  // The name buttons start from `all: unset`, which would reset a hyphens declaration that came before it.
  for (const sel of ['.brow-name {', '.trw-name {', '.ghead .group-name {']) {
    const at = budget.indexOf(`\n${sel}`);
    assert.ok(at >= 0 && at < (rule.index ?? 0), `${sel} is defined before the hyphenation rule`);
  }
  assert.match(css, /\.rank-name\s*\{[^}]*hyphens:\s*auto/, 'the ranked category lists (Rapporten, Overzicht)');
});

test('the inspector quick amounts keep the focus in the field, so its blur-save cannot swallow the click', () => {
  const src = read('components/budget/CategoryDetails.tsx');
  assert.match(src, /onMouseDown=\{props\.desk \? \(e\) => e\.preventDefault\(\) : undefined\}/);
});
