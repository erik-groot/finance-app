import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../../server/db/db.ts';
import { loadConfig } from '../../server/config.ts';
import type { ParsedTrade } from '../../server/contracts.ts';
import {
  RABO_CERTIFICATEN_ISIN, applyTrades, deletePosition, listPositions, positionValueCents, refreshPrices, setManualPrice, updatePosition,
  upsertPosition,
} from '../../server/investments/positions.ts';
import { addAccount, testDb } from '../helpers.ts';

const ASML = 'NL0010273215';
const WORLD = 'IE00B4L5Y983';
const config = loadConfig({ DATA_DIR: '/nonexistent-test-dir', TZ: 'Europe/Amsterdam' });

function invest(db: ReturnType<typeof testDb>, name = 'Rabo Beleggen ...1234') {
  return addAccount(db, { name, type: 'investment' });
}

const csv = (rows: Array<[string, string]>) =>
  `"Historical Data"\n"x"\n"y"\nDate;Open;High;Low;Last;Number of Shares;Number of Trades;Turnover\n${rows.map(([d, p]) => `${d};1;1;1;${p};1;1;1;1.0`).join('\n')}\n`;

test('value math: units and percent of nominal, in whole cents', () => {
  assert.equal(positionValueCents(3, 33.33, 'unit'), 9999);
  assert.equal(positionValueCents(0.1234, 101.5, 'unit'), 1253);
  // Rabobank Certificaten: nominal EUR 2,500 at 86.25% = EUR 2,156.25
  assert.equal(positionValueCents(2500, 86.25, 'percent_of_nominal'), 215625);
});

test('positions with manual prices; Rabobank Certificaten are always percent of nominal', () => {
  const db = testDb();
  const acc = invest(db);
  const p = upsertPosition(db, { accountId: acc, isin: ASML.toLowerCase(), name: 'ASML Holding', quantity: 10, asOf: '2026-11-30', source: 'manual' });
  assert.equal(p.isin, ASML);
  assert.equal(p.lastPrice, null);
  assert.equal(p.valueCents, null);
  assert.equal(p.quoteKind, 'unit');
  assert.equal(p.priceSource, 'euronext');

  const cert = upsertPosition(db, { accountId: acc, isin: RABO_CERTIFICATEN_ISIN, quantity: 2500, quoteKind: 'unit' });
  assert.equal(cert.quoteKind, 'percent_of_nominal');
  assert.equal(cert.asOf.length, 10);

  setManualPrice(db, RABO_CERTIFICATEN_ISIN, '2026-11-30', 86.25);
  setManualPrice(db, ASML, '2026-11-27', 640);
  setManualPrice(db, ASML, '2026-11-30', 650.5);
  const list = listPositions(db, acc);
  const asml = list.find((x) => x.isin === ASML)!;
  assert.equal(asml.lastPrice, 650.5);
  assert.equal(asml.lastPriceDate, '2026-11-30');
  assert.equal(asml.valueCents, 650500);
  assert.equal(list.find((x) => x.isin === RABO_CERTIFICATEN_ISIN)!.valueCents, 215625);

  // Manual prices also refresh the computed account value.
  const snap = get<any>(db, `SELECT * FROM balance_snapshots WHERE account_id = ? AND source = 'computed' ORDER BY date DESC LIMIT 1`, acc)!;
  assert.equal(snap.balance_cents, 650500 + 215625);

  const edited = updatePosition(db, asml.id, { quantity: 12, name: 'ASML' });
  assert.equal(edited.quantity, 12);
  assert.equal(edited.name, 'ASML');
  assert.equal(get<any>(db, 'SELECT source FROM positions WHERE id = ?', asml.id)!.source, 'manual');
  deletePosition(db, asml.id);
  assert.equal(listPositions(db, acc).length, 1);
  assert.throws(() => upsertPosition(db, { accountId: acc, isin: ASML, quantity: -1 }), /0 of meer/);
  assert.throws(() => upsertPosition(db, { accountId: acc, isin: 'NOPE', quantity: 1 }), /Ongeldig ISIN/);
});

test('refreshPrices stores Euronext prices and writes computed snapshots only for fully priced accounts', async () => {
  const db = testDb();
  const a = invest(db, 'Beleggen A');
  const b = invest(db, 'Beleggen B');
  upsertPosition(db, { accountId: a, isin: ASML, name: 'ASML Holding', quantity: 10, asOf: '2026-11-01' });
  upsertPosition(db, { accountId: a, isin: RABO_CERTIFICATEN_ISIN, name: 'Rabobank Certificaten', quantity: 2500, asOf: '2026-11-01' });
  upsertPosition(db, { accountId: b, isin: WORLD, name: 'Wereldfonds Test', quantity: 3.5, asOf: '2026-11-01', mic: 'ETFP' });
  upsertPosition(db, { accountId: b, isin: 'NL0000009165', quantity: 0, asOf: '2026-11-01' }); // sold out: needs no price
  setManualPrice(db, ASML, '2026-12-01', 999); // a manual price wins over Euronext for that date

  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    if (url.includes(`${ASML}-XAMS`)) return new Response(csv([['30/11/2026', '649.90'], ['01/12/2026', '652.40']]));
    if (url.includes(`${RABO_CERTIFICATEN_ISIN}-XAMS`)) return new Response(csv([['01/12/2026', '86.25']]));
    return new Response(csv([])); // not listed
  }) as unknown as typeof fetch;

  const r = await refreshPrices({ db, config, fetchImpl, now: () => new Date('2026-12-01T17:30:00Z') });
  assert.equal(r.updated, 2);
  const euronext = urls.filter((u) => u.includes('euronext.com'));
  assert.equal(euronext.length, 3, 'only held, Euronext-priced securities');
  assert.ok(euronext.some((u) => u.includes(`${WORLD}-ETFP`)), 'the user-set MIC is used');
  assert.deepEqual(urls.filter((u) => !u.includes('euronext.com')), [`https://markets.ft.com/data/funds/tearsheet/historical?s=${WORLD}%3AEUR`], 'FT is only asked for the unlisted fund');
  assert.ok(euronext.every((u) => new URL(u).searchParams.get('startdate') === '2026-11-21' && new URL(u).searchParams.get('enddate') === '2026-12-01'));
  assert.equal(r.errors.length, 2);
  assert.match(r.errors[0], /Geen koersen gevonden voor Wereldfonds Test \(IE00B4L5Y983\) op ETFP en ook niet bij FT Markets/);
  assert.match(r.errors[1], /Geen koers voor Wereldfonds Test \(IE00B4L5Y983\).*Beleggen B/);

  assert.equal(get<any>(db, `SELECT price, source FROM prices p JOIN securities s ON s.id = p.security_id WHERE s.isin = ? AND date = '2026-12-01'`, ASML)!.price, 999);
  const snapA = all<any>(db, `SELECT date, balance_cents FROM balance_snapshots WHERE account_id = ? AND source = 'computed'`, a).map((r) => ({ ...r }));
  assert.deepEqual(snapA, [{ date: '2026-12-01', balance_cents: 10 * 99_900 + 215_625 }]);
  assert.equal(all(db, `SELECT * FROM balance_snapshots WHERE account_id = ?`, b).length, 0);

  // Running again is idempotent (upsert per date).
  await refreshPrices({ db, config, fetchImpl, now: () => new Date('2026-12-01T18:30:00Z') });
  assert.equal(all(db, `SELECT * FROM balance_snapshots WHERE account_id = ?`, a).length, 1);
});

test('refreshPrices falls back to FT Markets NAVs for a fund Euronext has no quotes for', async () => {
  const db = testDb();
  const acc = invest(db, 'Beleggingen');
  upsertPosition(db, { accountId: acc, isin: WORLD, name: 'Wereldfonds Test', quantity: 100, asOf: '2026-11-01' });
  const ftPage = `<table class="mod-ui-table mod-tearsheet-historical-prices__results"><thead><tr><th>Date</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr></thead><tbody>`
    + `<tr><td><span>Thursday, December 03, 2026</span><span>Thu, Dec 03, 2026</span></td><td>23.80</td><td>23.90</td><td>23.70</td><td>23.84</td><td><span>0</span></td></tr>`
    + `<tr><td><span>Friday, November 06, 2026</span><span>Fri, Nov 06, 2026</span></td><td>1</td><td>1</td><td>1</td><td>22.00</td><td><span>0</span></td></tr>`
    + `</tbody></table>`;
  const fetchImpl = (async (url: string) => new Response(url.includes('markets.ft.com') ? ftPage : csv([]))) as unknown as typeof fetch;

  const r = await refreshPrices({ db, config, fetchImpl, now: () => new Date('2026-12-07T17:30:00Z') });
  assert.deepEqual(r, { updated: 1, errors: [] });
  assert.deepEqual(all<any>(db, 'SELECT date, price, source FROM prices').map((p) => ({ ...p })), [{ date: '2026-12-03', price: 23.84, source: 'ft' }], 'older than the lookback is skipped');
  assert.deepEqual(
    all<any>(db, `SELECT date, balance_cents FROM balance_snapshots WHERE account_id = ? AND source = 'computed'`, acc).map((s) => ({ ...s })),
    [{ date: '2026-12-03', balance_cents: 238_400 }],
  );
});

const trade = (externalId: string, date: string, kind: ParsedTrade['kind'], isin: string | null, quantity: number | null): ParsedTrade => ({
  externalId, date, kind, isin, securityName: isin === ASML ? 'ASML Holding' : 'Wereldfonds Test', quantity, price: 10, amountCents: kind === 'buy' ? -1000 : 1000, raw: { externalId },
});

test('applyTrades is idempotent and recomputes positions from buys minus sells', () => {
  const db = testDb();
  const acc = invest(db);
  const trades = [
    trade('t1', '2026-01-10', 'buy', ASML, 10),
    trade('t2', '2026-03-01', 'buy', ASML, 5),
    trade('t3', '2026-06-01', 'sell', ASML, -3), // sign in the file does not matter
    trade('t4', '2026-02-01', 'buy', WORLD, 0.1),
    trade('t5', '2026-02-02', 'buy', WORLD, 0.2),
    trade('t6', '2026-06-15', 'dividend', ASML, null),
    trade('t7', '2026-06-20', 'fee', null, null),
  ];
  const r1 = applyTrades(db, acc, trades, null);
  assert.deepEqual(r1, { inserted: 7, duplicates: 0, positionsChanged: 2 });
  let pos = listPositions(db, acc);
  // Ordered by name; 0.1 + 0.2 is stored as exactly 0.3.
  assert.deepEqual(pos.map((p) => [p.isin, p.quantity, p.asOf]), [[ASML, 12, '2026-06-01'], [WORLD, 0.3, '2026-02-02']]);
  assert.equal(pos.find((p) => p.isin === ASML)!.name, 'ASML Holding');

  const r2 = applyTrades(db, acc, trades, null);
  assert.deepEqual(r2, { inserted: 0, duplicates: 7, positionsChanged: 0 });
  assert.equal(get<any>(db, 'SELECT COUNT(*) AS n FROM investment_trades')!.n, 7);

  // Selling everything removes the position.
  applyTrades(db, acc, [trade('t8', '2026-07-01', 'sell', WORLD, 0.3)], null);
  pos = listPositions(db, acc);
  assert.deepEqual(pos.map((p) => p.isin), [ASML]);
});

test('trade recompute leaves manual positions, newer holdings and incomplete histories alone', () => {
  const db = testDb();
  const manualAcc = invest(db, 'Handmatig');
  const p = upsertPosition(db, { accountId: manualAcc, isin: ASML, quantity: 7, source: 'manual', asOf: '2026-01-01' });
  applyTrades(db, manualAcc, [trade('m1', '2026-02-01', 'buy', ASML, 100)], null);
  assert.equal(listPositions(db, manualAcc).find((x) => x.id === p.id)!.quantity, 7);

  const holdingsAcc = invest(db, 'Overzicht');
  upsertPosition(db, { accountId: holdingsAcc, isin: ASML, quantity: 20, source: 'csv', asOf: '2026-11-30' });
  applyTrades(db, holdingsAcc, [trade('h1', '2026-03-01', 'buy', ASML, 5)], null);
  assert.equal(listPositions(db, holdingsAcc)[0].quantity, 20, 'holdings dated after the last trade win');
  applyTrades(db, holdingsAcc, [trade('h2', '2026-12-01', 'buy', ASML, 1)], null);
  assert.equal(listPositions(db, holdingsAcc)[0].quantity, 6, 'a newer trade makes the trades authoritative');

  const partialAcc = invest(db, 'Onvolledig');
  applyTrades(db, partialAcc, [trade('p1', '2026-05-01', 'sell', WORLD, 4)], null);
  assert.equal(listPositions(db, partialAcc).length, 0, 'more sold than bought: no position invented');
});
