import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeText, describeBinary } from '../../server/import/decode.ts';

test('UTF-8 with BOM: BOM removed', () => {
  const r = decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('Aantal/Bedrag €', 'utf8')]));
  assert.equal(r.text, 'Aantal/Bedrag €');
  assert.equal(r.encoding, 'utf-8');
});

test('valid UTF-8 without BOM stays UTF-8', () => {
  const r = decodeText(new Uint8Array(Buffer.from('Naam initiërende partij', 'utf8')));
  assert.equal(r.text, 'Naam initiërende partij');
  assert.equal(r.encoding, 'utf-8');
});

test('Latin-1 bytes (invalid as UTF-8) fall back to Windows-1252', () => {
  const r = decodeText(new Uint8Array(Buffer.from('Naam initiërende partij, Café', 'latin1')));
  assert.equal(r.text, 'Naam initiërende partij, Café');
  assert.equal(r.encoding, 'windows-1252');
  // 0x80 is the euro sign in Windows-1252 (Excel-saved files use it).
  assert.equal(decodeText(new Uint8Array([0x80, 0x20, 0x31, 0x2c, 0x30, 0x30])).text, '€ 1,00');
});

test('UTF-16 with BOM is decoded', () => {
  const le = new Uint8Array([0xff, 0xfe, ...Buffer.from('a;ë', 'utf16le')]);
  assert.equal(decodeText(le).text, 'a;ë');
});

test('binary uploads are recognised with a useful Dutch message', () => {
  assert.match(describeBinary(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))!, /Excel/);
  assert.match(describeBinary(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))!, /PDF/);
  assert.match(describeBinary(new Uint8Array([0x41, 0x00, 0x42]))!, /binaire/);
  assert.equal(describeBinary(new Uint8Array(Buffer.from('"IBAN/BBAN","Munt"', 'latin1'))), null);
  assert.equal(describeBinary(new Uint8Array([0xff, 0xfe, 0x41, 0x00])), null); // UTF-16 text contains NULs
});
