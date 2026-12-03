// Regression tests for review findings on the bank sync (resume after partial fetch, IBAN adoption,
// end-of-day balances, partial pending sets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run } from '../../server/db/db.ts';
import type { BankContext } from '../../server/bank/context.ts';
import { adoptIbanFromTransactions, syncConnection, syncDateFrom, toEndOfDayBalance } from '../../server/bank/sync.ts';
import { addAccount, addTx, testDb } from '../helpers.ts';
import { PSU, RABO_ASPSP, ebTx as ebTxRaw, fakeFetch, ingestSpy, testConfig, type FakeHandler } from './fake-eb.ts';

const ebTx = (o: Record<string, unknown> = {}): any => ebTxRaw(o);

const OWN = 'NL00RABO0123456789';

function setup(handler: FakeHandler, iban: string | null = OWN) {
  const db = testDb();
  const connId = run(
    db,
    `INSERT INTO bank_connections (aspsp_name, aspsp_country, session_id, status, valid_until, accounts_json, history_fetched, created_at)
     VALUES ('Rabobank', 'NL', 'sess-1', 'active', '2027-05-30T10:00:00.000Z', '[]', 1, '2026-11-01T10:00:00.000Z')`,
  ).lastInsertRowid;
  const accountId = addAccount(db, { name: 'Rabo', iban });
  run(db, 'UPDATE accounts SET eb_connection_id = ?, eb_account_uid = ?, eb_identification_hash = ? WHERE id = ?', connId, 'uid-1', 'hash-1', accountId);
  const fake = fakeFetch(handler);
  const spy = ingestSpy();
  const ctx: BankContext = { db, config: testConfig(), fetchImpl: fake.fetch, now: () => new Date('2026-12-01T09:00:00Z'), ingestImpl: spy.fn };
  return { db, ctx, connId, accountId, calls: fake.calls, spy };
}

test('a failed second page leaves a resume point, so the next sync asks for the same window again', async () => {
  let fail = true;
  const s = setup((call) => {
    if (call.path === '/aspsps') return { body: { aspsps: [RABO_ASPSP] } };
    if (call.path.endsWith('/transactions')) {
      if (!call.query.get('continuation_key')) return { body: { transactions: [ebTx({ entry_reference: 'NEW', booking_date: '2026-12-01' })], continuation_key: 'p2' } };
      if (fail) return { status: 500, body: { error: 'ASPSP_ERROR', message: 'boom' } };
      return { body: { transactions: [ebTx({ entry_reference: 'OLD', booking_date: '2026-11-15' })] } };
    }
    if (call.path.endsWith('/balances')) return { body: { balances: [] } };
    return { status: 404, body: {} };
  });
  addTx(s.db, { accountId: s.accountId, date: '2026-11-20', cents: -100, source: 'bank' });
  assert.equal(syncDateFrom(s.db, s.accountId, '2026-12-01'), '2026-11-13');

  const r1 = await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(r1.status, 'error');
  // Simulate the partial page landing (the spy does not write rows): the newest booked date jumps to today.
  addTx(s.db, { accountId: s.accountId, date: '2026-12-01', cents: -100, source: 'bank' });
  assert.equal(syncDateFrom(s.db, s.accountId, '2026-12-01'), '2026-11-13', 'resume point keeps the old window');

  fail = false;
  const r2 = await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(r2.status, 'ok');
  assert.equal(syncDateFrom(s.db, s.accountId, '2026-12-01'), '2026-11-24', 'complete fetch clears the resume point');
});

test('partial fetch is marked pendingComplete=false; empty partial batches are skipped', async () => {
  const s = setup((call) => {
    if (call.path === '/aspsps') return { body: { aspsps: [RABO_ASPSP] } };
    if (call.path.endsWith('/transactions')) {
      if (!call.query.get('continuation_key')) return { body: { transactions: [ebTx({ entry_reference: 'A' })], continuation_key: 'p2' } };
      return { status: 500, body: { error: 'ASPSP_ERROR' } };
    }
    return { status: 404, body: {} };
  });
  await syncConnection(s.ctx, s.connId, 'manual', PSU);
  assert.equal(s.spy.batches.length, 1);
  assert.equal(s.spy.batches[0].data[0].pendingComplete, false);
});

test('an account without IBAN adopts the IBAN of an existing CSV account and moves the bank link there', () => {
  const db = testDb();
  const csvId = addAccount(db, { name: 'Betaalrekening (CSV)', iban: OWN });
  const ebId = addAccount(db, { name: 'Rabo Betaalrekening', iban: null });
  run(db, `INSERT INTO bank_connections (id, aspsp_name, aspsp_country, status) VALUES (7, 'Rabobank', 'NL', 'active')`);
  run(db, 'UPDATE accounts SET eb_connection_id = 7, eb_account_uid = ?, eb_identification_hash = ? WHERE id = ?', 'uid-1', 'hash-1', ebId);
  const txs = [
    ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: 'NL00 RABO 0123 4567 89' } }),
    ebTx({ credit_debit_indicator: 'CRDT', creditor_account: { iban: OWN } }),
  ];
  const a = adoptIbanFromTransactions(db, { id: ebId, name: 'Rabo Betaalrekening', type: 'checking', iban: null, currency: 'EUR', uid: 'uid-1', hash: 'hash-1' } as any, txs);
  assert.equal(a.id, csvId);
  assert.equal(a.iban, OWN);
  const accs = all<any>(db, 'SELECT id, iban, eb_identification_hash, eb_connection_id FROM accounts ORDER BY id').map((r) => ({ ...r }));
  assert.deepEqual(accs, [{ id: csvId, iban: OWN, eb_identification_hash: 'hash-1', eb_connection_id: 7 }], 'empty auto-created account removed');
});

test('IBAN adoption needs two agreeing rows and never guesses from conflicting data', () => {
  const db = testDb();
  const ebId = addAccount(db, { name: 'Rabo', iban: null });
  const base = { id: ebId, name: 'Rabo', type: 'checking', iban: null, currency: 'EUR', uid: 'u', hash: 'h' } as any;
  assert.equal(adoptIbanFromTransactions(db, base, [ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: OWN } })]).iban, null);
  const conflicting = [ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: OWN } }), ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: 'NL91ABNA0417164300' } })];
  assert.equal(adoptIbanFromTransactions(db, base, conflicting).iban, null);
  const ok = [ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: OWN } }), ebTx({ credit_debit_indicator: 'DBIT', debtor_account: { iban: OWN } })];
  assert.equal(adoptIbanFromTransactions(db, base, ok).iban, OWN);
  assert.equal(get<any>(db, 'SELECT iban FROM accounts WHERE id = ?', ebId).iban, OWN);
});

test('a balance dated today is stored as yesterday close minus today bookings', () => {
  const txs = [
    { bookingDate: '2026-12-01', amountCents: -2500, status: 'booked' },
    { bookingDate: '2026-12-01', amountCents: -4000, status: 'booked' },
    { bookingDate: '2026-12-01', amountCents: -999, status: 'pending' },
    { bookingDate: '2026-11-30', amountCents: -100, status: 'booked' },
  ] as any;
  assert.deepEqual(toEndOfDayBalance({ date: '2026-12-01', balanceCents: 100000 }, txs, '2026-12-01'), { date: '2026-11-30', balanceCents: 106500 });
  assert.deepEqual(toEndOfDayBalance({ date: '2026-11-30', balanceCents: 5 }, txs, '2026-12-01'), { date: '2026-11-30', balanceCents: 5 });
});
