// Linking flow with a fake Enable Banking and a recording ingest (see flow-ingest.test.ts for the real ledger).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import type { BankContext } from '../../server/bank/context.ts';
import { consentValidUntil, handleBankCallback, startBankAuth } from '../../server/bank/flow.ts';
import { bankStatus, mapConnectionAccount, revokeConnection } from '../../server/bank/status.ts';
import { addAccount, testDb } from '../helpers.ts';
import { PSU, RABO_ASPSP, bankCalls, ebTx, fakeFetch, ingestSpy, testConfig, type FakeCall } from './fake-eb.ts';

const IBAN = 'NL00RABO0123456789';

interface FakeBankState { sessions: number; deleted: string[] }

function fakeBank(state: FakeBankState, accounts: (n: number) => unknown[]) {
  return (call: FakeCall) => {
    if (call.path === '/aspsps') return { body: { aspsps: [{ name: 'ABN AMRO', country: 'NL' }, RABO_ASPSP] } };
    if (call.path === '/auth') return { body: { url: `https://tilisy.enablebanking.com/welcome?sessionid=${call.body.state.slice(0, 8)}`, authorization_id: 'auth-1' } };
    if (call.path === '/sessions' && call.method === 'POST') {
      if (call.body.code === 'bad-code') return { status: 400, body: { error: 'WRONG_AUTHORIZATION_CODE', message: 'Wrong code' } };
      state.sessions++;
      return { body: { session_id: `sess-${state.sessions}`, accounts: accounts(state.sessions), aspsp: { name: 'Rabobank', country: 'NL' }, psu_type: 'personal', access: { valid_until: '2027-05-29T09:00:00.000Z' } } };
    }
    if (call.path.startsWith('/sessions/') && call.method === 'DELETE') { state.deleted.push(call.path.split('/').pop()!); return { body: {} }; }
    if (call.path.endsWith('/transactions')) return { body: { transactions: [ebTx({ entry_reference: 'INIT-1' }), ebTx({ entry_reference: 'INIT-2', credit_debit_indicator: 'CRDT', debtor: { name: 'Test Persoon' } })] } };
    if (call.path.endsWith('/balances')) return { body: { balances: [{ balance_type: 'ITAV', balance_amount: { amount: '42.00', currency: 'EUR' } }] } };
    return { status: 404, body: { message: 'unknown' } };
  };
}

function setup(accounts: (n: number) => unknown[] = (n) => [{ uid: `uid-${n}`, identification_hash: 'hash-checking', account_id: { iban: IBAN }, currency: 'EUR', cash_account_type: 'CACC', name: 'T. Tester' }]) {
  const db = testDb();
  const config = testConfig();
  const state: FakeBankState = { sessions: 0, deleted: [] };
  const fake = fakeFetch(fakeBank(state, accounts));
  const spy = ingestSpy();
  let now = new Date('2026-12-01T10:00:00Z');
  const ctx: BankContext = { db, config, fetchImpl: fake.fetch, now: () => now, ingestImpl: spy.fn, callbackWaitMs: Infinity };
  return { db, config, ctx, state, calls: fake.calls, spy, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

async function link(s: ReturnType<typeof setup>, code = 'code-ok') {
  const { url } = await startBankAuth(s.ctx);
  const auth = s.calls.filter((c) => c.path === '/auth').at(-1)!;
  s.advance(60_000);
  const res = await handleBankCallback(s.ctx, code, auth.body.state, PSU);
  return { url, auth, res };
}

test('consent validity: ASPSP maximum capped at 180 days, minus an hour', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  assert.equal(consentValidUntil(now, 15_552_000), '2027-05-30T09:00:00.000Z');
  assert.equal(consentValidUntil(now, 400 * 86_400), '2027-05-30T09:00:00.000Z');
  assert.equal(consentValidUntil(now, 7_776_000), '2027-03-01T09:00:00.000Z');
  assert.equal(consentValidUntil(now, null), '2027-03-01T09:00:00.000Z');
});

test('startBankAuth -> handleBankCallback -> initial full-history sync', async () => {
  const s = setup();
  const { url, auth, res } = await link(s);
  assert.match(url, /^https:\/\/tilisy\.enablebanking\.com\//);
  assert.equal(auth.body.redirect_url, 'https://finance.example.test:8445/eb/callback');
  assert.equal(auth.body.aspsp.name, 'Rabobank');
  assert.equal(auth.body.psu_type, 'personal');
  assert.match(auth.body.state, /^[0-9a-f]{64}$/);
  assert.equal(auth.body.access.valid_until, '2027-05-30T09:00:00.000Z');

  const conn = get<any>(s.db, 'SELECT * FROM bank_connections WHERE id = ?', res.connectionId)!;
  assert.equal(conn.status, 'active');
  assert.equal(conn.session_id, 'sess-1');
  assert.equal(conn.auth_state, null, 'state is single use');
  assert.equal(conn.valid_until, '2027-05-29T09:00:00.000Z', 'valid_until from the session');
  assert.equal(conn.history_fetched, 1);

  const acc = get<any>(s.db, 'SELECT * FROM accounts')!;
  assert.equal(acc.name, 'Rabo Betaalrekening ...6789');
  assert.equal(acc.type, 'checking');
  assert.equal(acc.iban, IBAN);
  assert.equal(acc.eb_connection_id, res.connectionId);
  assert.equal(acc.eb_account_uid, 'uid-1');
  assert.equal(acc.eb_identification_hash, 'hash-checking');

  const txCall = bankCalls(s.calls).find((c) => c.path.endsWith('/transactions'))!;
  assert.equal(txCall.query.get('strategy'), 'longest');
  assert.equal(txCall.headers['psu-ip-address'], '100.64.0.7', 'the callback request is user-present');
  const runs = all<any>(s.db, 'SELECT * FROM sync_runs');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, 'initial');
  assert.equal(runs[0].status, 'ok');
  assert.equal(runs[0].new_transactions, 2);
  const batch = s.spy.batches[0].data[0];
  assert.deepEqual(batch.transactions.map((t) => [t.externalId, t.amountCents]), [['eb:INIT-1', -1234], ['eb:INIT-2', 1234]]);
  // A balance dated today becomes yesterday's close minus today's bookings (none today here).
  assert.deepEqual(batch.balances, [{ date: '2026-11-30', balanceCents: 4200 }]);

  // Replaying the callback fails: the state was consumed.
  await assert.rejects(handleBankCallback(s.ctx, 'code-ok', auth.body.state), (e: unknown) => e instanceof HttpError && e.status === 400);
});

test('callback validation: unknown state, expired state, failing session', async () => {
  const s = setup();
  await assert.rejects(handleBankCallback(s.ctx, 'code', 'f'.repeat(64)), /onbekend of al gebruikt/);

  await startBankAuth(s.ctx);
  const state1 = s.calls.filter((c) => c.path === '/auth').at(-1)!.body.state;
  s.advance(31 * 60_000);
  await assert.rejects(handleBankCallback(s.ctx, 'code', state1), /verlopen/);
  assert.equal(get<any>(s.db, 'SELECT status FROM bank_connections')!.status, 'error');

  await startBankAuth(s.ctx);
  const state2 = s.calls.filter((c) => c.path === '/auth').at(-1)!.body.state;
  await assert.rejects(handleBankCallback(s.ctx, 'bad-code', state2), (e: unknown) => e instanceof HttpError && e.status === 502 && /Wrong code/.test(e.message));
  assert.equal(get<any>(s.db, `SELECT status, last_error FROM bank_connections WHERE auth_state IS NULL ORDER BY id DESC`)!.status, 'error');
  assert.equal(all(s.db, 'SELECT * FROM accounts').length, 0);
});

test('PUBLIC_URL is required to start linking', async () => {
  const s = setup();
  s.ctx.config = { ...s.config, publicUrl: null };
  await assert.rejects(startBankAuth(s.ctx), (e: unknown) => e instanceof HttpError && e.status === 400 && /PUBLIC_URL/.test(e.message));
  s.ctx.config = { ...s.config, enableBanking: { ...s.config.enableBanking, appId: null } };
  await assert.rejects(startBankAuth(s.ctx), /ENABLE_BANKING_APP_ID/);
});

test('links to an existing CSV account by IBAN, and re-auth relinks by identification hash', async () => {
  const s = setup();
  const existing = addAccount(s.db, { name: 'Mijn betaalrekening', iban: IBAN });
  const first = await link(s);
  assert.equal(get<any>(s.db, 'SELECT COUNT(*) AS n FROM accounts')!.n, 1);
  assert.equal(get<any>(s.db, 'SELECT eb_account_uid FROM accounts WHERE id = ?', existing)!.eb_account_uid, 'uid-1');

  s.advance(3_600_000);
  const second = await link(s, 'code-2');
  assert.notEqual(second.res.connectionId, first.res.connectionId);
  const acc = get<any>(s.db, 'SELECT * FROM accounts WHERE id = ?', existing)!;
  assert.equal(acc.eb_account_uid, 'uid-2', 'new uid after re-consent');
  assert.equal(acc.eb_connection_id, second.res.connectionId);
  assert.equal(get<any>(s.db, 'SELECT status FROM bank_connections WHERE id = ?', first.res.connectionId)!.status, 'revoked');
  assert.deepEqual(s.state.deleted, ['sess-1'], 'old session closed at Enable Banking');
  assert.equal(get<any>(s.db, 'SELECT COUNT(*) AS n FROM accounts')!.n, 1);
});

test('Rabobank account without IBAN is created and matched on its hash later', async () => {
  const s = setup((n) => [{ uid: `uid-${n}`, identification_hash: 'hash-noiban', account_id: { iban: null, other: null }, currency: 'EUR', product: 'Betaalrekening' }]);
  await link(s);
  await link(s, 'code-2');
  const accs = all<any>(s.db, 'SELECT * FROM accounts');
  assert.equal(accs.length, 1);
  assert.equal(accs[0].iban, null);
  assert.equal(accs[0].name, 'Rabo Betaalrekening (Betaalrekening)');
  assert.equal(accs[0].eb_account_uid, 'uid-2');
  assert.equal(s.spy.batches.at(-1)!.data[0].ref.key, 'hash-noiban');
});

test('bankStatus, manual mapping and revoke', async () => {
  const s = setup();
  const { res } = await link(s);
  let st = bankStatus(s.ctx);
  assert.equal(st.configured, true);
  assert.equal(st.keyPresent, true);
  assert.equal(st.appId, 'test-app-id');
  assert.equal(st.redirectUrl, 'https://finance.example.test:8445/eb/callback');
  assert.deepEqual(st.scheduledTimes, ['07:15', '13:15', '19:15']);
  assert.equal(st.nextScheduledSync, '2026-12-01T12:15:00.000Z', 'next slot 13:15 local');
  assert.equal(st.connections.length, 1);
  const c = st.connections[0];
  assert.equal(c.status, 'active');
  assert.equal(c.daysLeft, 179);
  assert.equal(c.lastError, null);
  assert.notEqual(c.lastSyncAt, null);
  assert.deepEqual(c.accounts, [{ uid: 'uid-1', iban: IBAN, name: 'T. Tester', accountId: get<any>(s.db, 'SELECT id FROM accounts')!.id }]);
  assert.equal(st.recentRuns.length, 1);
  assert.equal(st.recentRuns[0].trigger, 'initial');

  const other = addAccount(s.db, { name: 'Andere rekening' });
  const mapped = mapConnectionAccount(s.ctx, res.connectionId, 'uid-1', other);
  assert.equal(mapped.accounts[0].accountId, other);
  assert.throws(() => mapConnectionAccount(s.ctx, res.connectionId, 'nope', other), /hoort niet bij deze koppeling/);
  assert.equal(get<any>(s.db, 'SELECT iban FROM accounts WHERE id = ?', other)!.iban, null, 'IBAN is not moved while another account has it');

  await revokeConnection(s.ctx, res.connectionId);
  assert.deepEqual(s.state.deleted, ['sess-1']);
  st = bankStatus(s.ctx);
  assert.equal(st.connections[0].status, 'revoked');
  assert.equal(st.connections[0].daysLeft, null);
  assert.equal(st.nextScheduledSync, null, 'nothing to sync');
  assert.equal(get<any>(s.db, 'SELECT eb_account_uid FROM accounts WHERE id = ?', other)!.eb_account_uid, null);
});

test('abandoned pending attempts are hidden and cleaned up', async () => {
  const s = setup();
  await startBankAuth(s.ctx);
  assert.equal(bankStatus(s.ctx).connections.length, 1);
  s.advance(31 * 60_000);
  assert.equal(bankStatus(s.ctx).connections.length, 0);
  await startBankAuth(s.ctx);
  assert.equal(get<any>(s.db, `SELECT COUNT(*) AS n FROM bank_connections`)!.n, 1, 'the expired attempt was deleted');
});

test('an unknown bank name is a Dutch 400', async () => {
  const s = setup();
  await assert.rejects(startBankAuth(s.ctx, 'Bestaat Niet Bank'), (e: unknown) => e instanceof HttpError && e.status === 400 && /niet gevonden/.test(e.message));
  assert.equal(get<any>(s.db, 'SELECT COUNT(*) AS n FROM bank_connections')!.n, 0);
});
