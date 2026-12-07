// Rebuilds the five sheet pages from their base screens + fragments, then injects sprite.svg into every page.
// usage: node src/build.mjs   (sources: src/sheets/*.css + *.frag.html; bases: transacties.html, budget.html)
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const FINAL = fileURLToPath(new URL('..', import.meta.url));
const HERE = fileURLToPath(new URL('.', import.meta.url));
const pages = [
  ['transactie', 'transacties', 'Transactie', 'transaction sheet (DESIGN §8 Transacties), medium detent, over the Transacties list', 'sheet-medium'],
  ['splitsen', 'transacties', 'Splitsen', 'split editor (pushed inside the transaction sheet), large detent, over the Transacties list', 'sheet-large'],
  ['categorie', 'budget', 'Gemeentelijke belastingen', 'category sheet (DESIGN §8 Budget › Category sheet), large detent, over Budget', 'sheet-large'],
  ['dekken', 'budget', 'Overbesteding dekken', 'cover-overspending sheet (DESIGN §6 Status banner › Dekken), medium detent, over Budget', 'sheet-medium'],
  ['toewijzen', 'budget', 'Toewijzen', 'assign sheet opened from Toewijzen on the RTA slab (DESIGN §8 Budget), medium detent, over Budget', 'sheet-medium'],
];
for (const [name, base, title, what, detent] of pages) {
  let out = readFileSync(`${FINAL}${base}.html`, 'utf8');
  const css = readFileSync(`${HERE}sheets/${name}.css`, 'utf8');
  const frag = readFileSync(`${HERE}sheets/${name}.frag.html`, 'utf8');
  const must = (s) => { if (!out.includes(s)) throw new Error(`${name}: marker missing: ${s}`); };
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${title} · Grafiet &amp; Papier</title>`);
  out = out.replace(/<!-- Final mockup \(static\)[^\n]*-->/, `<!-- Final mockup (static): ${what}.
     Background = ${base}.html as-is (inert). Sheet system: kit.css §20 (html.sheet-open + .sheet-medium/.sheet-large). -->`);
  must('<html lang="nl" class="phone">');
  out = out.replace('<html lang="nl" class="phone">', `<html lang="nl" class="phone sheet-open ${detent}">`);
  must('</style>');
  out = out.replace('</style>', `\n${css}</style>`);
  if (detent === 'sheet-large') {
    must('<div class="scroll-edge"'); must('<div class="home-ind"');
    out = out.replace('<div class="scroll-edge"', '<div class="presenter" inert>\n<div class="scroll-edge"');
    out = out.replace('<div class="home-ind"', '</div><!-- /presenter -->\n<div class="home-ind"');
  }
  must('<main class="page">');
  out = out.replace('<main class="page">', '<main class="page" inert>');
  must('<svg class="sprite"');
  out = out.replace('<svg class="sprite"', `<!-- ===================== Sheet ===================== -->\n${frag}\n<svg class="sprite"`);
  writeFileSync(`${FINAL}${name}.html`, out);
  console.log('built', name);
}
// sprite: drop every icon sprite block (no nested <svg>, contains i- symbols) and insert the canonical one once
const sprite = readFileSync(`${FINAL}sprite.svg`, 'utf8').trim();
for (const f of readdirSync(FINAL).filter((f) => f.endsWith('.html') && f !== 'index.html')) {
  let s = readFileSync(FINAL + f, 'utf8');
  const before = s.length;
  s = s.replace(/\n?<svg class="sprite"[^>]*>[\s\S]*?<\/defs>\s*<\/svg>/g, (m) => (m.includes('symbol id="i-') ? '' : m));
  const at = s.lastIndexOf('\n<script>');
  const pos = at > s.lastIndexOf('</main>') ? at : s.lastIndexOf('</body>');
  s = s.slice(0, pos) + '\n' + sprite + s.slice(pos);
  writeFileSync(FINAL + f, s);
  console.log('sprite ->', f, before, '→', s.length, (s.match(/symbol id="i-house"/g) || []).length);
}
