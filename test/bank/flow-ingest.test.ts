// Full linking flow against the real ledger ingest (server/ledger/ingest.ts). Skipped while that module
// does not exist yet; flow.test.ts covers the same flow with a recording ingest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../../server/db/db.ts';
import type { BankContext } from '../../server/bank/context.ts';
import { handleBankCallback, startBankAuth } from '../../server/bank/flow.ts';
import { syncConnection } from '../../server/bank/sync.ts';
import { testDb } from '../helpers.ts';
import { PSU, RABO_ASPSP, ebTx, fakeFetch, testConfig, type FakeCall } from './fake-eb.ts';

const IBAN = 'NL00RABO0123456789';

let ingestAvailable = true;
try {
  await import('../../server/ledger/ingest.ts');
} catch {
  ingestAvailable = false;
}

function bank(txs: () => unknown[]) {
  return (call: FakeCall) => {
    if (call.path === '/aspsps') return { body: { aspsps: [RABO_ASPSP] } };
    if (call.path === '/auth') return { body: { url: 'https://tilisy.enablebanking.com/welcome', authorization_id: 'a' } };
    if (call.path === '/sessions') return { body: { session_id: 'sess-real', accounts: [{ uid: 'uid-real', identification_hash: 'hash-real', account_id: { iban: IBAN }, currency: 'EUR' }], access: { valid_until: '2027-05-29T09:00:00.000Z' } } };
    if (call.path.endsWith('/transactions')) return { body: { transactions: txs() } };
    if (call.path.endsWith('/balances')) return { body: { balances: [{ balance_type: 'CLBD', balance_amount: { amount: '1500.25', currency: 'EUR' }, reference_date: '2026-11-30' }] } };
    return { status: 404, body: {} };
  };
}

test('linking stores transactions and the balance through the real ingest, idempotently', { skip: !ingestAvailable && 'server/ledger/ingest.ts is not available yet' }, async () => {
  const db = testDb();
  let txs: unknown[] = [
    ebTx({ entry_reference: 'R1', booking_date: '2026-11-27', transaction_amount: { amount: '19.99', currency: 'EUR' } }),
    ebTx({ entry_reference: 'R2', booking_date: '2026-11-28', credit_debit_indicator: 'CRDT', transaction_amount: { amount: '2500.00', currency: 'EUR' }, debtor: { name: 'Werkgever Test BV' }, debtor_account: { iban: 'NL02RABO0300065264' } }),
    ebTx({ entry_reference: null, status: 'PDNG', booking_date: '2026-11-30', transaction_amount: { amount: '3.50', currency: 'EUR' }, creditor: { name: 'Koffiebar Test' } }),
  ];
  const fake = fakeFetch(bank(() => txs));
  let now = new Date('2026-12-01T10:00:00Z');
  const ctx: BankContext = { db, config: testConfig(), fetchImpl: fake.fetch, now: () => now, callbackWaitMs: Infinity };

  await startBankAuth(ctx);
  const state = fake.calls.find((c) => c.path === '/auth')!.body.state;
  const { connectionId } = await handleBankCallback(ctx, 'code', state, PSU);

  const accounts = all<any>(db, 'SELECT * FROM accounts');
  assert.equal(accounts.length, 1, 'ingest resolved the account the callback linked');
  const accountId = accounts[0].id;
  const rows = all<any>(db, 'SELECT external_id, amount_cents, status, source FROM transactions WHERE account_id = ? ORDER BY booking_date', accountId);
  assert.deepEqual(rows.map((r) => [r.external_id.split(':')[0], r.amount_cents, r.status, r.source]), [
    ['eb', -1999, 'booked', 'bank'], ['eb', 250000, 'booked', 'bank'], ['ebp', -350, 'pending', 'bank'],
  ]);
  const snap = get<any>(db, `SELECT * FROM balance_snapshots WHERE account_id = ? AND source = 'bank'`, accountId)!;
  assert.equal(snap.date, '2026-11-30');
  assert.equal(snap.balance_cents, 150025);

  // Next sync: the pending coffee is now booked, the rest is unchanged.
  txs = [txs[0], txs[1], ebTx({ entry_reference: 'R3', booking_date: '2026-12-01', transaction_amount: { amount: '3.50', currency: 'EUR' }, creditor: { name: 'Koffiebar Test' } })];
  now = new Date('2026-12-01T12:15:00Z');
  const run2 = await syncConnection(ctx, connectionId, 'manual', PSU);
  assert.equal(run2.status, 'ok');
  assert.equal(run2.newTransactions, 1);
  const after = all<any>(db, 'SELECT external_id, status FROM transactions WHERE account_id = ? ORDER BY booking_date', accountId);
  assert.equal(after.length, 3);
  assert.equal(after.filter((r) => r.status === 'pending').length, 0);
});
