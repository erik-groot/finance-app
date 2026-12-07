import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFtFundHistory, ftFundUrl, parseFtHistory } from '../../server/investments/ft.ts';

// Synthetic sample in the shape of the FT Markets historical-prices table.
const row = (long: string, short: string, close: string) =>
  `<tr><td class="mod-ui-table__cell--text"><span class="mod-ui-hide-small-below">${long}</span><span class="mod-ui-hide-medium-above">${short}</span></td>`
  + `<td>1.00</td><td>2.00</td><td>0.50</td><td>${close}</td><td><span class="mod-ui-hide-small-below">0</span><span class="mod-ui-hide-medium-above">0.00</span></td></tr>`;
const page = (rows: string) =>
  `<html><body><table class="other"><tr><td>Tuesday, December 01, 2026</td><td>9</td><td>9</td><td>9</td><td>9</td></tr></table>`
  + `<table class="mod-ui-table mod-tearsheet-historical-prices__results mod-ui-table--freeze-pane"><thead><tr><th class="mod-ui-table__header--text">Date</th>`
  + `<th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr></thead><tbody>${rows}</tbody></table><table><tr><td>Friday, December 04, 2026</td><td>8</td><td>8</td><td>8</td><td>8</td></tr></table></body></html>`;

const HTML = page(
  row('Thursday, December 03, 2026', 'Thu, Dec 03, 2026', '23.84')
  + row('Wednesday, December 02, 2026', 'Wed, Dec 02, 2026', '1,023.75')
  + row('Monday, November 30, 2026', 'Mon, Nov 30, 2026', '23.49')
  + row('Tuesday, February 30, 2026', 'Tue, Feb 30, 2026', '5.00')   // impossible date
  + row('Friday, November 27, 2026', 'Fri, Nov 27, 2026', '--'),     // no close
);

test('parses the close column of the results table only, sorted by date', () => {
  assert.deepEqual(parseFtHistory(HTML), [
    { date: '2026-11-30', close: 23.49 },
    { date: '2026-12-02', close: 1023.75 },
    { date: '2026-12-03', close: 23.84 },
  ]);
});

test('a page without the table (unknown fund) is an empty result', () => {
  assert.deepEqual(parseFtHistory('<html><body>No results</body></html>'), []);
  assert.deepEqual(parseFtHistory(page('')), []);
});

test('fetch: url, date filter and errors', async () => {
  assert.equal(ftFundUrl('NL0010273215', 'EUR'), 'https://markets.ft.com/data/funds/tearsheet/historical?s=NL0010273215%3AEUR');
  const urls: string[] = [];
  const ok = (async (url: string) => { urls.push(url); return new Response(HTML); }) as unknown as typeof fetch;
  assert.deepEqual(await fetchFtFundHistory(' nl0010273215 ', 'eur', '2026-12-01', '2026-12-02', ok), [{ date: '2026-12-02', close: 1023.75 }]);
  assert.deepEqual(urls, ['https://markets.ft.com/data/funds/tearsheet/historical?s=NL0010273215%3AEUR']);

  const notFound = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
  assert.deepEqual(await fetchFtFundHistory('NL0010273215', 'EUR', '2026-12-01', '2026-12-02', notFound), []);
  const broken = (async () => new Response('x', { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(fetchFtFundHistory('NL0010273215', 'EUR', '2026-12-01', '2026-12-02', broken), /foutcode 503/);
  const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  await assert.rejects(fetchFtFundHistory('NL0010273215', 'EUR', '2026-12-01', '2026-12-02', offline), /niet bereikbaar.*offline/);
  await assert.rejects(fetchFtFundHistory('NOPE', 'EUR', '2026-12-01', '2026-12-02', ok), /Ongeldig ISIN/);
});
