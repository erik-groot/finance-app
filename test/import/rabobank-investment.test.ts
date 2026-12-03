import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ParsedTrade } from '../../server/contracts.ts';
import { parseImportFile } from '../../server/import/index.ts';
import { parseRabobankInvestmentCsv, tradeKind } from '../../server/import/rabobank-investment.ts';
import { fixtureBytes, utf8 } from './util.ts';

const HEADER_2021 = 'Portefeuille;Titel;Datum;Opdracht;Aantal/Bedrag €;Koers;Valuta;Valutakosten €;Waarde €;Mutatie-bedrag €;ISIN code;Tijd;Beurs';

const trades = (name: string): ParsedTrade[] => parseImportFile(fixtureBytes(name), name).accounts.flatMap((a) => a.trades ?? []);

test('2021 Mutaties export: BOM, semicolons, dd-mm-yyyy and decimal commas', () => {
  const bytes = fixtureBytes('mutaties-2021.csv');
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // the fixture really has a BOM
  const r = parseImportFile(bytes, 'mutaties-2021.csv');
  assert.equal(r.format, 'rabobank_investment_csv');
  assert.equal(r.rowsTotal, 10);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.accounts.length, 1);
  const [acc] = r.accounts;
  assert.deepEqual(acc.ref, { kind: 'portfolio', key: '1234567', type: 'investment', currency: 'EUR', name: 'Rabo Beleggen ...4567' });
  assert.deepEqual(acc.transactions, []); // cash settles on the betaalrekening
  assert.deepEqual(acc.balances, []);
  assert.equal(acc.trades!.length, 10);
});

test('trade fields: kinds, quantities, prices and cash effect', () => {
  const t = trades('mutaties-2021.csv');
  const buy = t[0];
  assert.equal(buy.kind, 'buy');
  assert.equal(buy.date, '2021-01-04');
  assert.equal(buy.isin, 'NL0000000019');
  assert.equal(buy.securityName, 'Voorbeeld Wereld Indexfonds');
  assert.equal(buy.quantity, 10);
  assert.equal(buy.price, 75.12);
  assert.equal(buy.amountCents, -75_120);
  assert.equal(buy.description, 'Koop Internet Voorbeeld Wereld Indexfonds');
  assert.equal(buy.externalId, 'inv:1234567:2021-01-04:NL0000000019:koop internet:10:-75120#1');

  // Truncated row (no ISIN/Tijd/Beurs columns at all).
  const fee = t[1];
  assert.equal(fee.kind, 'fee');
  assert.equal(fee.isin, null);
  assert.equal(fee.amountCents, -100);
  assert.equal(fee.quantity, null);
  assert.equal(fee.description, 'Tarieven en services');

  assert.deepEqual(t.map((x) => x.kind), ['buy', 'fee', 'dividend', 'fee', 'buy', 'sell', 'interest', 'buy', 'buy', 'other']);
  const dividend = t[2];
  assert.equal(dividend.amountCents, 1234);
  assert.equal(dividend.quantity, null); // 'Aantal/Bedrag' is not a position change for cash rows
  assert.equal(t[3].amountCents, -185); // Dividendbelasting

  // Rabobank Certificaten: quantity is the nominal amount, price a percentage.
  const cert = t[4];
  assert.equal(cert.quantity, 1000);
  assert.equal(cert.price, 101.5);
  assert.equal(cert.amountCents, -101_500);

  const sell = t[5];
  assert.equal(sell.quantity, 5); // positive; the kind says it is a sale
  assert.equal(sell.amountCents, 40_000);
  assert.equal(t[6].amountCents, 12);
});

test('identical rows get #1 and #2 (two equal orders on one day stay two trades)', () => {
  const t = trades('mutaties-2021.csv');
  assert.equal(t[7].externalId, 'inv:1234567:2021-07-01:NL0000000019:koop internet:2:-16200#1');
  assert.equal(t[8].externalId, 'inv:1234567:2021-07-01:NL0000000019:koop internet:2:-16200#2');
  const ids = t.map((x) => x.externalId);
  assert.equal(new Set(ids).size, ids.length);
});

test('2023 export with an extra, unnamed-to-us column before "ISIN code"', () => {
  const r = parseImportFile(fixtureBytes('mutaties-2023.csv'), 'mutaties-2023.csv');
  assert.deepEqual(r.warnings, []);
  const t = r.accounts[0].trades!;
  assert.equal(r.accounts[0].ref.key, '7654321');
  assert.deepEqual(t.map((x) => [x.kind, x.isin, x.quantity, x.amountCents]), [
    ['buy', 'NL0000000019', 3, -27_350],
    ['buy', 'IE0000000077', 12.5, -12_525],
    ['fee', null, null, -375],
    ['dividend', 'NL0000000019', null, 111],
  ]);
});

test('tradeKind maps Rabobank order types', () => {
  const cases: Array<[string, ParsedTrade['kind']]> = [
    ['Koop Internet', 'buy'], ['Koop', 'buy'], ['Koop telefonisch', 'buy'], ['Verkoop Internet', 'sell'], ['Verkoop', 'sell'],
    ['Contant dividend', 'dividend'], ['Dividendbelasting', 'fee'], ['Tarieven en services', 'fee'], ['Rente', 'interest'],
    ['Storting', 'other'], ['Lichting', 'other'],
  ];
  for (const [input, kind] of cases) assert.equal(tradeKind(input), kind, input);
});

test('without "Mutatie-bedrag" the cash effect comes from "Waarde" with the sign of the kind', () => {
  const text = [
    'Portefeuille;Titel;Datum;Opdracht;Aantal/Bedrag €;Koers;Waarde €;ISIN code',
    '1234567;Fonds;02-01-2024;Koop Internet;4;25,00;100,00;NL0000000019',
    '1234567;Fonds;03-01-2024;Verkoop Internet;1;26,00;26,00;NL0000000019',
    '1234567;Fonds;04-01-2024;Contant dividend;;;1,50;NL0000000019',
  ].join('\n');
  const t = parseRabobankInvestmentCsv(text).accounts[0].trades!;
  assert.deepEqual(t.map((x) => x.amountCents), [-10_000, 2600, 150]);
});

test('an unsigned "Mutatie-bedrag" column is detected and signed by kind', () => {
  const text = [HEADER_2021, '1234567;Fonds;02-01-2024;Koop Internet;4;25,00;EUR;0,00;100,00;100,00;NL0000000019', '1234567;Fonds;03-01-2024;Contant dividend;;;EUR;;1,50;1,50;NL0000000019'].join('\n');
  const r = parseRabobankInvestmentCsv(text);
  assert.deepEqual(r.accounts[0].trades!.map((x) => x.amountCents), [-10_000, 150]);
  assert.ok(r.warnings.some((w) => /geen negatieve bedragen/.test(w)));
});

test('rows with an invalid date are skipped with a warning; several portfolios are grouped', () => {
  const text = [
    HEADER_2021,
    '1111111;Fonds;31-02-2024;Koop Internet;1;1,00;EUR;0,00;1,00;-1,00;NL0000000019',
    '1111111;Fonds;01-03-2024;Koop Internet;1;1,00;EUR;0,00;1,00;-1,00;NL0000000019',
    '2222222;Fonds;01-03-2024;Koop Internet;1;1,00;EUR;0,00;1,00;-1,00;NL0000000019',
  ].join('\n');
  const r = parseRabobankInvestmentCsv(text);
  assert.deepEqual(r.accounts.map((a) => [a.ref.key, a.trades!.length]), [['1111111', 1], ['2222222', 1]]);
  assert.deepEqual(r.warnings, ['Regel 2 overgeslagen: ongeldige datum "31-02-2024".']);
});

test('holdings overview: positions with a warning that the format is new', () => {
  const r = parseImportFile(fixtureBytes('portefeuilleoverzicht.csv'), 'portefeuilleoverzicht.csv', { today: '2026-12-01' });
  assert.equal(r.format, 'rabobank_investment_csv');
  assert.ok(r.warnings[0].includes('nieuw'));
  assert.ok(r.warnings.some((w) => /2026-12-01/.test(w)));
  const [acc] = r.accounts;
  assert.equal(acc.ref.key, '1234567');
  assert.deepEqual(acc.trades, []);
  assert.deepEqual(acc.positions, [
    { isin: 'NL0000000019', name: 'Voorbeeld Wereld Indexfonds', quantity: 15, date: '2026-12-01', valueCents: 123_150 },
    { isin: 'IE0000000077', name: 'Voorbeeld Obligatiefonds', quantity: 30.5, date: '2026-12-01', valueCents: 30_500 },
  ]);
  // Every position states its value, so the portfolio value is known on that date.
  assert.deepEqual(acc.balances, [{ date: '2026-12-01', balanceCents: 153_650 }]);
});

test('holdings with a date column and without values', () => {
  const text = ['Datum;Fondsnaam;ISIN;Nominaal', '30-11-2026;Voorbeeld Certificaten;NL0000000035;2.000,00'].join('\n');
  const r = parseImportFile(utf8(text), 'posities_1234567.csv', { today: '2026-12-01' });
  const [acc] = r.accounts;
  assert.equal(acc.ref.key, '1234567'); // from the file name
  assert.deepEqual(acc.positions, [{ isin: 'NL0000000035', name: 'Voorbeeld Certificaten', quantity: 2000, date: '2026-11-30', valueCents: null }]);
  assert.deepEqual(acc.balances, []);
});
