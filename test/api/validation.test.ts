// Unit tests for the API layer's input validation, CSRF check and error mapping (no HTTP server needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { loadConfig } from '../../server/config.ts';
import { ImportError } from '../../server/contracts.ts';
import { EnableBankingError } from '../../server/bank/client.ts';
import { HttpError } from '../../server/http/router.ts';
import { assertSameOrigin } from '../../server/api/csrf.ts';
import { toHttpError } from '../../server/api/errors.ts';
import {
  idParam, isValidIban, isValidIsin, optNullStr, qBool, qDate, qInt, reqDate, reqInt, reqStr, uploadFilename,
} from '../../server/api/util.ts';
import { openMemoryDb, run } from '../../server/db/db.ts';

function status(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof HttpError ? err.status : -1;
  }
}

test('id route params must be positive integers', () => {
  assert.equal(idParam({ id: '42' }), 42);
  for (const bad of ['0', '-1', '1.5', 'abc', '', '1e3', '01', '9999999999999999']) {
    assert.equal(status(() => idParam({ id: bad })), 400, bad);
  }
});

test('body validators: strings, integers, dates', () => {
  assert.equal(reqStr({ name: '  Spaar  ' }, 'name', 'Naam', 10), 'Spaar');
  assert.equal(status(() => reqStr({ name: '   ' }, 'name', 'Naam', 10)), 400);
  assert.equal(status(() => reqStr({ name: 'x'.repeat(11) }, 'name', 'Naam', 10)), 400);
  assert.equal(status(() => reqStr({ name: 12 }, 'name', 'Naam', 10)), 400);
  assert.equal(optNullStr({}, 'note', 'Notitie', 5), undefined);
  assert.equal(optNullStr({ note: null }, 'note', 'Notitie', 5), null);
  assert.equal(optNullStr({ note: '  ' }, 'note', 'Notitie', 5), null);

  assert.equal(reqInt({ n: 5 }, 'n', 'N', 0, 10), 5);
  assert.equal(status(() => reqInt({ n: 5.5 }, 'n', 'N', 0, 10)), 400);
  assert.equal(status(() => reqInt({ n: '5' }, 'n', 'N', 0, 10)), 400);
  assert.equal(status(() => reqInt({ n: 11 }, 'n', 'N', 0, 10)), 400);

  assert.equal(reqDate({ d: '2026-02-28' }, 'd', 'Datum'), '2026-02-28');
  assert.equal(status(() => reqDate({ d: '2026-02-30' }, 'd', 'Datum')), 400);
  assert.equal(status(() => reqDate({ d: '28-02-2026' }, 'd', 'Datum')), 400);
});

test('query validators', () => {
  const q = new URLSearchParams('limit=50&bad=5x&from=2026-01-01&wrong=2026-13-01&yes=true&no=0&maybe=ja');
  assert.equal(qInt(q, 'limit', 'Aantal', 1, 500), 50);
  assert.equal(qInt(q, 'missing', 'Aantal', 1, 500), undefined);
  assert.equal(status(() => qInt(q, 'bad', 'Aantal', 1, 500)), 400);
  assert.equal(status(() => qInt(new URLSearchParams('limit=501'), 'limit', 'Aantal', 1, 500)), 400);
  assert.equal(qDate(q, 'from', 'Van'), '2026-01-01');
  assert.equal(status(() => qDate(q, 'wrong', 'Van')), 400);
  assert.equal(qBool(q, 'yes', 'X'), true);
  assert.equal(qBool(q, 'no', 'X'), false);
  assert.equal(status(() => qBool(q, 'maybe', 'X')), 400);
});

test('IBAN and ISIN checksums', () => {
  assert.equal(isValidIban('NL91ABNA0417164300'), true);
  assert.equal(isValidIban('NL91ABNA0417164301'), false);
  assert.equal(isValidIban('NL91 ABNA 0417 1643 00'), false); // expects the normalised form
  assert.equal(isValidIsin('NL0010273215'), true);
  assert.equal(isValidIsin('IE00B4L5Y983'), true);
  assert.equal(isValidIsin('NL0010273216'), false);
});

test('upload filename: URI-decoded basename without control characters', () => {
  assert.equal(uploadFilename(encodeURIComponent('CSV_A_NL91ABNA0417164300_EUR_20261101_20261130.csv')), 'CSV_A_NL91ABNA0417164300_EUR_20261101_20261130.csv');
  assert.equal(uploadFilename(encodeURIComponent('../../etc/passwd')), 'passwd');
  assert.equal(uploadFilename(encodeURIComponent('C:\\Users\\x\\Afschrift mei.csv')), 'Afschrift mei.csv');
  assert.equal(uploadFilename(encodeURIComponent('überweisung é.csv')), 'überweisung é.csv');
  assert.equal(uploadFilename('%E0%A4%A'), '%E0%A4%A'); // malformed escape: used as-is
  assert.equal(uploadFilename(undefined), 'upload');
  assert.equal(uploadFilename('..'), 'upload');
  assert.equal(uploadFilename(encodeURIComponent('a\u0000b\n.csv')), 'ab.csv');
  assert.equal(uploadFilename('x'.repeat(500)).length, 200);
});

function fakeReq(headers: Record<string, string>, method = 'POST'): IncomingMessage {
  return { headers, method, url: '/api/accounts' } as unknown as IncomingMessage;
}

test('CSRF: cross-site state-changing requests are refused', () => {
  const config = loadConfig({ PUBLIC_URL: 'https://mini.example-tailnet.ts.net:8445' });
  const ok = (h: Record<string, string>) => status(() => assertSameOrigin(fakeReq(h), config)) === null;

  assert.equal(ok({}), true, 'no browser headers (curl)');
  assert.equal(ok({ 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(ok({ 'sec-fetch-site': 'none' }), true);
  assert.equal(ok({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), false);
  assert.equal(ok({ 'sec-fetch-site': 'same-site', origin: 'https://mini.example-tailnet.ts.net' }), false, 'other app on the same host');

  // Without Sec-Fetch-Site, the Origin decides.
  assert.equal(ok({ origin: 'https://mini.example-tailnet.ts.net:8445' }), true, 'PUBLIC_URL origin');
  assert.equal(ok({ origin: 'http://127.0.0.1:4500', host: '127.0.0.1:4500' }), true, 'direct local access');
  assert.equal(ok({ origin: 'https://other.ts.net:8445', host: 'mini.example-tailnet.ts.net:8445', 'x-forwarded-host': 'mini.example-tailnet.ts.net:8445' }), false);
  assert.equal(ok({ origin: 'null' }), false, 'sandboxed iframe / file://');
  assert.equal(ok({ origin: 'https://evil.example' }), false);
});

test('error mapping to Dutch HTTP errors', () => {
  const as = (e: unknown) => {
    const m = toHttpError(e);
    assert.ok(m instanceof HttpError, `expected HttpError for ${String(e)}`);
    return { status: m.status, message: m.message };
  };
  const own = new HttpError(404, 'Niet gevonden');
  assert.equal(toHttpError(own), own);
  assert.deepEqual(as(new ImportError('Onbekend bestandsformaat')), { status: 400, message: 'Onbekend bestandsformaat' });
  assert.equal(as(new EnableBankingError(429, 'ASPSP_RATE_LIMIT_EXCEEDED', 'Too many requests')).status, 429);
  assert.equal(as(new EnableBankingError(401, 'EXPIRED_SESSION', 'Session expired')).status, 409);
  assert.equal(as(new EnableBankingError(0, 'NETWORK', 'fetch failed')).status, 502);
  assert.match(as(new EnableBankingError(500, 'HTTP_500', 'Internal')).message, /Enable Banking/);
  assert.equal(as(Object.assign(new Error('Rekening niet gevonden'), { status: 404 })).status, 404);

  // Real SQLite constraint errors.
  const db = openMemoryDb();
  run(db, "INSERT INTO accounts (name, type, iban) VALUES ('A', 'checking', 'NL91ABNA0417164300')");
  let unique: unknown;
  try { run(db, "INSERT INTO accounts (name, type, iban) VALUES ('B', 'checking', 'NL91ABNA0417164300')"); } catch (e) { unique = e; }
  assert.equal(as(unique).status, 409);
  let check: unknown;
  try { run(db, "INSERT INTO accounts (name, type) VALUES ('C', 'piggybank')"); } catch (e) { check = e; }
  assert.equal(as(check).status, 400);

  const plain = new Error('boom');
  assert.equal(toHttpError(plain), plain, 'unknown errors stay 500');
});
