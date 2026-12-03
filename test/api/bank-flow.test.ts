// The bank linking flow through the HTTP API, against a fake Enable Banking (no network):
// POST /api/bank/connect -> bank -> GET /eb/callback -> initial sync -> status, manual sync, revoke.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppContext } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { get as dbGet, openMemoryDb, run, type Db } from '../../server/db/db.ts';
import type { BankStatus, SyncRunInfo, TransactionListResponse } from '../../shared/types.ts';

const PUBLIC_URL = 'https://mini.example-tailnet.ts.net:8445';
const OWN_IBAN = 'NL00RABO0123456789';

interface FakeCall { method: string; path: string; body: any; headers: Record<string, string> }

/** A tiny fake of the Enable Banking API. */
function fakeEnableBanking() {
  const calls: FakeCall[] = [];
  let authState: string | null = null;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, path: url.pathname, body, headers });
    assert.match(headers.authorization ?? '', /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/, 'signed JWT');

    if (method === 'GET' && url.pathname === '/aspsps') {
      return json(200, { aspsps: [{ name: 'Rabobank', country: 'NL', maximum_consent_validity: 15_552_000, psu_types: ['personal'], required_psu_headers: [] }] });
    }
    if (method === 'POST' && url.pathname === '/auth') {
      authState = body.state;
      return json(200, { url: `https://bank.example/authorize?state=${encodeURIComponent(body.state)}`, authorization_id: 'auth-1' });
    }
    if (method === 'POST' && url.pathname === '/sessions') {
      if (body.code !== 'good-code') return json(400, { code: 'INVALID_CODE', message: 'Invalid code' });
      return json(200, {
        session_id: 'sess-1',
        accounts: [{ uid: 'uid-1', identification_hash: 'hash-1', account_id: { iban: OWN_IBAN }, name: 'Betaalrekening', currency: 'EUR', cash_account_type: 'CACC' }],
        aspsp: { name: 'Rabobank', country: 'NL' },
        access: { valid_until: '2027-05-30T00:00:00.000Z' },
      });
    }
    if (method === 'GET' && url.pathname === '/accounts/uid-1/transactions') {
      return json(200, {
        transactions: [
          {
            entry_reference: 'ref-1', transaction_amount: { currency: 'EUR', amount: '45.12' }, credit_debit_indicator: 'DBIT',
            status: 'BOOK', booking_date: '2026-11-28', value_date: '2026-11-28', creditor: { name: 'Albert Heijn 1234' },
            remittance_information: ['Apple Pay'],
          },
          {
            entry_reference: 'ref-2', transaction_amount: { currency: 'EUR', amount: '2500.00' }, credit_debit_indicator: 'CRDT',
            status: 'BOOK', booking_date: '2026-11-25', value_date: '2026-11-25', debtor: { name: 'Voorbeeld Werkgever BV' },
            debtor_account: { iban: 'NL91ABNA0417164300' }, remittance_information: ['Salaris november'],
          },
        ],
        continuation_key: null,
      });
    }
    if (method === 'GET' && url.pathname === '/accounts/uid-1/balances') {
      return json(200, { balances: [{ balance_type: 'CLBD', balance_amount: { currency: 'EUR', amount: '3454.88' }, reference_date: '2026-11-30' }] });
    }
    if (method === 'DELETE' && url.pathname === '/sessions/sess-1') return json(200, {});
    return json(404, { code: 'NOT_FOUND', message: `No fake for ${method} ${url.pathname}` });
  }) as typeof fetch;

  return { fetchImpl, calls, state: () => authState };
}

describe('bank linking flow', () => {
  let server: Server;
  let base: string;
  let db: Db;
  let dataDir: string;
  const eb = fakeEnableBanking();

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'finance-bank-'));
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyPath = join(dataDir, 'enablebanking.pem');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 });
    const config = loadConfig({
      ...process.env,
      DEV_NO_AUTH: '1',
      DATA_DIR: dataDir,
      PUBLIC_URL,
      ENABLE_BANKING_APP_ID: 'test-app-0000',
      ENABLE_BANKING_KEY_PATH: keyPath,
      TZ: 'Europe/Amsterdam',
    });
    db = openMemoryDb();
    // Extra context fields are test seams of the bank module (fake fetch; wait for the whole initial sync).
    const ctx = { db, config, fetchImpl: eb.fetchImpl, callbackWaitMs: Infinity } as AppContext;
    ({ server } = createApp(ctx));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('status before linking: configured, with the redirect URL to register', async () => {
    const s = (await (await fetch(`${base}/api/bank/status`)).json()) as BankStatus;
    assert.equal(s.configured, true);
    assert.equal(s.keyPresent, true);
    assert.equal(s.redirectUrl, `${PUBLIC_URL}/eb/callback`);
    assert.deepEqual(s.connections, []);
  });

  it('connect returns the bank URL; the callback links the account and syncs', async () => {
    const res = await fetch(`${base}/api/bank/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 200, await res.clone().text());
    const { url } = (await res.json()) as { url: string };
    assert.match(url, /^https:\/\/bank\.example\/authorize/);
    const auth = eb.calls.find((c) => c.path === '/auth')!;
    assert.equal(auth.body.redirect_url, `${PUBLIC_URL}/eb/callback`);
    const state = eb.state()!;
    assert.ok(state && state.length >= 32);

    // A wrong code: back to the app with an error, and the state is used up.
    const wrong = await fetch(`${base}/eb/callback?code=bad-code&state=${state}`, { redirect: 'manual' });
    assert.equal(wrong.status, 302);
    assert.match(wrong.headers.get('location') ?? '', /^\/#\/settings\/bank\?error=/);

    // Start again and complete it.
    await fetch(`${base}/api/bank/connect`, { method: 'POST', body: '{}' });
    const state2 = eb.state()!;
    assert.notEqual(state2, state);
    const cb = await fetch(`${base}/eb/callback?code=good-code&state=${state2}`, {
      redirect: 'manual',
      headers: { 'X-Forwarded-For': '100.64.0.7', 'User-Agent': 'TestBrowser/1.0', 'Tailscale-User-Login': 'tester@example.test' },
    });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/#/settings/bank?linked=1');

    // The same state cannot be replayed.
    const replay = await fetch(`${base}/eb/callback?code=good-code&state=${state2}`, { redirect: 'manual' });
    assert.match(replay.headers.get('location') ?? '', /^\/#\/settings\/bank\?error=/);

    const s = (await (await fetch(`${base}/api/bank/status`)).json()) as BankStatus;
    const active = s.connections.filter((c) => c.status === 'active');
    assert.equal(active.length, 1);
    assert.equal(active[0].accounts.length, 1);
    assert.equal(active[0].accounts[0].iban, OWN_IBAN);
    const accountId = active[0].accounts[0].accountId;
    assert.ok(accountId);
    assert.ok(s.recentRuns.some((r) => r.trigger === 'initial' && r.status === 'ok'), JSON.stringify(s.recentRuns));

    const txs = (await (await fetch(`${base}/api/transactions?accountId=${accountId}`)).json()) as TransactionListResponse;
    assert.equal(txs.total, 2);
    assert.ok(txs.items.every((t) => t.source === 'bank'));
    assert.deepEqual(txs.items.map((t) => t.amountCents).sort((a, b) => a - b), [-4512, 250000]);
  });

  it('a denied consent at the bank removes the pending attempt', async () => {
    await fetch(`${base}/api/bank/connect`, { method: 'POST', body: '{}' });
    const state = eb.state()!;
    assert.ok(dbGet(db, "SELECT 1 AS x FROM bank_connections WHERE status = 'pending' AND auth_state = ?", state));
    const r = await fetch(`${base}/eb/callback?error=access_denied&state=${state}`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    const msg = new URLSearchParams((r.headers.get('location') ?? '').split('?')[1]).get('error');
    assert.equal(msg, 'Het koppelen is geannuleerd bij de bank.');
    assert.equal(dbGet(db, 'SELECT 1 AS x FROM bank_connections WHERE auth_state = ?', state), undefined);
  });

  it('manual sync forwards PSU headers and returns the runs', async () => {
    const before = eb.calls.length;
    const r = await fetch(`${base}/api/bank/sync`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '100.64.0.7', 'User-Agent': 'TestBrowser/1.0', 'Sec-Fetch-Site': 'same-origin', 'Tailscale-User-Login': 'tester@example.test' },
    });
    assert.equal(r.status, 200, await r.clone().text());
    const runs = (await r.json()) as SyncRunInfo[];
    assert.equal(runs.length, 1);
    assert.equal(runs[0].trigger, 'manual');
    assert.equal(runs[0].status, 'ok', runs[0].message ?? '');
    assert.equal(runs[0].newTransactions, 0, 'nothing new: dedup on entry_reference');
    const txCall = eb.calls.slice(before).find((c) => c.path === '/accounts/uid-1/transactions');
    assert.ok(txCall, 'transactions fetched');
    assert.equal(txCall!.headers['psu-ip-address'], '100.64.0.7');
  });

  it('revoke closes the session and marks the connection revoked', async () => {
    const id = (dbGet<{ id: number }>(db, "SELECT id FROM bank_connections WHERE status = 'active'"))!.id;
    const r = await fetch(`${base}/api/bank/connections/${id}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    assert.ok(eb.calls.some((c) => c.method === 'DELETE' && c.path === '/sessions/sess-1'));
    const s = (await (await fetch(`${base}/api/bank/status`)).json()) as BankStatus;
    assert.equal(s.connections.find((c) => c.id === id)?.status, 'revoked');
    // Imported history stays.
    assert.equal(dbGet<{ n: number }>(db, "SELECT COUNT(*) AS n FROM transactions WHERE source = 'bank'")!.n, 2);
    run(db, 'SELECT 1'); // db still usable
  });
});
