import { test } from 'node:test';
import assert from 'node:assert/strict';
import { euronextUrl, fetchEuronextHistory, parseEuronextCsv, parsePrice } from '../../server/investments/euronext.ts';

// Synthetic sample in the shape of the Euronext download: preamble, header, and rows with an unlabeled vwap cell.
const CSV = [
  '"Historical Data"',
  '"From 2026-11-21 to 2026-12-01"',
  '"NL0010273215"',
  'Date;Open;High;Low;Last;Number of Shares;Number of Trades;Turnover',
  '01/12/2026;650.10;655.00;648.20;652.40;123456;7890;80512345.12;651.98',
  '30/11/2026;645.00;651.50;644.00;649.90;100000;6000;64990000.00;648.10',
  '27/11/2026;640.00;646.00;639.50;645.10;90000;5000;58000000;',
  '',
].join('\n');

test('parses the preamble, header and rows with an unlabeled trailing vwap', () => {
  assert.deepEqual(parseEuronextCsv(CSV), [
    { date: '2026-11-27', close: 645.1 },
    { date: '2026-11-30', close: 649.9 },
    { date: '2026-12-01', close: 652.4 },
  ]);
});

test('tolerates quotes, CRLF, a BOM, a Close column and junk rows', () => {
  const text = '﻿"Historical Data"\r\n"x"\r\n"y"\r\n"Date";"Open";"High";"Low";"Close";"Turnover"\r\n'
    + '"02/12/2026";"1.00";"1.10";"0.90";"1,234.50";"10"\r\n'
    + '"31/11/2026";"1";"1";"1";"2.00";"1"\r\n'   // impossible date
    + '"03/12/2026";"1";"1";"1";"-";"1"\r\n'      // no close
    + '"04/12/2026";"1";"1";"1";"0";"1"\r\n';     // zero is not a price
  assert.deepEqual(parseEuronextCsv(text), [{ date: '2026-12-02', close: 1234.5 }]);
});

test('header only (fund not listed) is an empty result', () => {
  assert.deepEqual(parseEuronextCsv('"Historical Data"\n"a"\n"b"\nDate;Open;High;Low;Last;Number of Shares;Number of Trades;Turnover\n'), []);
  assert.deepEqual(parseEuronextCsv(''), []);
});

test('price parsing', () => {
  assert.equal(parsePrice('652.40'), 652.4);
  assert.equal(parsePrice('1,234.5'), 1234.5);
  assert.equal(parsePrice('1.234,5'), 1234.5);
  assert.equal(parsePrice('86,25'), 86.25);
  assert.equal(parsePrice('n/a'), null);
  assert.equal(parsePrice(''), null);
});

test('fetch builds the documented URL, sends browser-like headers and filters the date range', async () => {
  const seen: Array<{ url: string; headers: Headers }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seen.push({ url, headers: new Headers(init?.headers) });
    return new Response(CSV, { status: 200 });
  }) as unknown as typeof fetch;
  const points = await fetchEuronextHistory('nl0010273215', 'xams', '2026-11-28', '2026-12-01', fetchImpl);
  assert.deepEqual(points.map((p) => p.date), ['2026-11-30', '2026-12-01']);
  const u = new URL(seen[0].url);
  assert.equal(u.origin + u.pathname, 'https://live.euronext.com/en/ajax/AwlHistoricalPrice/getFullDownloadAjax/NL0010273215-XAMS');
  assert.equal(u.searchParams.get('format'), 'csv');
  assert.equal(u.searchParams.get('decimal_separator'), '.');
  assert.equal(u.searchParams.get('date_form'), 'd/m/Y');
  assert.equal(u.searchParams.get('adjusted'), 'Y');
  assert.equal(u.searchParams.get('startdate'), '2026-11-28');
  assert.equal(u.searchParams.get('enddate'), '2026-12-01');
  assert.match(seen[0].headers.get('user-agent') ?? '', /Mozilla/);
  assert.match(seen[0].headers.get('accept') ?? '', /text\/csv/);
  assert.equal(euronextUrl('IE00B4L5Y983', 'ETFP', '2026-01-01', '2026-01-02').includes('IE00B4L5Y983-ETFP'), true);
});

test('fetch errors are Dutch; an HTML page is not silently empty', async () => {
  const reply = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  await assert.rejects(fetchEuronextHistory('NL0010273215', 'XAMS', '2026-11-21', '2026-12-01', reply('fout', 503)), /Euronext gaf foutcode 503/);
  await assert.rejects(fetchEuronextHistory('NL0010273215', 'XAMS', '2026-11-21', '2026-12-01', reply('<!DOCTYPE html><html>blocked</html>')), /Onverwacht antwoord/);
  await assert.rejects(fetchEuronextHistory('NL0010273215', 'XAMS', '2026-11-21', '2026-12-01', (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch), /niet bereikbaar/);
  await assert.rejects(fetchEuronextHistory('bad', 'XAMS', '2026-11-21', '2026-12-01', reply('')), /Ongeldig ISIN/);
  assert.deepEqual(await fetchEuronextHistory('IE00B4L5Y983', 'XAMS', '2026-11-21', '2026-12-01', reply('"a"\n"b"\n"c"\nDate;Open;High;Low;Last\n')), []);
});
