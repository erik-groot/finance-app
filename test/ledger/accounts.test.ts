import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import {
  addManualSnapshot, createAccount, deleteAccount, deleteSnapshot, getAccount, listAccounts, listAccountSummaries, listSnapshots,
  normalizeIban, updateAccount,
} from '../../server/ledger/accounts.ts';
import type { AccountInput } from '../../shared/types.ts';
import { addAccount, addSnapshot, addTx, testDb } from '../helpers.ts';

function httpError(status: number, pattern?: RegExp) {
  return (err: unknown) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${String(err)}`);
    assert.equal(err.status, status);
    if (pattern) assert.match(err.message, pattern);
    return true;
  };
}

test('createAccount normalises the IBAN, applies defaults and returns the API shape', () => {
  const db = testDb();
  const a = createAccount(db, { name: '  Betaalrekening ', type: 'checking', iban: 'nl00 rabo 0123 4567 89' });
  assert.deepEqual(a, {
    id: a.id, name: 'Betaalrekening', type: 'checking', institution: 'Rabobank', iban: 'NL00RABO0123456789', cardLast4: null,
    portfolioNumber: null, currency: 'EUR', color: null, includeInNetWorth: true, isHousing: false, isArchived: false, sortOrder: 0, bankLinked: false, onBudget: true,
  });
  assert.equal(normalizeIban(' nl91 abna 0417 1643 00 '), 'NL91ABNA0417164300');
  assert.equal(normalizeIban('   '), null);
});

test('createAccount validates name, type, IBAN and card digits with Dutch messages', () => {
  const db = testDb();
  assert.throws(() => createAccount(db, { name: ' ', type: 'checking' }), httpError(400, /Naam is verplicht/));
  assert.throws(() => createAccount(db, { name: 'X', type: 'piggybank' } as unknown as AccountInput), httpError(400, /rekeningtype/));
  assert.throws(() => createAccount(db, { name: 'X', type: 'checking', iban: 'RABO123' }), httpError(400, /IBAN/));
  assert.throws(() => createAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '12a4' }), httpError(400, /laatste 4 cijfers/));
  assert.throws(() => createAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '12345' }), httpError(400));
  assert.equal(createAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '1234' }).cardLast4, '1234');
});

test('IBAN, card and portfolio numbers must be unique (409), also on update', () => {
  const db = testDb();
  const a = createAccount(db, { name: 'A', type: 'checking', iban: 'NL00RABO0123456789' });
  assert.throws(() => createAccount(db, { name: 'B', type: 'savings', iban: 'nl00rabo0123456789' }), httpError(409, /IBAN/));
  const b = createAccount(db, { name: 'B', type: 'savings', iban: 'NL02RABO0300065264' });
  assert.throws(() => updateAccount(db, b.id, { iban: 'NL00 RABO 0123 4567 89' }), httpError(409));
  // Updating an account to its own IBAN is fine.
  assert.equal(updateAccount(db, a.id, { iban: 'NL00RABO0123456789', name: 'A2' }).name, 'A2');

  createAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '4321' });
  assert.throws(() => createAccount(db, { name: 'Kaart 2', type: 'credit_card', cardLast4: '4321' }), httpError(409));
  createAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '1234567' });
  assert.throws(() => createAccount(db, { name: 'Beleggen 2', type: 'investment', portfolioNumber: '1234567' }), httpError(409));
});

test('updateAccount patches only the given fields; 404 for unknown ids', () => {
  const db = testDb();
  const a = createAccount(db, { name: 'Spaar', type: 'savings', iban: 'NL02RABO0300065264', color: '#00ff00' });
  const u = updateAccount(db, a.id, { isArchived: true, includeInNetWorth: false, sortOrder: 3 });
  assert.equal(u.name, 'Spaar');
  assert.equal(u.color, '#00ff00');
  assert.equal(u.isArchived, true);
  assert.equal(u.includeInNetWorth, false);
  assert.equal(u.sortOrder, 3);
  assert.equal(updateAccount(db, a.id, { iban: null }).iban, null);
  assert.deepEqual(updateAccount(db, a.id, {}), getAccount(db, a.id));
  assert.throws(() => updateAccount(db, 999, { name: 'X' }), httpError(404));
  assert.throws(() => getAccount(db, 999), httpError(404, /niet gevonden/));
});

test('deleteAccount cascades to transactions and snapshots', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: 'NL00RABO0123456789' });
  const other = addAccount(db, { type: 'savings', iban: 'NL02RABO0300065264' });
  addTx(db, { accountId: acc, date: '2026-11-01', cents: -100 });
  addTx(db, { accountId: other, date: '2026-11-01', cents: 100 });
  addSnapshot(db, acc, '2026-11-01', 5_000);
  assert.deepEqual(deleteAccount(db, acc), { ok: true });
  assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', acc)!.n, 0);
  assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM balance_snapshots WHERE account_id = ?', acc)!.n, 0);
  assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM transactions')!.n, 1);
  assert.throws(() => deleteAccount(db, acc), httpError(404));
  assert.deepEqual(listAccounts(db).map((a) => a.id), [other]);
});

test('manual snapshots: upsert per date, listed newest first, deletable', () => {
  const db = testDb();
  const acc = addAccount(db, { type: 'investment', portfolioNumber: '7654321' });
  addSnapshot(db, acc, '2026-11-30', 1_000, 'computed');
  const s1 = addManualSnapshot(db, acc, { date: '2026-11-30', balanceCents: 1_100, note: ' Jaaroverzicht ' });
  assert.equal(s1.source, 'manual');
  assert.equal(s1.note, 'Jaaroverzicht');
  const s2 = addManualSnapshot(db, acc, { date: '2026-11-30', balanceCents: 1_200 });
  assert.equal(s2.id, s1.id); // replaced, not duplicated
  assert.equal(s2.balanceCents, 1_200);
  assert.equal(s2.note, null);
  addManualSnapshot(db, acc, { date: '2026-10-31', balanceCents: 900 });

  const list = listSnapshots(db, acc);
  assert.deepEqual(list.map((s) => [s.date, s.source, s.balanceCents]), [
    ['2026-11-30', 'manual', 1_200],
    ['2026-11-30', 'computed', 1_000],
    ['2026-10-31', 'manual', 900],
  ]);
  assert.throws(() => addManualSnapshot(db, acc, { date: '2026-02-30', balanceCents: 1 }), httpError(400, /datum/));
  assert.throws(() => addManualSnapshot(db, acc, { date: '2026-11-01', balanceCents: 12.5 }), httpError(400, /saldo/i));
  assert.throws(() => addManualSnapshot(db, 999, { date: '2026-11-01', balanceCents: 1 }), httpError(404));

  assert.deepEqual(deleteSnapshot(db, s2.id), { ok: true });
  assert.throws(() => deleteSnapshot(db, s2.id), httpError(404));
  assert.equal(listSnapshots(db, acc).length, 2);
});

test('listAccountSummaries: balance, freshness, counts and estimation per account', () => {
  const db = testDb();
  const today = '2026-12-01';
  const checking = addAccount(db, { name: 'Betaal', iban: 'NL00RABO0123456789' });
  const savings = addAccount(db, { name: 'Spaar', type: 'savings', iban: 'NL02RABO0300065264' });
  const card = addAccount(db, { name: 'Kaart', type: 'credit_card', cardLast4: '1111' });
  const inv = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '555' });
  const empty = addAccount(db, { name: 'Contant', type: 'cash' });

  addSnapshot(db, checking, '2026-11-28', 150_000, 'bank');
  addTx(db, { accountId: checking, date: '2026-11-28', cents: -2_000 });
  addTx(db, { accountId: checking, date: '2026-11-29', cents: -1_500, counterpartyIban: 'NL02RABO0300065264', isTransfer: true });
  addTx(db, { accountId: checking, date: '2026-11-30', cents: -999, status: 'pending' });

  addSnapshot(db, savings, '2026-09-30', 400_000, 'csv');

  addTx(db, { accountId: card, date: '2026-10-01', cents: -3_000 });

  addSnapshot(db, inv, '2026-10-15', 2_000_000, 'manual');

  const byId = new Map(listAccountSummaries(db, today).map((s) => [s.id, s]));

  const c = byId.get(checking)!;
  assert.equal(c.balanceCents, 148_500); // pending ignored
  assert.equal(c.balanceSource, 'derived');
  assert.equal(c.balanceDate, '2026-11-29');
  assert.equal(c.transactionCount, 3);
  assert.equal(c.lastTransactionDate, '2026-11-30');
  assert.equal(c.staleDays, 2);
  assert.equal(c.balanceEstimated, false);

  const s = byId.get(savings)!;
  assert.equal(s.balanceCents, 401_500);
  assert.equal(s.balanceEstimated, true);
  assert.equal(s.staleDays, 62); // mirrored transfers do not make it fresh: newest own data is 09-30
  assert.equal(s.transactionCount, 0);

  const k = byId.get(card)!;
  assert.equal(k.balanceCents, -3_000);
  assert.equal(k.staleDays, 61);

  const i = byId.get(inv)!;
  assert.equal(i.balanceCents, 2_000_000);
  assert.equal(i.balanceSource, 'manual');
  assert.equal(i.staleDays, 47);

  const e = byId.get(empty)!;
  assert.equal(e.balanceCents, 0);
  assert.equal(e.balanceSource, null);
  assert.equal(e.balanceDate, null);
  assert.equal(e.staleDays, null);
  assert.equal(e.lastTransactionDate, null);
});
