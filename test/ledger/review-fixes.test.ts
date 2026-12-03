// Regression tests for review findings in ingest / categorisation / balances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../../server/db/db.ts';
import { ingest } from '../../server/ledger/ingest.ts';
import { patchTransaction } from '../../server/ledger/transactions.ts';
import { balanceOn } from '../../server/ledger/balances.ts';
import type { NormalizedTx, ParsedAccountData } from '../../server/contracts.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const IBAN = 'NL00RABO0123456789';

function tx(o: Partial<NormalizedTx> & { externalId: string; amountCents: number; bookingDate: string }): NormalizedTx {
  return { currency: 'EUR', description: 'Test', status: 'booked', raw: {}, ...o };
}
const acct = (txs: NormalizedTx[], ref: ParsedAccountData['ref'] = { kind: 'iban', key: IBAN, type: 'checking', currency: 'EUR' }): ParsedAccountData[] => [
  { ref, transactions: txs, balances: [] },
];

test('a row without Volgnr (raboh:) and the same booking later with a Volgnr (rabo:) are one transaction', () => {
  const db = testDb();
  const first = ingest(db, acct([tx({ externalId: `raboh:${IBAN}:2026-10-01:-1234:abc#1`, bookingDate: '2026-10-01', amountCents: -1234, counterpartyName: 'Bakker' })]), { source: 'csv' });
  assert.equal(first.rowsNew, 1);
  const second = ingest(db, acct([tx({ externalId: `rabo:${IBAN}:12001`, bookingDate: '2026-10-01', amountCents: -1234, counterpartyName: 'Bakker' })]), { source: 'csv' });
  assert.equal(second.rowsNew, 0);
  assert.equal(second.rowsDuplicate, 1);
});

test('the same external id with a different amount is kept as a separate transaction, with a warning', () => {
  const db = testDb();
  const ref = { kind: 'card' as const, key: '9876', type: 'credit_card' as const, currency: 'EUR' };
  ingest(db, acct([tx({ externalId: 'cc:P8', bookingDate: '2026-10-12', amountCents: -750 })], ref), { source: 'csv' });
  const r = ingest(db, acct([tx({ externalId: 'cc:P8', bookingDate: '2026-10-12', amountCents: -1500 })], ref), { source: 'csv' });
  assert.equal(r.rowsNew, 1);
  assert.ok(r.warnings.some((w) => /andere bedrag|ander bedrag/.test(w)));
  const amounts = all<{ amount_cents: number }>(db, 'SELECT amount_cents FROM transactions ORDER BY amount_cents').map((x) => x.amount_cents);
  assert.deepEqual(amounts, [-1500, -750]);
  // Re-importing the second file again is a duplicate, not a third row.
  const again = ingest(db, acct([tx({ externalId: 'cc:P8', bookingDate: '2026-10-12', amountCents: -1500 })], ref), { source: 'csv' });
  assert.equal(again.rowsNew, 0);
});

test('"apply to similar" never turns detected transfers into expenses', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: IBAN });
  const fees = addCategory(db, 'Bankkosten');
  const transfer = addTx(db, { accountId: checking, date: '2026-10-26', cents: -48306, counterpartyName: 'Rabobank', merchantKey: 'rabobank', isTransfer: true });
  const fee = addTx(db, { accountId: checking, date: '2026-10-01', cents: -350, counterpartyName: 'Rabobank', merchantKey: 'rabobank' });
  const res = patchTransaction(db, fee, { categoryId: fees, applyToSimilar: true });
  assert.equal(res.updatedSimilar, 0);
  const t = get<{ is_transfer: number; category_id: number | null }>(db, 'SELECT is_transfer, category_id FROM transactions WHERE id = ?', transfer)!;
  assert.equal(t.is_transfer, 1);
  assert.equal(t.category_id, null);
});

test('a credit card balance without a snapshot is flagged as estimated', () => {
  const db = testDb();
  const card = addAccount(db, { type: 'credit_card', cardLast4: '9876' });
  addTx(db, { accountId: card, date: '2026-10-03', cents: -3480 });
  const b = balanceOn(db, card, '2026-11-01');
  assert.equal(b.cents, -3480);
  assert.equal(b.estimated, true);
});
