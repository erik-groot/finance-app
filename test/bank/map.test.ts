import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEbTransaction, mapEbTransactions, parseAmountCents, pickBalance } from '../../server/bank/map.ts';
import type { EbTransaction } from '../../server/bank/types.ts';
import { ebTx } from './fake-eb.ts';

const OWN = 'NL00RABO0123456789';
const tx = (over: Record<string, unknown> = {}) => ebTx(over) as unknown as EbTransaction;

test('amounts are parsed to exact cents with string math', () => {
  assert.equal(parseAmountCents('12.34'), 1234);
  assert.equal(parseAmountCents('19.99'), 1999); // 19.99 * 100 is 1998.9999999999998 in floating point
  assert.equal(parseAmountCents('0.29'), 29);
  assert.equal(parseAmountCents('1234567.8'), 123456780);
  assert.equal(parseAmountCents('-5'), -500);
  assert.equal(parseAmountCents('.5'), 50);
  assert.equal(parseAmountCents('1.005'), 101);
  assert.equal(parseAmountCents('1.004'), 100);
  assert.equal(parseAmountCents('-0.00'), 0);
  for (const bad of ['', 'abc', '1,23', '1e3', '12.3.4', null, undefined]) assert.equal(parseAmountCents(bad), null, String(bad));
});

test('DBIT is money out with the creditor as counterparty', () => {
  const t = mapEbTransaction(tx(), OWN);
  assert.equal(t.amountCents, -1234);
  assert.equal(t.externalId, 'eb:ER-1');
  assert.equal(t.counterpartyName, 'Bakkerij De Test');
  assert.equal(t.counterpartyIban, 'NL91ABNA0417164300');
  assert.equal(t.description, 'Betaling brood');
  assert.equal(t.bookingDate, '2026-11-28');
  assert.equal(t.status, 'booked');
  assert.equal(t.currency, 'EUR');
});

test('CRDT is money in with the debtor as counterparty; Rabobank null IBAN quirk', () => {
  const t = mapEbTransaction(tx({
    entry_reference: 'ER-2',
    credit_debit_indicator: 'CRDT',
    transaction_amount: { amount: '2500.00', currency: 'EUR' },
    creditor: { name: 'Ignored Self' },
    creditor_account: { iban: OWN },
    debtor: { name: 'Werkgever Test BV' },
    debtor_account: { iban: null, other: null },
    remittance_information: ['Salaris november'],
  }), OWN);
  assert.equal(t.amountCents, 250000);
  assert.equal(t.counterpartyName, 'Werkgever Test BV');
  assert.equal(t.counterpartyIban, null);

  const viaOther = mapEbTransaction(tx({ creditor_account: { iban: null, other: { identification: 'nl02 rabo 0300 0652 64', scheme_name: 'IBAN' } } }), OWN);
  assert.equal(viaOther.counterpartyIban, 'NL02RABO0300065264');
  const nonIban = mapEbTransaction(tx({ creditor_account: { other: { identification: '123456', scheme_name: 'BBAN' } } }), OWN);
  assert.equal(nonIban.counterpartyIban, null);
});

test('when the bank fills the sides the other way round, our own IBAN is not the counterparty', () => {
  const t = mapEbTransaction(tx({
    credit_debit_indicator: 'DBIT',
    creditor: { name: 'Eigen Naam' },
    creditor_account: { iban: OWN },
    debtor: { name: 'Energie Test NV' },
    debtor_account: { iban: 'NL91ABNA0417164300' },
  }), OWN);
  assert.equal(t.counterpartyIban, 'NL91ABNA0417164300');
  assert.equal(t.counterpartyName, 'Energie Test NV');
});

test('description falls back to note and bank code; references and fx are kept', () => {
  assert.equal(mapEbTransaction(tx({ remittance_information: [], note: 'Notitie' }), OWN).description, 'Notitie');
  assert.equal(mapEbTransaction(tx({ remittance_information: null, bank_transaction_code: { description: 'Betaalautomaat', code: 'PMNT', sub_code: 'CCRD' } }), OWN).description, 'Betaalautomaat');
  const t = mapEbTransaction(tx({
    reference_number: 'E2E-REF-1',
    bank_transaction_code: { code: 'PMNT', sub_code: 'RDDT' },
    remittance_information: ['Incasso Incassant ID: NL98ZZZ999999990000 Kenmerk Machtiging: MNDT-42'],
    balance_after_transaction: { amount: '-15.50', currency: 'EUR' },
    exchange_rate: { exchange_rate: '0.92', instructed_amount: { amount: '13.41', currency: 'USD' } },
  }), OWN);
  assert.equal(t.paymentRef, 'E2E-REF-1');
  assert.equal(t.bankCode, 'PMNT-RDDT');
  assert.equal(t.creditorId, 'NL98ZZZ999999990000');
  assert.equal(t.mandateRef, 'MNDT-42');
  assert.equal(t.balanceAfterCents, -1550);
  assert.equal(t.originalAmountCents, -1341);
  assert.equal(t.originalCurrency, 'USD');
  assert.equal(t.fxRate, 0.92);
  assert.equal(mapEbTransaction(tx({ reference_number: 'NOTPROVIDED' }), OWN).paymentRef, null);
});

test('pending and reference-less rows get stable hash ids; identical rows stay distinct', () => {
  const coffee = (status: string) => tx({ entry_reference: null, status, transaction_amount: { amount: '3.50', currency: 'EUR' }, creditor: { name: 'Koffiebar Test' }, creditor_account: null, remittance_information: ['Koffie'] });
  const list = [coffee('PDNG'), coffee('PDNG'), coffee('BOOK'), coffee('BOOK'), tx({ entry_reference: 'X', status: 'CNCL' })];
  const a = mapEbTransactions(list, OWN);
  assert.equal(a.transactions.length, 4, 'cancelled row dropped');
  const ids = a.transactions.map((t) => t.externalId);
  assert.match(ids[0], /^ebp:[0-9a-f]{32}$/);
  assert.match(ids[2], /^ebh:[0-9a-f]{32}$/);
  assert.equal(new Set(ids).size, 4, 'two equal coffees on one day are two rows');
  assert.deepEqual(a.transactions.map((t) => t.status), ['pending', 'pending', 'booked', 'booked']);
  assert.deepEqual(mapEbTransactions(list, OWN).transactions.map((t) => t.externalId), ids, 'same ids on the next sync');

  // Pending rows use the ebp: hash even when the bank sends an entry_reference.
  assert.match(mapEbTransaction(tx({ status: 'PDNG' }), OWN).externalId, /^ebp:/);
});

test('batch mapping skips unreadable rows and duplicate entry references', () => {
  const r = mapEbTransactions([tx(), tx(), tx({ entry_reference: 'ER-9', transaction_amount: { amount: 'n/a', currency: 'EUR' } }), tx({ entry_reference: 'ER-8', booking_date: null, value_date: null })], OWN);
  assert.equal(r.transactions.length, 1);
  assert.equal(r.skipped, 3);
  assert.match(r.warnings[0], /2 banktransacties zijn overgeslagen/);
});

test('pickBalance prefers booked balances and dates them as end-of-day', () => {
  const b = (balance_type: string, amount: string, extra: Record<string, unknown> = {}) => ({ balance_type, balance_amount: { amount, currency: 'EUR' }, ...extra });
  assert.deepEqual(pickBalance([b('ITAV', '900.00'), b('CLBD', '1234.56', { reference_date: '2026-11-30' })], '2026-12-01'), { date: '2026-11-30', balanceCents: 123456 });
  assert.deepEqual(pickBalance([b('XPCD', '-10.01'), b('ITAV', '500.00')], '2026-12-01'), { date: '2026-12-01', balanceCents: -1001 });
  assert.deepEqual(pickBalance([b('OPBD', '100.00', { reference_date: '2026-12-01' })], '2026-12-01'), { date: '2026-11-30', balanceCents: 10000 });
  assert.deepEqual(pickBalance([b('ITBD', '1.00', { last_change_date_time: '2026-11-29T23:30:00Z' })], '2026-12-01', 'Europe/Amsterdam'), { date: '2026-11-30', balanceCents: 100 });
  assert.deepEqual(pickBalance([b('CLBD', '1.00', { reference_date: '2026-12-05' })], '2026-12-01'), { date: '2026-12-01', balanceCents: 100 });
  assert.equal(pickBalance([b('CLBD', 'oops')], '2026-12-01'), null);
  assert.equal(pickBalance([], '2026-12-01'), null);
});
