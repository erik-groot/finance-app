import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EnableBankingClient, EnableBankingError, isConsentEnded, isPsuHeaderError, isRateLimited, paginateTransactions, parseEbError,
} from '../../server/bank/client.ts';
import type { EbTransaction } from '../../server/bank/types.ts';
import { fakeFetch, rsaKeys, type FakeHandler } from './fake-eb.ts';

const t = (ref: string) => ({ entry_reference: ref }) as EbTransaction;

function client(handler: FakeHandler) {
  const fake = fakeFetch(handler);
  return { c: new EnableBankingClient({ appId: 'app', privateKeyPem: rsaKeys().privateKey, fetchImpl: fake.fetch }), calls: fake.calls };
}

test('follows continuation keys with the same parameters, also through an empty page', async () => {
  const pages: Record<string, { transactions: unknown[]; continuation_key?: string }> = {
    '': { transactions: [{ entry_reference: 'a' }, { entry_reference: 'b' }], continuation_key: 'k1' },
    k1: { transactions: [], continuation_key: 'k2' },
    k2: { transactions: [{ entry_reference: 'c' }] },
  };
  const { c, calls } = client((call) => ({ body: pages[call.query.get('continuation_key') ?? ''] }));
  const res = await c.getAllTransactions('uid-1', { dateFrom: '2026-11-01', strategy: 'default' }, { 'Psu-Ip-Address': '100.64.0.1' });
  assert.deepEqual(res.transactions.map((t) => t.entry_reference), ['a', 'b', 'c']);
  assert.equal(res.complete, true);
  assert.equal(res.pages, 3);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.path, '/accounts/uid-1/transactions');
    assert.equal(call.query.get('date_from'), '2026-11-01');
    assert.equal(call.query.get('strategy'), 'default');
    assert.equal(call.headers['psu-ip-address'], '100.64.0.1');
  }
  assert.deepEqual(calls.map((x) => x.query.get('continuation_key')), [null, 'k1', 'k2']);
});

test('pagination stops on a repeated key and at the page cap', async () => {
  const loop = await paginateTransactions(async (key) => ({ transactions: [t(key ?? 'first')], continuation_key: 'same' }));
  assert.equal(loop.stopReason, 'loop');
  assert.equal(loop.complete, false);
  assert.equal(loop.pages, 2);

  let n = 0;
  const capped = await paginateTransactions(async () => ({ transactions: [], continuation_key: `k${n++}` }), 5);
  assert.equal(capped.stopReason, 'max_pages');
  assert.equal(capped.pages, 5);
  assert.equal(n, 5);

  const stopped = await paginateTransactions(async (_k, i) => (i === 0 ? { transactions: [t('only')], continuation_key: 'x' } : null));
  assert.equal(stopped.stopReason, 'stopped');
  assert.equal(stopped.transactions.length, 1);
});

test('error bodies are parsed defensively and classified', async () => {
  const expired = parseEbError(401, JSON.stringify({ code: 401, error: 'EXPIRED_SESSION', message: 'Session is expired' }));
  assert.equal(expired.code, 'EXPIRED_SESSION');
  assert.equal(expired.message, 'Session is expired');
  assert.equal(isConsentEnded(expired), true);

  const consent = parseEbError(403, '{"message":"ASPSP error","detail":"CONSENT-INVALID: consent was revoked"}');
  assert.equal(consent.code, 'CONSENT_INVALID');
  assert.equal(isConsentEnded(consent), true);

  const limited = parseEbError(429, JSON.stringify({ error: 'ASPSP_RATE_LIMIT_EXCEEDED', message: 'Too many requests' }));
  assert.equal(isRateLimited(limited), true);
  assert.equal(isConsentEnded(limited), false);

  const psu = parseEbError(422, JSON.stringify({ error: 'PSU_HEADER_NOT_PROVIDED', message: 'Missing header', detail: { header: 'psu-ip-address' } }));
  assert.equal(isPsuHeaderError(psu), true);

  const plain = parseEbError(502, '<html>Bad gateway</html>');
  assert.equal(plain.code, 'HTTP_502');
  assert.equal(isConsentEnded(plain) || isRateLimited(plain), false);

  // A bad JWT is our problem, not an ended consent.
  const unauthorized = parseEbError(401, JSON.stringify({ error: 'UNAUTHORIZED', message: 'Invalid JWT' }));
  assert.equal(isConsentEnded(unauthorized), false);
});

test('client throws typed errors and network failures', async () => {
  const { c } = client(() => ({ status: 401, body: { error: 'EXPIRED_SESSION', message: 'expired' } }));
  await assert.rejects(c.getBalances('u'), (err: unknown) => err instanceof EnableBankingError && err.status === 401 && err.code === 'EXPIRED_SESSION');

  const broken = new EnableBankingClient({
    appId: 'app', privateKeyPem: rsaKeys().privateKey, fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch,
  });
  await assert.rejects(broken.getBalances('u'), (err: unknown) => err instanceof EnableBankingError && err.code === 'NETWORK_ERROR' && /niet bereikbaar/.test(err.message));
});

test('auth and session requests have the documented shape', async () => {
  const { c, calls } = client((call) => {
    if (call.path === '/auth') return { body: { url: 'https://tilisy.enablebanking.com/x', authorization_id: 'a1' } };
    if (call.path === '/sessions') return { body: { session_id: 's1', accounts: [] } };
    return { status: 200, text: '' };
  });
  await c.startAuth({ aspspName: 'Rabobank', country: 'NL', redirectUrl: 'https://h.example.test/eb/callback', state: 'st', validUntil: '2027-05-30T10:00:00.000Z' });
  await c.createSession('code-1');
  await c.deleteSession('s1');
  assert.deepEqual(calls[0].body, {
    access: { valid_until: '2027-05-30T10:00:00.000Z' },
    aspsp: { name: 'Rabobank', country: 'NL' },
    state: 'st',
    redirect_url: 'https://h.example.test/eb/callback',
    psu_type: 'personal',
  });
  assert.deepEqual(calls[1].body, { code: 'code-1' });
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].path, '/sessions/s1');
});
