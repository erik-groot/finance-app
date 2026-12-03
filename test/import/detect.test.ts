import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImportError } from '../../server/contracts.ts';
import { detectFormat, parseImportFile } from '../../server/import/index.ts';
import { ACCOUNT_CSV, CARD_CSV, fixtureBytes, fixtureText, latin1, utf8 } from './util.ts';

const importError = (pattern: RegExp) => (e: unknown) => e instanceof ImportError && pattern.test(e.message);

test('formats are recognised by header content, whatever the file is called', () => {
  assert.equal(detectFormat(fixtureText(ACCOUNT_CSV), 'export.csv'), 'rabobank_account_csv');
  assert.equal(detectFormat(fixtureText(CARD_CSV), 'download (1).csv'), 'rabobank_creditcard_csv');
  // Content wins over a misleading name.
  assert.equal(detectFormat(fixtureText(CARD_CSV), 'CSV_A_NL00RABO0123456789_EUR_20261001_20261031.csv'), 'rabobank_creditcard_csv');
  assert.equal(detectFormat(fixtureText('mutaties-2021.csv'), 'a.csv'), 'rabobank_investment_csv');
  assert.equal(detectFormat(fixtureText('mutaties-2023.csv'), 'a.csv'), 'rabobank_investment_csv');
  assert.equal(detectFormat(fixtureText('portefeuilleoverzicht.csv'), 'a.csv'), 'rabobank_investment_csv');
  assert.equal(detectFormat(fixtureText('camt053-v02.xml'), 'a.txt'), 'camt053');
  assert.equal(detectFormat(fixtureText('camt053-v08.xml'), 'a'), 'camt053');
  assert.equal(detectFormat(fixtureText('unknown.csv'), 'unknown.csv'), null);
});

test('detection works on Latin-1 decoded text and with a BOM or leading whitespace', () => {
  const text = new TextDecoder('windows-1252').decode(latin1(fixtureText(ACCOUNT_CSV)));
  assert.equal(detectFormat(text, ''), 'rabobank_account_csv');
  assert.equal(detectFormat('\uFEFF\n  ' + fixtureText('camt053-v02.xml'), ''), 'camt053');
});

test('the file name is only a fallback', () => {
  assert.equal(detectFormat('foo,bar\n1,2', 'CSV_A_NL00RABO0123456789_EUR_20261001_20261031.csv'), 'rabobank_account_csv');
  assert.equal(detectFormat('foo,bar\n1,2', 'CSV_O_20180101_20180131.csv'), 'rabobank_account_csv');
  assert.equal(detectFormat('foo,bar\n1,2', 'RA_CC_9876_20261001_20261031.csv'), 'rabobank_creditcard_csv');
  assert.equal(detectFormat('foo,bar\n1,2', 'CSV_CC_20251103_101500.csv'), 'rabobank_creditcard_csv');
  assert.equal(detectFormat('foo;bar\n1;2', 'Mutaties_1234567.csv'), 'rabobank_investment_csv');
  assert.equal(detectFormat('foo,bar\n1,2', 'C:\\Downloads\\something.csv'), null);
  // The parser then explains what is missing.
  assert.throws(() => parseImportFile(utf8('foo,bar\n1,2'), 'RA_CC_9876_20261001_20261031.csv'), importError(/kopregel/));
});

test('unknown, empty and binary files are ImportErrors with a Dutch message', () => {
  assert.throws(() => parseImportFile(fixtureBytes('unknown.csv'), 'unknown.csv'), importError(/Onbekend bestandsformaat/));
  assert.throws(() => parseImportFile(new Uint8Array(0), 'leeg.csv'), importError(/leeg/));
  assert.throws(() => parseImportFile(utf8(' \r\n '), 'leeg.csv'), importError(/leeg/));
  assert.throws(() => parseImportFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'export.xlsx'), importError(/Excel/));
  assert.throws(() => parseImportFile(utf8('<html><body>Inloggen</body></html>'), 'x.xml'), importError(/geen CAMT\.053/));
  assert.throws(
    () => parseImportFile(utf8('<?xml version="1.0"?><Document><BkToCstmrAcctRpt><Rpt/></BkToCstmrAcctRpt></Document>'), 'camt052.xml'),
    importError(/CAMT\.052/),
  );
});

test('a file whose rows are all invalid is rejected instead of importing nothing', () => {
  const lines = fixtureText(ACCOUNT_CSV).split('\r\n');
  const broken = [lines[0], lines[1].replace('"+2.450,00"', '"veel"')].join('\r\n');
  assert.throws(() => parseImportFile(latin1(broken), ACCOUNT_CSV), importError(/Geen enkele regel.*ongeldig bedrag "veel"/));
});

test('every fixture parses through parseImportFile without throwing', () => {
  for (const name of [ACCOUNT_CSV, CARD_CSV, 'mutaties-2021.csv', 'mutaties-2023.csv', 'portefeuilleoverzicht.csv', 'camt053-v02.xml', 'camt053-v08.xml']) {
    const r = parseImportFile(fixtureBytes(name), name, { today: '2026-12-01' });
    assert.ok(r.accounts.length > 0, name);
    assert.ok(r.rowsTotal > 0, name);
  }
});
