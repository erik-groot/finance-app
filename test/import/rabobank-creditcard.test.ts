import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseImportFile } from '../../server/import/index.ts';
import { parseCardMerchant, parseRabobankCreditCardCsv } from '../../server/import/rabobank-creditcard.ts';
import { CARD_CSV, fixtureText, latin1, q } from './util.ts';

const HEADER = '"Tegenrekening IBAN","Munt","Creditcard Nummer","Productnaam","Creditcard Regel1","Creditcard Regel2","Transactiereferentie","Datum","Bedrag","Omschrijving","Oorspr bedrag","Oorspr munt","Koers"';
const row = (ref: string, date: string, amount: string, desc: string, card = '9876') =>
  ['NL00RABO0123456789', 'EUR', card, 'Rabo GoldCard Mastercard', 'A. VOORBEELD', ' ', ref, date, amount, desc, '', '', ''].map(q).join(',');

function parseFixture() {
  return parseImportFile(latin1(fixtureText(CARD_CSV)), CARD_CSV);
}

test('cards are grouped by last 4 digits with a suggested name', () => {
  const r = parseFixture();
  assert.equal(r.format, 'rabobank_creditcard_csv');
  assert.equal(r.rowsTotal, 13);
  // Only the per-card 'no balance in this export' notes.
  assert.ok(r.warnings.length > 0 && r.warnings.every((w) => /bevat geen saldo/.test(w)));
  assert.deepEqual(r.accounts.map((a) => a.ref), [
    { kind: 'card', key: '9876', type: 'credit_card', currency: 'EUR', name: 'Rabo GoldCard Mastercard ...9876', iban: null },
    { kind: 'card', key: '5555', type: 'credit_card', currency: 'EUR', name: 'Rabo CreditCard ...5555', iban: null },
  ]);
  assert.equal(r.accounts[0].transactions.length, 12);
  assert.equal(r.accounts[1].transactions.length, 1);
});

test('the funding IBAN is never used as counterparty, there are no balances', () => {
  for (const a of parseFixture().accounts) {
    assert.deepEqual(a.balances, []);
    for (const t of a.transactions) assert.equal(t.counterpartyIban, null);
  }
});

test('signs are kept: purchases negative, settlement and top-up positive', () => {
  const txs = parseFixture().accounts[0].transactions;
  const by = (ref: string) => txs.find((t) => t.externalId === `cc:${ref}`)!;
  assert.equal(by('P900000000002').amountCents, -3480);
  assert.equal(by('P900000000003').amountCents, -124_900);
  assert.equal(by('P900000000006').amountCents, 20_000); // BIJSCHRIJVING SALDO OP UW CREDITCARD
  assert.equal(by('P900000000007').amountCents, 51_237); // Verrekening vorig overzicht
  assert.equal(by('P900000000010').amountCents, -10_000); // OVERBOEKING VAN CREDITCARD NAAR BETAALREKENING
  assert.equal(by('P900000000002').bookingDate, '2026-10-03');
  assert.equal(by('P900000000002').paymentRef, 'P900000000002');
});

test('fixed-width merchant lines are sliced, free-text lines are kept raw', () => {
  const txs = parseFixture().accounts[0].transactions;
  const by = (ref: string) => txs.find((t) => t.externalId === `cc:${ref}`)!;
  assert.equal(by('P900000000002').counterpartyName, 'VOORBEELD SUPERMARKT 012');
  assert.equal(by('P900000000002').description, 'VOORBEELD SUPERMARKT 012 UTRECHT      NLD'); // full original text
  assert.equal(by('P900000000003').counterpartyName, 'FICTIEF ELEKTRONICA BV');
  assert.equal(by('P900000000005').counterpartyName, 'VOORBEELD BAKKERIJ');
  assert.equal(by('P900000000009').counterpartyName, 'FICTIEF TANKSTATION 22');
  assert.equal(by('P900000000006').counterpartyName, null);
  assert.equal(by('P900000000006').description, 'BIJSCHRIJVING SALDO OP UW CREDITCARD ****.****.****.9876');
  assert.equal(by('P900000000007').counterpartyName, null);
  assert.equal(by('P900000000010').counterpartyName, null);
});

test('parseCardMerchant: name 25, city 13, country 3, optional wallet', () => {
  assert.deepEqual(parseCardMerchant('FICTIEF ELEKTRONICA BV   AMERSFOORT   NLD   Apple Pay'), {
    merchant: 'FICTIEF ELEKTRONICA BV', city: 'AMERSFOORT', country: 'NLD', wallet: 'Apple Pay',
  });
  // Truncated city running into the country code.
  assert.deepEqual(parseCardMerchant('VOORBEELD BAKKERIJ       ALPHEN AAN DENLD'), {
    merchant: 'VOORBEELD BAKKERIJ', city: 'ALPHEN AAN DE', country: 'NLD', wallet: null,
  });
  assert.deepEqual(parseCardMerchant('EXAMPLE HOTEL GROUP      NEW YORK CITYUSA'), {
    merchant: 'EXAMPLE HOTEL GROUP', city: 'NEW YORK CITY', country: 'USA', wallet: null,
  });
  assert.equal(parseCardMerchant('FICTIEF TANKSTATION 22   ZWOLLE       NLD   Google Pay')!.wallet, 'Google Pay');
  // Trailing spaces after the country code are fine.
  assert.equal(parseCardMerchant('EXAMPLE APP STORE        CORK         IRL   ')!.country, 'IRL');
  // Free text: too short, no country code at 38-41, or a word running on after "REK".
  assert.equal(parseCardMerchant('Verrekening vorig overzicht'), null);
  assert.equal(parseCardMerchant('BIJSCHRIJVING SALDO OP UW CREDITCARD ****.****.****.9876'), null);
  assert.equal(parseCardMerchant('OVERBOEKING VAN CREDITCARD NAAR BETAALREKENING'), null);
  assert.equal(parseCardMerchant('                                      NLD'), null); // no merchant name
});

test('foreign currency purchase', () => {
  const tx = parseFixture().accounts[0].transactions.find((t) => t.externalId === 'cc:P900000000004')!;
  assert.equal(tx.amountCents, -5896);
  assert.equal(tx.originalAmountCents, -6425);
  assert.equal(tx.originalCurrency, 'USD');
  assert.equal(tx.fxRate, 1.0897);
  assert.equal(tx.counterpartyName, 'EXAMPLE HOTEL GROUP');
});

test('different bookings sharing a reference get content-based ids, independent of row order and of which rows are present', () => {
  const ids = (text: string) =>
    new Map(parseRabobankCreditCardCsv(text).accounts[0].transactions.filter((t) => t.paymentRef === 'P900000000008').map((t) => [t.amountCents, t.externalId]));
  const forward = [HEADER, row('P900000000008', '2026-10-12', '-7,50', 'X'), row('P900000000008', '2026-10-12', '-15,00', 'X')].join('\r\n');
  const backward = [HEADER, row('P900000000008', '2026-10-12', '-15,00', 'X'), row('P900000000008', '2026-10-12', '-7,50', 'X')].join('\r\n');
  assert.deepEqual(ids(forward), new Map([[-1500, 'cc:P900000000008:2026-10-12:-1500'], [-750, 'cc:P900000000008:2026-10-12:-750']]));
  assert.deepEqual(ids(backward), ids(forward));
  // Identical rows under one reference keep the plain id with #n.
  const same = [HEADER, row('P9', '2026-10-12', '-7,50', 'X'), row('P9', '2026-10-12', '-7,50', 'X')].join('\r\n');
  assert.deepEqual(parseRabobankCreditCardCsv(same).accounts[0].transactions.map((t) => t.externalId), ['cc:P9', 'cc:P9#2']);
  // Same in the fixture.
  const fx = parseFixture().accounts[0].transactions.filter((t) => t.paymentRef === 'P900000000008').map((t) => t.externalId).sort();
  assert.equal(fx.length, 2);
  assert.ok(fx.every((id) => id.startsWith('cc:P900000000008:')));
});

test('rows without a reference get a content id, numbered per identical row', () => {
  const kiosk = parseFixture().accounts[0].transactions.filter((t) => t.paymentRef === null);
  assert.deepEqual(kiosk.map((t) => t.externalId), [
    'cch:2026-10-20:-450:VOORBEELD KIOSK          UTRECHT      NLD#1',
    'cch:2026-10-20:-450:VOORBEELD KIOSK          UTRECHT      NLD#2',
  ]);
});

test('older exports: YYYYMMDD dates, short card numbers padded', () => {
  const text = [HEADER, row('P1', '20251103', '-1,00', 'Oud formaat', '42')].join('\n');
  const r = parseRabobankCreditCardCsv(text);
  assert.equal(r.accounts[0].ref.key, '0042');
  assert.equal(r.accounts[0].transactions[0].bookingDate, '2025-11-03');
  assert.ok(r.warnings.some((w) => /voorloopnullen/.test(w)));
});

test('a full card number keeps only the last 4 digits', () => {
  const text = [HEADER, row('P1', '2026-11-03', '-1,00', 'x', '5412 34** **** 9876')].join('\n');
  assert.equal(parseRabobankCreditCardCsv(text).accounts[0].ref.key, '9876');
});

test('invalid rows are skipped with a warning', () => {
  const text = [HEADER, row('P1', 'gisteren', '-1,00', 'x'), row('P2', '2026-11-03', '', 'x'), row('P3', '2026-11-03', '-2,00', 'ok')].join('\n');
  const r = parseRabobankCreditCardCsv(text);
  assert.equal(r.rowsTotal, 3);
  assert.deepEqual(r.accounts[0].transactions.map((t) => t.externalId), ['cc:P3']);
  assert.deepEqual(r.warnings.filter((w) => !/bevat geen saldo/.test(w)), ['Regel 2 overgeslagen: ongeldige datum "gisteren".', 'Regel 3 overgeslagen: ongeldig bedrag "".']);
});
