// Guards the token layer after the Grafiet & Papier restyle removed the pre-redesign aliases (--muted, --border,
// --danger-ink, …): every var(--x) without a fallback in web/src must be defined somewhere (tokens.css, a view's
// CSS, or an inline style set from TSX). Reads the sources; no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const WEB = join(ROOT, 'web', 'src');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = [...walk(WEB).filter((f) => /\.(css|tsx?)$/.test(f)), join(ROOT, 'web', 'index.html')];

test('every CSS custom property used without a fallback is defined', () => {
  const defined = new Set<string>();
  const dynamic: string[] = []; // prefixes built in code, e.g. `var(--seq-${i})`
  const used = new Map<string, string>();
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);                 // CSS declarations
    for (const m of s.matchAll(/['"`](--[\w-]+)['"`]\s*[:\]]/g)) defined.add(m[1]);    // style={{ '--tab': … }}
    for (const m of s.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)) defined.add(m[1]);
    for (const m of s.matchAll(/var\((--[\w-]+?)\$\{/g)) dynamic.push(m[1]);
    for (const m of s.matchAll(/var\((--[\w-]+)(?![\w$-])\s*(,)?/g)) {
      if (!m[2] && !used.has(m[1])) used.set(m[1], relative(ROOT, f));
    }
  }
  const missing = [...used].filter(([name]) => !defined.has(name) && !dynamic.some((p) => name.startsWith(p)));
  assert.deepEqual(missing, [], `undefined custom properties: ${missing.map(([n, f]) => `${n} (${f})`).join(', ')}`);
});
