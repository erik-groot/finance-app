import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { get, run, type Db } from '../../server/db/db.ts';
import { detectTransfers } from '../../server/ledger/transfers.ts';
import { seedIfEmpty } from '../../server/categorize/seed.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';
const OTHER_IBAN = 'NL91ABNA0417164300';

interface T { is_transfer: number; transfer_account_id: number | null; transfer_pair_id: number | null; category: string | null; category_source: string }

function t(db: Db, id: number): T {
  return {
    ...get<T>(
      db,
      `SELECT t.is_transfer, t.transfer_account_id, t.transfer_pair_id, c.name AS category, t.category_source
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.id = ?`,
      id,
    )!,
  };
}

function setup() {
  const db = testDb();
  seedIfEmpty(db);
  const checking = addAccount(db, { name: 'Betaalrekening', iban: IBAN });
  const savings = addAccount(db, { name: 'Spaarrekening', type: 'savings', iban: SAVINGS_IBAN });
  const card = addAccount(db, { name: 'Creditcard', type: 'credit_card', cardLast4: '9876' });
  return { db, checking, savings, card };
}

describe('own-account transfers by IBAN', () => {
  it('flags and pairs both legs with the Eigen rekeningen category', () => {
    const { db, checking, savings } = setup();
    const out = addTx(db, { accountId: checking, date: '2026-10-02', cents: -25000, counterpartyIban: SAVINGS_IBAN, description: 'Sparen' });
    const inn = addTx(db, { accountId: savings, date: '2026-10-02', cents: 25000, counterpartyIban: IBAN, description: 'Sparen' });
    assert.equal(detectTransfers(db), 2);
    assert.deepEqual(t(db, out), { is_transfer: 1, transfer_account_id: savings, transfer_pair_id: inn, category: 'Eigen rekeningen', category_source: 'rule' });
    assert.deepEqual(t(db, inn), { is_transfer: 1, transfer_account_id: checking, transfer_pair_id: out, category: 'Eigen rekeningen', category_source: 'rule' });
    assert.equal(detectTransfers(db), 0, 'idempotent');
  });

  it('flags a leg whose other side has no transactions in the app (savings without CSV)', () => {
    const { db, checking, savings } = setup();
    const out = addTx(db, { accountId: checking, date: '2026-10-02', cents: -10000, counterpartyIban: SAVINGS_IBAN });
    detectTransfers(db);
    assert.deepEqual(t(db, out), { is_transfer: 1, transfer_account_id: savings, transfer_pair_id: null, category: 'Eigen rekeningen', category_source: 'rule' });
  });

  it('pairs only exact opposite amounts within ±4 days, closest date first', () => {
    const { db, checking, savings } = setup();
    const out1 = addTx(db, { accountId: checking, date: '2026-10-01', cents: -5000, counterpartyIban: SAVINGS_IBAN });
    const out2 = addTx(db, { accountId: checking, date: '2026-10-08', cents: -5000, counterpartyIban: SAVINGS_IBAN });
    const in2 = addTx(db, { accountId: savings, date: '2026-10-08', cents: 5000 });
    const in1 = addTx(db, { accountId: savings, date: '2026-10-02', cents: 5000 });
    const wrongAmount = addTx(db, { accountId: savings, date: '2026-10-01', cents: 5001 });
    const tooLate = addTx(db, { accountId: savings, date: '2026-10-20', cents: 5000 });
    detectTransfers(db);
    assert.equal(t(db, out1).transfer_pair_id, in1);
    assert.equal(t(db, out2).transfer_pair_id, in2);
    assert.equal(t(db, in1).is_transfer, 1);
    assert.equal(t(db, wrongAmount).is_transfer, 0);
    assert.equal(t(db, tooLate).is_transfer, 0);
  });

  it('keeps a manual category but sets the flag, and respects an explicit "not a transfer"', () => {
    const { db, checking, savings } = setup();
    const gift = addCategory(db, 'Eigen potje');
    const manual = addTx(db, { accountId: checking, date: '2026-10-02', cents: -1000, counterpartyIban: SAVINGS_IBAN, categoryId: gift });
    run(db, 'UPDATE transactions SET is_transfer = 1 WHERE id = ?', manual); // manual + transfer: user agrees it is a transfer
    const rejected = addTx(db, { accountId: checking, date: '2026-10-03', cents: -2000, counterpartyIban: SAVINGS_IBAN, categoryId: gift });
    const leg = addTx(db, { accountId: savings, date: '2026-10-03', cents: 2000, counterpartyIban: IBAN });
    detectTransfers(db);
    assert.deepEqual(t(db, manual), { is_transfer: 1, transfer_account_id: savings, transfer_pair_id: null, category: 'Eigen potje', category_source: 'manual' });
    assert.equal(t(db, rejected).is_transfer, 0, 'manual + is_transfer 0 means the user said no');
    assert.equal(t(db, leg).transfer_pair_id, null, 'not paired with a rejected row');
    assert.equal(t(db, leg).is_transfer, 1, 'its own counterparty IBAN still makes it a transfer');
  });

  it('ignores payments to other people', () => {
    const { db, checking } = setup();
    const rent = addTx(db, { accountId: checking, date: '2026-10-01', cents: -95000, counterpartyIban: OTHER_IBAN, description: 'Huur' });
    detectTransfers(db);
    assert.equal(t(db, rent).is_transfer, 0);
  });

  it('only looks at the given accounts', () => {
    const { db, checking, savings, card } = setup();
    const out = addTx(db, { accountId: checking, date: '2026-10-02', cents: -1000, counterpartyIban: SAVINGS_IBAN });
    assert.equal(detectTransfers(db, [card]), 0);
    assert.equal(t(db, out).is_transfer, 0);
    assert.equal(detectTransfers(db, []), 0);
    assert.equal(detectTransfers(db, [savings]), 1, 'a row pointing at a scoped account counts');
  });
});

describe('credit card settlement', () => {
  it('pairs the card credit with the betaalrekening debit that mentions the card', () => {
    const { db, checking, card } = setup();
    const credit = addTx(db, { accountId: card, date: '2026-10-15', cents: 123456, description: 'Verrekening vorig overzicht' });
    const shop = addTx(db, { accountId: checking, date: '2026-10-16', cents: -123456, description: 'Fictieve Fietsenwinkel' });
    const debit = addTx(db, { accountId: checking, date: '2026-10-20', cents: -123456, counterpartyName: 'Rabobank', description: 'Rabo Creditcard ****.****.****.9876 Incasso' });
    detectTransfers(db);
    assert.deepEqual(t(db, credit), { is_transfer: 1, transfer_account_id: checking, transfer_pair_id: debit, category: 'Creditcard aflossing', category_source: 'rule' });
    assert.deepEqual(t(db, debit), { is_transfer: 1, transfer_account_id: card, transfer_pair_id: credit, category: 'Creditcard aflossing', category_source: 'rule' });
    assert.equal(t(db, shop).is_transfer, 0, 'same amount without a card reference is not the settlement');
  });

  it('only looks 3 days before to 10 days after the card credit', () => {
    const { db, checking, card } = setup();
    const credit = addTx(db, { accountId: card, date: '2026-10-15', cents: 5000, description: 'Verrekening vorig overzicht' });
    const early = addTx(db, { accountId: checking, date: '2026-10-11', cents: -5000, description: 'Rabo GoldCard Mastercard' });
    const late = addTx(db, { accountId: checking, date: '2026-10-26', cents: -5000, description: 'Rabo GoldCard Mastercard' });
    detectTransfers(db, [card]);
    assert.equal(t(db, credit).transfer_pair_id, null);
    assert.equal(t(db, credit).is_transfer, 1, 'the settlement credit is a transfer even without a paying leg');
    assert.equal(t(db, early).transfer_pair_id, null);
    assert.equal(t(db, late).transfer_pair_id, null);
    const inWindow = addTx(db, { accountId: checking, date: '2026-10-12', cents: -5000, description: 'Rabo GoldCard Mastercard' });
    detectTransfers(db);
    assert.equal(t(db, credit).transfer_pair_id, inWindow);
  });

  it('prefers the debit naming the card number when the user has two cards', () => {
    const { db, checking, card } = setup();
    const card2 = addAccount(db, { name: 'Creditcard 2', type: 'credit_card', cardLast4: '1111' });
    const c1 = addTx(db, { accountId: card, date: '2026-10-15', cents: 2000, description: 'Verrekening vorig overzicht' });
    const c2 = addTx(db, { accountId: card2, date: '2026-10-15', cents: 2000, description: 'Verrekening vorig overzicht' });
    const d2 = addTx(db, { accountId: checking, date: '2026-10-17', cents: -2000, description: 'Creditcard ****1111' });
    const d1 = addTx(db, { accountId: checking, date: '2026-10-18', cents: -2000, description: 'Creditcard ****9876' });
    detectTransfers(db);
    assert.equal(t(db, c1).transfer_pair_id, d1);
    assert.equal(t(db, c2).transfer_pair_id, d2);
  });

  it('flags the betaalrekening leg before the card CSV is imported, and pairs it later', () => {
    const { db, checking, card } = setup();
    const debit = addTx(db, { accountId: checking, date: '2026-10-20', cents: -7777, description: 'Afschrijving Rabo Creditcard ****9876' });
    detectTransfers(db, [checking]);
    assert.deepEqual(t(db, debit), { is_transfer: 1, transfer_account_id: card, transfer_pair_id: null, category: 'Creditcard aflossing', category_source: 'rule' });
    const credit = addTx(db, { accountId: card, date: '2026-10-18', cents: 7777, description: 'BIJSCHRIJVING SALDO OP UW CREDITCARD ****.****.****.9876' });
    detectTransfers(db, [card]);
    assert.equal(t(db, credit).transfer_pair_id, debit);
    assert.equal(t(db, debit).transfer_pair_id, credit);
  });

  it('card purchases are never own-account transfers, whatever their counterparty IBAN says', () => {
    const { db, card } = setup();
    // The card CSV's 'Tegenrekening IBAN' is the funding account; if it ever leaks into a row it must not count.
    const buy = addTx(db, { accountId: card, date: '2026-10-03', cents: -3480, counterpartyIban: IBAN, description: 'VOORBEELD SUPERMARKT 012' });
    detectTransfers(db);
    assert.equal(t(db, buy).is_transfer, 0);
  });
});

describe('savings accounts that are not in the app', () => {
  it('recognises Rabobank savings by description', () => {
    const db = testDb();
    seedIfEmpty(db);
    const checking = addAccount(db, { iban: IBAN });
    const toSavings = addTx(db, { accountId: checking, date: '2026-10-02', cents: -5000, counterpartyIban: 'NL44RABO0123456700', description: 'Naar Rabo SpaarRekening' });
    const noIban = addTx(db, { accountId: checking, date: '2026-10-03', cents: 5000, description: 'Van Spaarrekening' });
    const otherBank = addTx(db, { accountId: checking, date: '2026-10-04', cents: -5000, counterpartyIban: OTHER_IBAN, description: 'Spaarrekening J. Jansen' });
    const child = addTx(db, { accountId: checking, date: '2026-10-05', cents: -2500, counterpartyIban: 'NL44RABO0123456701', description: 'Rabo JeugdSpaarrekening' });
    detectTransfers(db);
    assert.deepEqual(t(db, toSavings), { is_transfer: 1, transfer_account_id: null, transfer_pair_id: null, category: 'Eigen rekeningen', category_source: 'rule' });
    assert.equal(t(db, noIban).is_transfer, 1);
    assert.equal(t(db, otherBank).is_transfer, 0, 'a savings account at another bank may be someone else\'s');
    assert.equal(t(db, child).is_transfer, 0, 'a child\'s savings account is not the user\'s money');
  });

  it('works without seeded categories (flag only)', () => {
    const db = testDb();
    const checking = addAccount(db, { iban: IBAN });
    addAccount(db, { type: 'savings', iban: SAVINGS_IBAN });
    const out = addTx(db, { accountId: checking, date: '2026-10-02', cents: -5000, counterpartyIban: SAVINGS_IBAN });
    detectTransfers(db);
    assert.deepEqual(t(db, out), { is_transfer: 1, transfer_account_id: 2, transfer_pair_id: null, category: null, category_source: 'none' });
  });
});
