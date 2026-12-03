import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../server/db/db.ts';
import { balanceOn, balancePoints, balanceSeries } from '../../server/ledger/balances.ts';
import { addAccount, addSnapshot, addTx, testDb } from '../helpers.ts';

const CHECKING_IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';

test('no snapshots: running sum of booked transactions, pending ignored', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-10-01', cents: 100_000 });
  addTx(db, { accountId: acc, date: '2026-10-05', cents: -2_550 });
  addTx(db, { accountId: acc, date: '2026-10-05', cents: -1_000, status: 'pending' });
  addTx(db, { accountId: acc, date: '2026-10-10', cents: -10_000 });

  assert.deepEqual(balanceSeries(db, acc, ['2026-09-30', '2026-10-01', '2026-10-05', '2026-10-09', '2026-10-31']), [0, 100_000, 97_450, 97_450, 87_450]);
  const p = balanceOn(db, acc, '2026-10-31');
  assert.equal(p.source, 'derived');
  assert.equal(p.estimated, false);
  assert.equal(p.asOf, '2026-10-10');
  assert.deepEqual(balanceOn(db, acc, '2026-09-01'), { cents: 0, source: 'derived', estimated: false, asOf: null });
});

test('snapshot before the date: snapshot plus later transactions; snapshot is an end-of-day balance', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-10-01', cents: 999_999 }); // before the snapshot: irrelevant
  addTx(db, { accountId: acc, date: '2026-10-15', cents: -5_000 });  // same day as the snapshot: included in it
  addSnapshot(db, acc, '2026-10-15', 50_000, 'bank');
  addTx(db, { accountId: acc, date: '2026-10-16', cents: -1_234 });
  addTx(db, { accountId: acc, date: '2026-10-20', cents: 20_000 });

  assert.deepEqual(balanceSeries(db, acc, ['2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20']), [50_000, 48_766, 48_766, 68_766]);
  assert.deepEqual(balanceOn(db, acc, '2026-10-15'), { cents: 50_000, source: 'bank', estimated: false, asOf: '2026-10-15' });
  assert.deepEqual(balanceOn(db, acc, '2026-10-20'), { cents: 68_766, source: 'derived', estimated: false, asOf: '2026-10-20' });
});

test('only a later snapshot: walk back by subtracting the transactions in between', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addTx(db, { accountId: acc, date: '2026-10-02', cents: -3_000 });
  addTx(db, { accountId: acc, date: '2026-10-05', cents: 10_000 });
  addTx(db, { accountId: acc, date: '2026-10-10', cents: -2_000 });
  addSnapshot(db, acc, '2026-10-10', 40_000, 'csv');

  // 10-09: 40000 - (-2000) = 42000; 10-04: 42000 - 10000 = 32000; 10-01: 32000 + 3000 = 35000
  assert.deepEqual(balanceSeries(db, acc, ['2026-10-01', '2026-10-04', '2026-10-09', '2026-10-10']), [35_000, 32_000, 42_000, 40_000]);
});

test('snapshot source priority on the same date: manual > bank > csv > computed', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addSnapshot(db, acc, '2026-11-01', 1_000, 'computed');
  addSnapshot(db, acc, '2026-11-01', 2_000, 'csv');
  assert.equal(balanceOn(db, acc, '2026-11-01').cents, 2_000);
  addSnapshot(db, acc, '2026-11-01', 3_000, 'bank');
  assert.equal(balanceOn(db, acc, '2026-11-01').cents, 3_000);
  addSnapshot(db, acc, '2026-11-01', 4_000, 'manual');
  assert.deepEqual(balanceOn(db, acc, '2026-11-01'), { cents: 4_000, source: 'manual', estimated: false, asOf: '2026-11-01' });

  // A newer, lower-priority snapshot still wins over an older one: priority only breaks same-date ties.
  addSnapshot(db, acc, '2026-11-02', 5_000, 'computed');
  assert.equal(balanceOn(db, acc, '2026-11-02').cents, 5_000);
});

test('multiple snapshots: each date anchors on the nearest earlier snapshot', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addSnapshot(db, acc, '2026-10-01', 10_000, 'bank');
  addTx(db, { accountId: acc, date: '2026-10-05', cents: -1_000 });
  // The bank says 8000 on 10-10 even though the rows only explain 9000 (e.g. a missing row): trust the snapshot.
  addSnapshot(db, acc, '2026-10-10', 8_000, 'bank');
  addTx(db, { accountId: acc, date: '2026-10-12', cents: 500 });
  // Dates in any order; one call.
  assert.deepEqual(balanceSeries(db, acc, ['2026-10-12', '2026-10-05', '2026-10-10', '2026-09-01']), [8_500, 9_000, 8_000, 10_000]);
});

test('credit card without snapshots: running sum, negative = owed', () => {
  const db = testDb();
  const card = addAccount(db, { type: 'credit_card', cardLast4: '1234', name: 'Creditcard' });
  addTx(db, { accountId: card, date: '2026-10-03', cents: -4_599 });
  addTx(db, { accountId: card, date: '2026-10-12', cents: -12_000 });
  addTx(db, { accountId: card, date: '2026-10-25', cents: 16_599 }); // settlement from the betaalrekening
  addTx(db, { accountId: card, date: '2026-10-27', cents: -2_500 });
  assert.deepEqual(balanceSeries(db, card, ['2026-10-12', '2026-10-25', '2026-10-31']), [-16_599, 0, -2_500]);
});

test('investment account: latest snapshot carried forward, 0 before the first, transactions ignored', () => {
  const db = testDb();
  const inv = addAccount(db, { type: 'investment', portfolioNumber: '12345678', name: 'Beleggen' });
  addTx(db, { accountId: inv, date: '2026-09-15', cents: -50_000, description: 'Aankoop' });
  addSnapshot(db, inv, '2026-09-30', 1_000_000, 'manual');
  addSnapshot(db, inv, '2026-10-31', 1_050_000, 'computed');
  addSnapshot(db, inv, '2026-10-31', 1_040_000, 'manual'); // manual wins on the same date

  assert.deepEqual(balanceSeries(db, inv, ['2026-09-01', '2026-09-30', '2026-10-15', '2026-10-31', '2026-12-01']), [0, 1_000_000, 1_000_000, 1_040_000, 1_040_000]);
  assert.deepEqual(balanceOn(db, inv, '2026-12-01'), { cents: 1_040_000, source: 'manual', estimated: false, asOf: '2026-10-31' });
});

test('savings: rolled forward with mirrored transfers after its own last data point, flagged estimated', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: CHECKING_IBAN, name: 'Betaalrekening' });
  const savings = addAccount(db, { type: 'savings', iban: SAVINGS_IBAN, name: 'Spaarrekening' });
  // Savings CSV up to 10-01.
  addTx(db, { accountId: savings, date: '2026-10-01', cents: 10_000, counterpartyIban: CHECKING_IBAN });
  addSnapshot(db, savings, '2026-10-01', 500_000, 'csv');
  // Mirror on checking for the same transfer (before the cutoff: must not count twice).
  addTx(db, { accountId: checking, date: '2026-10-01', cents: -10_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  // Later transfers only visible on checking: by IBAN, and one only linked through transfer_account_id.
  addTx(db, { accountId: checking, date: '2026-11-01', cents: -25_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  const viaLink = addTx(db, { accountId: checking, date: '2026-11-15', cents: 5_000, description: 'Van spaarrekening', isTransfer: true });
  run(db, 'UPDATE transactions SET transfer_account_id = ? WHERE id = ?', savings, viaLink);
  // Pending and unrelated rows are ignored.
  addTx(db, { accountId: checking, date: '2026-11-20', cents: -7_000, counterpartyIban: SAVINGS_IBAN, status: 'pending' });
  addTx(db, { accountId: checking, date: '2026-11-21', cents: -3_000, counterpartyIban: 'NL91ABNA0417164300' });

  assert.deepEqual(balanceOn(db, savings, '2026-10-15'), { cents: 500_000, source: 'csv', estimated: false, asOf: '2026-10-01' });
  assert.deepEqual(balanceOn(db, savings, '2026-11-01'), { cents: 525_000, source: 'derived', estimated: true, asOf: '2026-11-01' });
  assert.deepEqual(balanceOn(db, savings, '2026-12-01'), { cents: 520_000, source: 'derived', estimated: true, asOf: '2026-11-15' });
});

test('savings: once its own rows cover a date, mirrored rows up to that date are ignored (no double counting)', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: CHECKING_IBAN });
  const savings = addAccount(db, { type: 'savings', iban: SAVINGS_IBAN });
  addSnapshot(db, savings, '2026-10-01', 500_000, 'csv');
  addTx(db, { accountId: checking, date: '2026-11-01', cents: -25_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  addTx(db, { accountId: checking, date: '2026-11-20', cents: -15_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  assert.equal(balanceOn(db, savings, '2026-12-01').cents, 540_000);
  assert.equal(balanceOn(db, savings, '2026-12-01').estimated, true);

  // A new savings CSV import brings its own rows up to 11-10 (covering the 11-01 transfer).
  addTx(db, { accountId: savings, date: '2026-11-01', cents: 25_000, counterpartyIban: CHECKING_IBAN });
  addTx(db, { accountId: savings, date: '2026-11-10', cents: 312 , description: 'Rente' });
  const p = balanceOn(db, savings, '2026-12-01');
  assert.equal(p.cents, 500_000 + 25_000 + 312 + 15_000);
  assert.equal(p.estimated, true); // the 11-20 transfer is still only known from checking
  assert.deepEqual(balanceOn(db, savings, '2026-11-10'), { cents: 525_312, source: 'derived', estimated: false, asOf: '2026-11-10' });

  // Own rows up to 11-20 too: nothing is estimated any more.
  addTx(db, { accountId: savings, date: '2026-11-20', cents: 15_000, counterpartyIban: CHECKING_IBAN });
  assert.deepEqual(balanceOn(db, savings, '2026-12-01'), { cents: 540_312, source: 'derived', estimated: false, asOf: '2026-11-20' });
});

test('savings: a paired mirror leg with a later booking date than the own leg is not counted twice', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: CHECKING_IBAN });
  const savings = addAccount(db, { type: 'savings', iban: SAVINGS_IBAN });
  addSnapshot(db, savings, '2026-10-30', 100_000, 'csv');
  const own = addTx(db, { accountId: savings, date: '2026-10-31', cents: 20_000, counterpartyIban: CHECKING_IBAN, isTransfer: true });
  const mirror = addTx(db, { accountId: checking, date: '2026-11-02', cents: -20_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  run(db, 'UPDATE transactions SET transfer_pair_id = ? WHERE id = ?', own, mirror);
  assert.deepEqual(balanceOn(db, savings, '2026-11-30'), { cents: 120_000, source: 'derived', estimated: false, asOf: '2026-10-31' });

  // The link may also be stored on the own leg only.
  run(db, 'UPDATE transactions SET transfer_pair_id = NULL WHERE id = ?', mirror);
  run(db, 'UPDATE transactions SET transfer_pair_id = ? WHERE id = ?', mirror, own);
  assert.equal(balanceOn(db, savings, '2026-11-30').cents, 120_000);
});

test('savings without own data: running sum of mirrored transfers, estimated', () => {
  const db = testDb();
  const checking = addAccount(db, { iban: CHECKING_IBAN });
  const savings = addAccount(db, { type: 'savings', iban: SAVINGS_IBAN });
  addTx(db, { accountId: checking, date: '2026-06-01', cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  addTx(db, { accountId: checking, date: '2026-07-01', cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
  assert.deepEqual(balanceOn(db, savings, '2026-12-01'), { cents: 100_000, source: 'derived', estimated: true, asOf: '2026-07-01' });
  // Checking itself is unaffected by the savings logic.
  assert.equal(balanceOn(db, checking, '2026-12-01').cents, -100_000);
});

test('balanceSeries over a year matches balanceOn per date and handles unknown accounts', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addSnapshot(db, acc, '2026-03-01', 123_456, 'bank');
  for (let i = 0; i < 200; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    const month = String((i % 12) + 1).padStart(2, '0');
    addTx(db, { accountId: acc, date: `2026-${month}-${day}`, cents: ((i * 7919) % 20_000) - 10_000 });
  }
  addSnapshot(db, acc, '2026-08-15', 99_999, 'csv');
  const dates: string[] = [];
  for (let m = 1; m <= 12; m++) for (const d of ['01', '14', '15', '28']) dates.push(`2026-${String(m).padStart(2, '0')}-${d}`);
  const series = balanceSeries(db, acc, dates);
  assert.deepEqual(series, dates.map((d) => balanceOn(db, acc, d).cents));
  assert.equal(balancePoints(db, acc, ['2026-08-15'])[0].cents, 99_999);

  assert.deepEqual(balanceSeries(db, 9999, ['2026-01-01', '2026-02-01']), [0, 0]);
  assert.deepEqual(balanceSeries(db, acc, []), []);
});
