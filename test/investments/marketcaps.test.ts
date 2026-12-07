import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketWeights, MARKETCAPS_URL, parseMarketCaps } from '../../server/investments/marketcaps.ts';

// Synthetic sample in the shape of the marketcaps.site page (made-up round numbers).
const pct = (n: string) => `<td>${n}&#8239;%</td>`;
const page = (opts: { nt?: string; msci?: string; dates?: [string, string, string] } = {}) => {
  const [dWorld, dSmall, dEm] = opts.dates ?? ['NOV 30, 2026', 'NOV 30, 2026', 'NOV 30, 2026'];
  return `<!DOCTYPE html><html><body><h1>MSCI indices market capitalisations</h1>
<p><button onclick="openTab(event, 'portfolio-msci')">MSCI indices</button><button onclick="openTab(event, 'portfolio-nt')">Northern Trust funds</button></p>
<div>
<div class="table_wrapper" id="portfolio-msci">
<table>
	<tr> <th>Index</th> <th>Market cap</th> <th>2 funds</th> <th>3 funds</th> <th>No EM</th> </tr>
	${opts.msci ?? `<tr> <td>MSCI World</td> <td>80,000,000.00</td> ${pct('88.9')} ${pct('80.0')} ${pct('88.9')} </tr>  <!-- comment -->
	<tr> <td>MSCI World Small Cap</td> <td>10,000,000.50</td> <td>N/A</td> ${pct('10.0')} ${pct('11.1')} </tr>
	<tr> <td>MSCI Emerging Markets</td> <td>10,000,000</td> ${pct('11.1')} ${pct('10.0')} <td>N/A</td> </tr>`}
</table>
</div>
<div class="table_wrapper" id="portfolio-nt">
<table>
	<tr> <th>Fund</th> <th>ESG exclusions</th> <th>Adjusted market cap</th> <th>2 funds</th> <th>3 funds</th> <th>No EM</th> </tr>
	${opts.nt ?? `<tr> <td>Northern Trust World Screened Equity</td> ${pct('5.0')} <td>76,000,000.00</td> ${pct('88.9')} ${pct('82.6')} ${pct('90.5')} </tr>
	<tr> <td>Northern Trust World Small Cap Low Carbon Equity</td> ${pct('20.0')} <td>8,000,000.00</td> <td>N/A</td> ${pct('8.7')} ${pct('9.5')} </tr>
	<tr> <td>Northern Trust Emerging Markets Screened Equity</td> ${pct('5.0')} <td>9,500,000.00</td> ${pct('11.1')} ${pct('8.7')} <td>N/A</td> </tr>`}
</table>
</div>
<div class="table_wrapper" id="portfolio-other">
<table><tr> <th>Fund</th> <th>Adjusted market cap</th> </tr><tr> <td>Another World fund</td> <td>1.00</td> </tr></table>
</div>
</div>
<h2>Absolute weights of indices</h2>
<div class="table_wrapper" id="indices">
<table class="indextable">
	<tr> <th>Index <small>(PDF download)</small></th> <th>Market cap</th> <th>% World</th> <th>% ACWI (SC)</th> <th>% ACWI IMI</th> <th>Last updated</th> </tr>
	<tr> <td><a href="https://example.test/a">ACWI IMI</a></td> <td>100,000,000.50</td> <td>N/A</td> <td>N/A</td> ${pct('100')} <td>OCT 30, 2026</td> </tr>
	<tr> <td><span class="tt">│&nbsp;&nbsp;├─</span> <a href="https://example.test/w">World</a></td> <td>80,000,000.00</td> ${pct('100')} ${pct('88.9')} ${pct('80.0')} <td>${dWorld}</td> </tr>
	<tr> <td><span class="tt">│&nbsp;&nbsp;│&nbsp;&nbsp;├─</span> <a href="https://example.test/u">USA</a></td> <td>60,000,000.00</td> ${pct('75')} ${pct('66')} ${pct('60')} <td>SEP 30, 2026</td> </tr>
	<tr> <td><span class="tt">│&nbsp;&nbsp;└─</span> <a href="https://example.test/e">Emerging Markets</a></td> <td>10,000,000</td> <td>N/A</td> ${pct('11.1')} ${pct('10.0')} <td>${dEm}</td> </tr>
	<tr> <td><span class="tt">&nbsp;&nbsp;&nbsp;├─</span> <a href="https://example.test/s">World Small Cap</a></td> <td>10,000,000.50</td> <td>N/A</td> ${pct('87')} ${pct('10.0')} <td>${dSmall}</td> </tr>
	<tr> <td><span class="tt">&nbsp;&nbsp;&nbsp;└─</span> <a href="https://example.test/x">Emerging Markets Small Cap</a></td> <td>1,500,000.00</td> <td>N/A</td> ${pct('13')} ${pct('1.5')} <td>AUG 31, 2026</td> </tr>
</table>
</div>
<p><small>Script last run: 2026-12-07 00:01:04</small></p></body></html>`;
};

test('parses the capitalisations of both tables and the date of the index data', () => {
  assert.deepEqual(parseMarketCaps(page()), {
    caps: {
      msci: { world: 80_000_000, emerging_markets: 10_000_000, world_small_cap: 10_000_000.5 },
      nt: { world: 76_000_000, emerging_markets: 9_500_000, world_small_cap: 8_000_000 },
    },
    dataDate: '2026-11-30',
  });
});

test('the data date is the oldest of the three indices, and optional', () => {
  assert.equal(parseMarketCaps(page({ dates: ['DEC 31, 2026', 'NOV 30, 2026', 'DEC 31, 2026'] })).dataDate, '2026-11-30');
  assert.equal(parseMarketCaps(page({ dates: ['DEC 31, 2026', 'soon', 'DEC 31, 2026'] })).dataDate, null);
  assert.equal(parseMarketCaps(page({ dates: ['FEB 30, 2026', 'NOV 30, 2026', 'NOV 30, 2026'] })).dataDate, null, 'impossible date');
  assert.equal(parseMarketCaps(page().replace('id="indices"', 'id="gone"')).dataDate, null);
});

test('an unexpected layout is an error, never a guessed target', () => {
  assert.throws(() => parseMarketCaps('<html><body>Under construction</body></html>'), /tabel met MSCI-indices ontbreekt/);
  assert.throws(() => parseMarketCaps(page().replace('id="portfolio-nt"', 'id="portfolio-x"')), /tabel met Northern Trust-fondsen ontbreekt/);
  assert.throws(() => parseMarketCaps(page().replace('<th>Adjusted market cap</th> <th>2 funds</th>', '<th>Size</th> <th>2 funds</th>')), /kolom met marktkapitalisatie ontbreekt \(Northern Trust-fondsen\)/);
  // A row is missing or has no number.
  assert.throws(() => parseMarketCaps(page({ msci: '<tr> <td>MSCI World</td> <td>80,000,000.00</td> </tr><tr> <td>MSCI Emerging Markets</td> <td>10,000,000</td> </tr>' })), /niet alle drie de regels gevonden \(MSCI-indices\)/);
  assert.throws(() => parseMarketCaps(page({ nt: '<tr> <td>NT World</td> <td>5%</td> <td>N/A</td> </tr><tr> <td>NT World Small Cap</td> <td>5%</td> <td>8,000,000.00</td> </tr><tr> <td>NT Emerging Markets</td> <td>5%</td> <td>9,500,000.00</td> </tr>' })), /niet alle drie/);
  assert.throws(() => parseMarketCaps(page({ msci: '<tr> <td>MSCI World</td> <td>1</td> </tr><tr> <td>MSCI World</td> <td>2</td> </tr>' })), /dubbele regel/);
  // Numbers that cannot be right (columns swapped, units changed).
  assert.throws(() => parseMarketCaps(page({ msci: '<tr> <td>MSCI World</td> <td>10</td> </tr><tr> <td>MSCI World Small Cap</td> <td>80</td> </tr><tr> <td>MSCI Emerging Markets</td> <td>10</td> </tr>' })), /onwaarschijnlijke verhouding/);
});

test('fetch: one plain GET, stamped with the fetch time; errors say what went wrong', async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const ok = (async (url: string, init: RequestInit) => { calls.push({ url, headers: init.headers as Record<string, string> }); return new Response(page()); }) as unknown as typeof fetch;
  const w = await fetchMarketWeights(ok, new Date('2026-12-07T17:30:00Z'));
  assert.equal(w.sourceUrl, MARKETCAPS_URL);
  assert.equal(w.fetchedAt, '2026-12-07T17:30:00.000Z');
  assert.equal(w.dataDate, '2026-11-30');
  assert.equal(w.caps.nt.world, 76_000_000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://www.marketcaps.site/');
  assert.match(calls[0].headers['User-Agent'], /^finance-app /);

  const broken = (async () => new Response('x', { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(fetchMarketWeights(broken), /marketcaps\.site gaf foutcode 503/);
  const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  await assert.rejects(fetchMarketWeights(offline), /niet bereikbaar: offline/);
  const changed = (async () => new Response('<html>nieuw ontwerp</html>')) as unknown as typeof fetch;
  await assert.rejects(fetchMarketWeights(changed), /anders dan verwacht: de tabel met MSCI-indices ontbreekt/);
});
