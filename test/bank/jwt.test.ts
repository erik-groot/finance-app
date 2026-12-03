import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { signEnableBankingJwt } from '../../server/bank/jwt.ts';
import { EnableBankingClient } from '../../server/bank/client.ts';
import { fakeFetch, rsaKeys } from './fake-eb.ts';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

test('JWT has the Enable Banking header and claims and verifies with the public key', () => {
  const { privateKey, publicKey } = rsaKeys();
  const jwt = signEnableBankingJwt('app-123', privateKey, 1_800_000_000, 3600);
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(decode(h), { typ: 'JWT', alg: 'RS256', kid: 'app-123' });
  assert.deepEqual(decode(p), { iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: 1_800_000_000, exp: 1_800_003_600 });
  assert.match(s, /^[A-Za-z0-9_-]+$/, 'base64url without padding');
  assert.equal(verify('sha256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')), true);

  const other = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  assert.equal(verify('sha256', Buffer.from(`${h}.${p}`), other.publicKey, Buffer.from(s, 'base64url')), false);
});

test('JWT lifetime is capped at 24 hours and the key must be RSA', () => {
  const { privateKey } = rsaKeys();
  const payload = decode(signEnableBankingJwt('app', privateKey, 1000, 10 * 86_400).split('.')[1]);
  assert.equal(payload.exp - payload.iat, 86_400);
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  assert.throws(() => signEnableBankingJwt('app', ec.privateKey), /RSA/);
  assert.throws(() => signEnableBankingJwt('', privateKey), /app-id/);
});

test('client caches the token and renews it 5 minutes before expiry', async () => {
  const { privateKey } = rsaKeys();
  let nowMs = 1_800_000_000_000;
  const fake = fakeFetch(() => ({ body: { aspsps: [] } }));
  const client = new EnableBankingClient({ appId: 'app', privateKeyPem: privateKey, fetchImpl: fake.fetch, now: () => nowMs });
  const tokens: string[] = [];
  for (const advanceMin of [0, 10, 44, 2]) { // t = 0, 10, 54, 56 minutes
    nowMs += advanceMin * 60_000;
    await client.getAspsps('NL');
    tokens.push(fake.calls.at(-1)!.headers.authorization);
  }
  assert.ok(tokens.every((t) => t.startsWith('Bearer ')));
  assert.equal(tokens[0], tokens[1]);
  assert.equal(tokens[1], tokens[2], 'still more than 5 minutes left at 54 min');
  assert.notEqual(tokens[2], tokens[3], 'renewed within the last 5 minutes');
});
