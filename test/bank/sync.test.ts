import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../../server/db/db.ts';
import type { BankContext } from '../../server/bank/context.ts';
import {
  EXPIRED_MESSAGE, backoffUntil, syncAll, syncConnection, syncDateFrom, unattendedAllowance, unattendedCallsUsed,
} from '../../server/bank/sync.ts';
import { addAccount, addTx, testDb } from '../helpers.ts';
import { PSU, RABO_ASPSP, bankCalls, ebTx, fakeFetch, ingestSpy, testConfig, type FakeHandler } from './fake-eb.ts';

const OWN = 'NL00RABO0123456789';
const DAY1 = '2026-12-01';

/** Default fake bank: one transaction page and a closing booked balance. */
const okBank: FakeHandler = (call) => {
  if (call.path === '/aspsps') return { body: { aspsps: [RABO_ASPSP] } };
  if (call.path.endsWith('/transactions')) return { body: { transactions: [ebTx()] } };
  if (call.path.endsWith('/balances')) return { body: { balances: [{ balance_type: 'CLBD', balance_amount: { amount: '1000.00', currency: 'EUR' }, reference_date: '2026-11-30' }] } };
  return { status: 404, body: { message: 'not found' } };
};

function setup(o: { now: string; handler?: FakeHandler; historyFetched?: boolean; createdAt?: string; validUntil?: string }) {
  const db = testDb();
  const config = testConfig();
  const connId = run(
    db,
    `INSERT INTO bank_connections (aspsp_name, aspsp_country, session_id, status, valid_until, accounts_json, history_fetched, created_at)
     VALUES ('Rabobank', 'NL', 'sess-1', 'active', ?, ?, ?, ?)`,
    o.validUntil ?? '2027-05-30T10:00:00.000Z',
    JSON.stringify([{ uid: 'uid-1', identification_hash: 'hash-1', account_id: { iban: OWN }, currency: 'EUR' }]),
    o.historyFetched === false ? 0 : 1,
    o.createdAt ?? '2026-11-01T10:00:00.000Z',
  ).lastInsertRowid;
  const accountId = addAccount(db, { name: 'Rabo Betaalrekening ...6789', iban: OWN });
  run(db, 'UPDATE accounts SET eb_connection_id = ?, eb_account_uid = ?, eb_identification_hash = ? WHERE id = ?', connId, 'uid-1', 'hash-1', accountId);
  let now = new Date(o.now);
  const fake = fakeFetch(o.handler ?? okBank);
  const spy = ingestSpy();
  const ctx: BankContext = { db, config, fetchImpl: fake.fetch, now: () => now, ingestImpl: spy.fn };
  return { db, ctx, connId, accountId, calls: fake.calls, spy, setNow: (iso: string) => { now = new Date(iso); } };
}

test('allowance keeps budget for later slots but always allows one call per account', () => {
  assert.equal(unattendedAllowance('scheduled', 4, 1, 2), 2);
  assert.equal(unattendedAllowance('scheduled', 2, 1, 1), 1);
  assert.equal(unattendedAllowance('scheduled', 1, 1, 0), 1);
  assert.equal(unattendedAllowance('scheduled', 4, 2, 2), 2);
  assert.equal(unattendedAllowance('scheduled', 0, 1, 0), 0);
  assert.equal(unattendedAllowance('manual', 3, 1, 2), 3);
  assert.equal(unattendedAllowance('initial', 4, 1, 2), 4);
});

test('unattended calls never exceed 4 per connection per day', async () => {
  const s = setup({ now: '2026-12-01T06:15:00Z' }); // 07:15 local, two slots left today

  const r1 = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r1.status, 'ok');
  assert.equal(r1.newTransactions, 1);
  assert.equal(bankCalls(s.calls).length, 2, 'transactions + balances');
  assert.deepEqual(s.spy.batches[0].data[0].balances, [{ date: '2026-11-30', balanceCents: 100000 }]);
  assert.equal(s.spy.batches[0].opts.source, 'bank');
  assert.equal(s.spy.batches[0].data[0].ref.kind, 'eb');
  assert.equal(s.spy.batches[0].data[0].ref.key, 'hash-1');

  s.setNow('2026-12-01T12:15:00Z');
  const r2 = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r2.status, 'ok');
  assert.equal(bankCalls(s.calls).length, 3, 'only transactions: the last call is kept for 19:15');
  assert.deepEqual(s.spy.batches[1].data[0].balances, []);

  s.setNow('2026-12-01T18:15:00Z');
  assert.equal((await syncConnection(s.ctx, s.connId, 'scheduled')).status, 'ok');
  assert.equal(unattendedCallsUsed(s.db, s.connId, DAY1), 4);

  s.setNow('2026-12-01T20:00:00Z');
  const r4 = await syncConnection(s.ctx, s.connId, 'manual', null);
  assert.equal(r4.status, 'rate_limited');
  assert.match(r4.message ?? '', /Daglimiet/);
  assert.equal(bankCalls(s.calls).length, 4, 'no call made without budget');

  s.setNow('2026-12-02T06:15:00Z');
  assert.equal((await syncConnection(s.ctx, s.connId, 'scheduled')).status, 'ok');
  assert.equal(bankCalls(s.calls).length, 6, 'the budget resets on the next local day');
});

test('budget running out during pagination keeps the partial data and reports rate_limited', async () => {
  const pages: Record<string, { transactions: unknown[]; continuation_key?: string }> = {
    '': { transactions: [ebTx({ entry_reference: 'P1' })], continuation_key: 'k1' },
    k1: { transactions: [ebTx({ entry_reference: 'P2' })], continuation_key: 'k2' },
    k2: { transactions: [ebTx({ entry_reference: 'P3' })] },
  };
  const s = setup({
    now: '2026-12-01T15:00:00Z',
    handler: (call) => (call.path.endsWith('/transactions') ? { body: pages[call.query.get('continuation_key') ?? ''] } : okBank(call)),
  });
  run(s.db, 'INSERT INTO settings (key, value) VALUES (?, ?)', `eb.unattended.${s.connId}`, JSON.stringify({ day: DAY1, count: 2 }));
  const r = await syncConnection(s.ctx, s.connId, 'manual', null);
  assert.equal(r.status, 'rate_limited');
  assert.equal(r.newTransactions, 2);
  assert.match(r.message ?? '', /Niet alle transacties/);
  assert.deepEqual(s.spy.batches[0].data[0].transactions.map((t) => t.externalId), ['eb:P1', 'eb:P2']);
  assert.equal(unattendedCallsUsed(s.db, s.connId, DAY1), 4);
  assert.equal(get<{ n: number }>(s.db, 'SELECT history_fetched AS n FROM bank_connections WHERE id = ?', s.connId)!.n, 1);
});

test('user-present syncs send only the required PSU headers and do not use the budget', async () => {
  const s = setup({ now: '2026-12-01T09:00:00Z' });
  for (let i = 0; i < 6; i++) assert.equal((await syncConnection(s.ctx, s.connId, 'manual', PSU)).status, 'ok');
  assert.equal(unattendedCallsUsed(s.db, s.connId, DAY1), 0);
  assert.equal(s.calls.filter((c) => c.path === '/aspsps').length, 1, 'ASPSP info is cached');
  const bank = bankCalls(s.calls);
  assert.equal(bank.length, 12);
  for (const c of bank) {
    assert.equal(c.headers['psu-ip-address'], '100.64.0.7');
    assert.equal(c.headers['psu-user-agent'], 'Mozilla/5.0 (test)');
    assert.equal(c.headers['psu-accept-language'], undefined, 'not in required_psu_headers');
  }
});

test('a PSU header error is retried once without headers, which counts as unattended', async () => {
  const s = setup({
    now: '2026-12-01T09:00:00Z',
    handler: (call) => (call.headers['psu-ip-address'] && call.path.startsWith('/accounts')
      ? { status: 422, body: { error: 'PSU_HEADER_NOT_PROVIDED', message: 'PSU header missing' } }
      : okBank(call)),
  });
  const r = await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(r.status, 'ok');
  assert.match(r.message ?? '', /apparaatgegevens/);
  const bank = bankCalls(s.calls);
  assert.deepEqual(bank.map((c) => [c.path.split('/').pop(), !!c.headers['psu-ip-address']]), [
    ['transactions', true], ['transactions', false], ['balances', false],
  ]);
  assert.equal(unattendedCallsUsed(s.db, s.connId, DAY1), 2);
});

test('EXPIRED_SESSION marks the connection expired', async () => {
  const s = setup({
    now: '2026-12-01T09:00:00Z',
    handler: (call) => (call.path.startsWith('/accounts') ? { status: 401, body: { code: 401, error: 'EXPIRED_SESSION', message: 'Session expired' } } : okBank(call)),
  });
  const r = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r.status, 'error');
  assert.equal(r.message, EXPIRED_MESSAGE);
  const conn = get<{ status: string; last_error: string }>(s.db, 'SELECT status, last_error FROM bank_connections WHERE id = ?', s.connId)!;
  assert.equal(conn.status, 'expired');
  assert.equal(conn.last_error, EXPIRED_MESSAGE);
  assert.deepEqual(await syncAll(s.ctx, 'scheduled'), [], 'expired connections are not synced');
});

test('403 CONSENT-INVALID also expires the connection', async () => {
  const s = setup({
    now: '2026-12-01T09:00:00Z',
    handler: (call) => (call.path.endsWith('/balances') ? { status: 403, text: '{"message":"Forbidden","detail":"CONSENT-INVALID"}' } : okBank(call)),
  });
  const r = await syncConnection(s.ctx, s.connId, 'manual', null);
  assert.equal(r.status, 'error');
  assert.equal(r.newTransactions, 1, 'transactions fetched before the failure are stored');
  assert.equal(get<{ status: string }>(s.db, 'SELECT status FROM bank_connections WHERE id = ?', s.connId)!.status, 'expired');
});

test('429 from the bank gives a rate_limited run and keeps the connection active', async () => {
  const s = setup({
    now: '2026-12-01T09:00:00Z',
    handler: (call) => (call.path.startsWith('/accounts') ? { status: 429, body: { error: 'ASPSP_RATE_LIMIT_EXCEEDED', message: 'Too many requests' } } : okBank(call)),
  });
  const r = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r.status, 'rate_limited');
  assert.equal(get<{ status: string }>(s.db, 'SELECT status FROM bank_connections WHERE id = ?', s.connId)!.status, 'active');
  assert.equal(backoffUntil(s.db, s.connId), null);
});

test('bank errors back off scheduled syncs; manual syncs still run and success clears the backoff', async () => {
  let fail = true;
  const s = setup({
    now: '2026-12-01T06:15:00Z',
    handler: (call) => (fail && call.path.startsWith('/accounts') ? { status: 500, body: { error: 'ASPSP_ERROR', message: 'Bank storing' } } : okBank(call)),
  });
  const r = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r.status, 'error');
  assert.match(r.message ?? '', /Bank storing/);
  assert.equal(backoffUntil(s.db, s.connId)?.toISOString(), '2026-12-01T07:15:00.000Z');
  assert.match(get<{ last_error: string }>(s.db, 'SELECT last_error FROM bank_connections WHERE id = ?', s.connId)!.last_error, /Bank storing/);

  s.setNow('2026-12-01T06:45:00Z');
  assert.deepEqual(await syncAll(s.ctx, 'scheduled'), []);
  fail = false;
  const manual = await syncAll(s.ctx, 'manual', PSU);
  assert.equal(manual.length, 1);
  assert.equal(manual[0].status, 'ok');
  assert.equal(backoffUntil(s.db, s.connId), null);
  assert.equal(get<{ last_error: string | null }>(s.db, 'SELECT last_error FROM bank_connections WHERE id = ?', s.connId)!.last_error, null);
});

test('regular syncs start 7 days before the newest booked transaction, within the 90-day window', async () => {
  const s = setup({ now: '2026-12-01T09:00:00Z' });
  assert.equal(syncDateFrom(s.db, s.accountId, DAY1), '2026-09-03');
  addTx(s.db, { accountId: s.accountId, date: '2026-01-05', cents: -100, source: 'bank' });
  assert.equal(syncDateFrom(s.db, s.accountId, DAY1), '2026-09-03');
  addTx(s.db, { accountId: s.accountId, date: '2026-12-01', cents: -100, source: 'csv' }); // CSV rows don't move the window
  assert.equal(syncDateFrom(s.db, s.accountId, DAY1), '2026-09-03');
  addTx(s.db, { accountId: s.accountId, date: '2026-11-28', cents: -100, source: 'bank' });
  addTx(s.db, { accountId: s.accountId, date: '2026-11-30', cents: -100, status: 'pending', source: 'bank' });
  assert.equal(syncDateFrom(s.db, s.accountId, DAY1), '2026-11-21');

  await syncConnection(s.ctx, s.connId, 'manual', PSU);
  const txCall = bankCalls(s.calls).find((c) => c.path.endsWith('/transactions'))!;
  assert.equal(txCall.query.get('date_from'), '2026-11-21');
  assert.equal(txCall.query.get('strategy'), 'default');
});

test('full history (strategy=longest) only shortly after authorisation', async () => {
  const fresh = setup({ now: '2026-12-01T10:30:00Z', historyFetched: false, createdAt: '2026-12-01T10:00:00.000Z' });
  await syncConnection(fresh.ctx, fresh.connId, 'manual', PSU);
  const q = bankCalls(fresh.calls).find((c) => c.path.endsWith('/transactions'))!.query;
  assert.equal(q.get('strategy'), 'longest');
  assert.equal(q.get('date_from'), null);
  assert.equal(get<{ n: number }>(fresh.db, 'SELECT history_fetched AS n FROM bank_connections WHERE id = ?', fresh.connId)!.n, 1);

  const late = setup({ now: '2026-12-01T13:00:00Z', historyFetched: false, createdAt: '2026-12-01T10:00:00.000Z' });
  await syncConnection(late.ctx, late.connId, 'manual', PSU);
  assert.equal(bankCalls(late.calls).find((c) => c.path.endsWith('/transactions'))!.query.get('strategy'), 'default');
});

test('a consent past valid_until is marked expired without calling the bank', async () => {
  const s = setup({ now: '2026-12-01T09:00:00Z', validUntil: '2026-11-30T09:00:00.000Z' });
  const r = await syncConnection(s.ctx, s.connId, 'scheduled');
  assert.equal(r.status, 'error');
  assert.equal(bankCalls(s.calls).length, 0);
  assert.equal(get<{ status: string }>(s.db, 'SELECT status FROM bank_connections WHERE id = ?', s.connId)!.status, 'expired');
});

test('concurrent syncs of one connection share the run in progress', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const s = setup({
    now: '2026-12-01T09:00:00Z',
    handler: async (call) => {
      if (call.path.endsWith('/transactions')) await gate;
      return okBank(call);
    },
  });
  const first = syncConnection(s.ctx, s.connId, 'manual', PSU);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const second = await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(second.status, 'running');
  release();
  const done = await first;
  assert.equal(done.id, second.id);
  assert.equal(done.status, 'ok');
  assert.equal(bankCalls(s.calls).filter((c) => c.path.endsWith('/transactions')).length, 1);
});

test('ingest failures are reported on the run', async () => {
  const s = setup({ now: '2026-12-01T09:00:00Z' });
  s.ctx.ingestImpl = () => { throw new Error('schijf vol'); };
  const r = await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(r.status, 'error');
  assert.match(r.message ?? '', /Opslaan van de banktransacties is mislukt: schijf vol/);
  assert.notEqual(r.finishedAt, null);
});
