import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, parseCsv } from '../../server/import/csv.ts';

const fields = (text: string) => parseCsv(text).records.map((r) => r.fields);

test('quoted fields: escaped quotes, embedded delimiters and newlines', () => {
  const text = 'a,"b ""x"", y","line1\nline2"\r\nc,d,e';
  const { records, unterminatedQuote } = parseCsv(text);
  assert.equal(unterminatedQuote, false);
  assert.deepEqual(records.map((r) => r.fields), [
    ['a', 'b "x", y', 'line1\nline2'],
    ['c', 'd', 'e'],
  ]);
  // Line numbers point at where each record starts (the second one starts on line 3).
  assert.deepEqual(records.map((r) => r.line), [1, 3]);
});

test('CRLF, LF and CR line endings, blank lines and a missing final newline', () => {
  assert.deepEqual(fields('a,b\r\n1,2\r\n\r\n3,4'), [['a', 'b'], ['1', '2'], ['3', '4']]);
  assert.deepEqual(fields('a,b\n1,2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(fields('a,b\r1,2\r'), [['a', 'b'], ['1', '2']]);
});

test('unquoted and quoted fields may be mixed (first credit card field is unquoted)', () => {
  assert.deepEqual(fields('NL00RABO0123456789,"EUR","9876",""'), [['NL00RABO0123456789', 'EUR', '9876', '']]);
});

test('rows with truncated trailing columns are kept as shorter records', () => {
  assert.deepEqual(fields('a;b;c;d\n1;2\n5;6;7;8'), [['a', 'b', 'c', 'd'], ['1', '2'], ['5', '6', '7', '8']]);
});

test('an empty quoted field is a record, an empty line is not', () => {
  assert.deepEqual(fields('""\n\n'), [['']]);
});

test('spaces before an opening quote are ignored', () => {
  assert.deepEqual(fields('a, "b,c" ,d'), [['a', 'b,c ', 'd']]);
});

test('an unterminated quote is reported', () => {
  const r = parseCsv('a,b\n"open,1');
  assert.equal(r.unterminatedQuote, true);
  assert.deepEqual(r.records[1].fields, ['open,1']);
});

test('delimiter detection: ; with decimal commas in the data, , for Rabobank, preamble lines skipped', () => {
  assert.equal(detectDelimiter('Portefeuille;Titel;Datum\n1234;Fonds;12,50'), ';');
  assert.equal(detectDelimiter('"IBAN/BBAN","Munt","BIC"\n"NL00RABO0123456789","EUR","RABONL2U"'), ',');
  assert.equal(detectDelimiter('Overzicht, gemaakt op 1-12-2026\nA;B;C;D\n1;2;3;4'), ';');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  // Delimiters inside quotes do not count.
  assert.equal(detectDelimiter('"a;b;c;d",x,y\n'), ',');
  assert.deepEqual(fields('Portefeuille;Bedrag\n1234;"1.234,56"'), [['Portefeuille', 'Bedrag'], ['1234', '1.234,56']]);
});
