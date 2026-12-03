import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImportError } from '../../server/contracts.ts';
import { parseImportFile } from '../../server/import/index.ts';
import { parseRabobankAccountCsv } from '../../server/import/rabobank-account.ts';
import { ACCOUNT_CSV, fixtureText, latin1, q, utf8, withoutRaw } from './util.ts';

const HEADER = ['IBAN/BBAN', 'Munt', 'BIC', 'Volgnr', 'Datum', 'Rentedatum', 'Bedrag', 'Saldo na trn', 'Tegenrekening IBAN/BBAN', 'Naam tegenpartij', 'Naam uiteindelijke partij', 'Naam initiërende partij', 'BIC tegenpartij', 'Code', 'Batch ID', 'Transactiereferentie', 'Machtigingskenmerk', 'Incassant ID', 'Betalingskenmerk', 'Omschrijving-1', 'Omschrijving-2', 'Omschrijving-3', 'Reden retour', 'Oorspr bedrag', 'Oorspr munt', 'Koers'];

function parseLatin1() {
  return parseImportFile(latin1(fixtureText(ACCOUNT_CSV)), ACCOUNT_CSV);
}

test('Latin-1 export with the "Naam initiërende partij" header is recognised and decoded', () => {
  const r = parseLatin1();
  assert.equal(r.format, 'rabobank_account_csv');
  const cafe = r.accounts[0].transactions.find((t) => t.sequence === 12002)!;
  assert.equal(cafe.counterpartyName, 'Café Voorbeeld');
  assert.equal(cafe.description, 'Café Voorbeeld UTRECHT Apple Pay');
  assert.ok(Object.keys(cafe.raw as object).includes('Naam initiërende partij'));
});

test('the same file in UTF-8 parses identically', () => {
  assert.deepEqual(withoutRaw(parseImportFile(utf8(fixtureText(ACCOUNT_CSV)), ACCOUNT_CSV)), withoutRaw(parseLatin1()));
});

test('several accounts in one file are grouped by IBAN', () => {
  const r = parseLatin1();
  assert.equal(r.rowsTotal, 12);
  assert.deepEqual(r.accounts.map((a) => a.ref), [
    { kind: 'iban', key: 'NL00RABO0123456789', type: 'checking', currency: 'EUR', name: 'Rabobank ...6789', iban: 'NL00RABO0123456789' },
    // Only transfers + interest, no card/debit codes: recognised as a savings account.
    { kind: 'iban', key: 'NL02RABO0300065264', type: 'savings', currency: 'EUR', name: 'Rabo Spaarrekening ...5264', iban: 'NL02RABO0300065264' },
  ]);
  assert.equal(r.accounts[0].transactions.length, 9);
  assert.equal(r.accounts[1].transactions.length, 2);
});

test('field mapping: ids, amounts, counterparty, SEPA fields, codes and descriptions', () => {
  const [checking, savings] = parseLatin1().accounts;
  const bySeq = new Map(checking.transactions.map((t) => [t.sequence, t]));

  const salary = bySeq.get(12001)!;
  assert.equal(salary.externalId, 'rabo:NL00RABO0123456789:12001'); // Volgnr as integer, no leading zeros
  assert.equal(salary.amountCents, 245_000);
  assert.equal(salary.balanceAfterCents, 312_055);
  assert.equal(salary.bookingDate, '2026-10-01');
  assert.equal(salary.status, 'booked');
  assert.equal(salary.counterpartyIban, 'NL91ABNA0417164300');
  assert.equal(salary.paymentRef, 'TRX-SAL-0001'); // falls back to Transactiereferentie
  assert.equal(salary.bankCode, 'cb');

  const debit = bySeq.get(12003)!;
  assert.equal(debit.amountCents, -8900);
  assert.equal(debit.counterpartyIban, 'NL91ABNA0417164300'); // 'nl91 abna 0417 1643 00' normalised
  assert.equal(debit.creditorId, 'NL00ZZZ000000000001');
  assert.equal(debit.mandateRef, 'MANDAAT-0001');
  assert.equal(debit.description, 'Termijnbedrag oktober Klantnummer 1234'); // joined, whitespace collapsed

  const toSavings = bySeq.get(12004)!;
  assert.equal(toSavings.paymentRef, '0000111122223333'); // Betalingskenmerk wins over Transactiereferentie
  assert.equal(toSavings.counterpartyIban, 'NL02RABO0300065264');

  const quoted = bySeq.get(12010)!;
  assert.equal(quoted.amountCents, 1);
  assert.equal(quoted.description, 'Test met "aanhalingstekens", en komma');
  assert.equal(quoted.counterpartyIban, null);

  // 'Naam tegenpartij' empty -> 'Naam uiteindelijke partij'.
  const interest = savings.transactions.find((t) => t.sequence === 302)!;
  assert.equal(interest.counterpartyName, 'Voorbeeld Rentebank');
  assert.equal(interest.externalId, 'rabo:NL02RABO0300065264:302');
});

test('foreign currency columns', () => {
  const tx = parseLatin1().accounts[0].transactions.find((t) => t.sequence === 12005)!;
  assert.equal(tx.amountCents, -1234);
  assert.equal(tx.originalAmountCents, -1050);
  assert.equal(tx.originalCurrency, 'GBP');
  assert.equal(tx.fxRate, 1.175238);
  assert.equal(tx.valueDate, '2026-10-04');
  const plain = parseLatin1().accounts[0].transactions.find((t) => t.sequence === 12001)!;
  assert.equal(plain.originalAmountCents, null);
  assert.equal(plain.originalCurrency, null);
  assert.equal(plain.fxRate, null);
});

test('dates in YYYY-MM-DD, DD-MM-YYYY and YYYYMMDD', () => {
  const [checking, savings] = parseLatin1().accounts;
  assert.equal(checking.transactions.find((t) => t.sequence === 12007)!.bookingDate, '2026-10-07');
  assert.equal(savings.transactions.find((t) => t.sequence === 302)!.bookingDate, '2026-10-31');
});

test('end-of-day balance is the "Saldo na trn" of the highest Volgnr, not the last row in the file', () => {
  const [checking, savings] = parseLatin1().accounts;
  assert.deepEqual(checking.balances, [
    { date: '2026-10-01', balanceCents: 307_488 },
    { date: '2026-10-02', balanceCents: 273_588 },
    { date: '2026-10-05', balanceCents: 272_354 },
    { date: '2026-10-07', balanceCents: 272_004 },
    { date: '2026-10-08', balanceCents: 271_704 }, // Volgnr 12009 is listed before 12008
    { date: '2026-10-09', balanceCents: 271_705 },
  ]);
  assert.deepEqual(savings.balances, [
    { date: '2026-10-02', balanceCents: 1_025_000 },
    { date: '2026-10-31', balanceCents: 1_025_123 },
  ]);
});

test('invalid rows are skipped with a Dutch warning, the rest is imported', () => {
  const r = parseLatin1();
  assert.ok(!r.accounts[0].transactions.some((t) => t.sequence === 12006));
  assert.deepEqual(r.warnings, ['Regel 8 overgeslagen: ongeldig bedrag "abc".']);
});

test('columns are mapped by name: a reordered file gives the same transactions', () => {
  const text = fixtureText(ACCOUNT_CSV);
  const lines = text.trim().split('\r\n');
  const reversed = lines
    .map((l) => l.slice(1, -1).split('","').map((f) => f.replace(/""/g, '"')).reverse().map(q).join(','))
    .join('\n');
  assert.deepEqual(withoutRaw(parseRabobankAccountCsv(reversed)), withoutRaw(parseRabobankAccountCsv(text)));
});

test('optional columns may be missing', () => {
  const text = ['"IBAN/BBAN","Volgnr","Datum","Bedrag"', '"NL00RABO0123456789","000000000000000001","2026-11-01","-1,00"'].join('\n');
  const r = parseRabobankAccountCsv(text);
  const [tx] = r.accounts[0].transactions;
  assert.equal(tx.externalId, 'rabo:NL00RABO0123456789:1');
  assert.equal(tx.amountCents, -100);
  assert.equal(tx.currency, 'EUR');
  assert.equal(tx.description, '');
  assert.equal(tx.counterpartyName, null);
  assert.equal(tx.balanceAfterCents, null);
  assert.deepEqual(r.accounts[0].balances, []);
});

test('a missing required column is an ImportError', () => {
  const text = ['"IBAN/BBAN","Volgnr","Bedrag"', '"NL00RABO0123456789","1","-1,00"'].join('\n');
  assert.throws(() => parseRabobankAccountCsv(text), (e: unknown) => e instanceof ImportError && /"Datum"/.test(e.message));
});

test('the same Volgnr twice: identical rows are deduplicated, conflicting rows are reported', () => {
  const row = (amount: string) => {
    const values: Record<string, string> = { 'IBAN/BBAN': 'NL00RABO0123456789', Munt: 'EUR', Volgnr: '000000000000000007', Datum: '2026-11-02', Bedrag: amount };
    return HEADER.map((h) => q(values[h] ?? '')).join(',');
  };
  const text = [HEADER.map(q).join(','), row('-1,00'), row('-1,00'), row('-2,00')].join('\r\n');
  const r = parseRabobankAccountCsv(text);
  assert.equal(r.accounts[0].transactions.length, 1);
  assert.equal(r.accounts[0].transactions[0].amountCents, -100);
  assert.equal(r.rowsTotal, 3);
  assert.ok(r.warnings.some((w) => /1 dubbele regel/.test(w)));
  assert.ok(r.warnings.some((w) => /Regel 4 overgeslagen: volgnummer 7/.test(w)));
});

test('re-parsing is deterministic (stable external ids for idempotent imports)', () => {
  const a = parseLatin1();
  const b = parseLatin1();
  assert.deepEqual(a, b);
  const ids = a.accounts.flatMap((acc) => acc.transactions.map((t) => t.externalId));
  assert.equal(new Set(ids).size, ids.length);
});

test('a header-only export gives no rows and a warning', () => {
  const r = parseImportFile(latin1(HEADER.map(q).join(',') + '\r\n'), ACCOUNT_CSV);
  assert.equal(r.rowsTotal, 0);
  assert.deepEqual(r.accounts, []);
  assert.deepEqual(r.warnings, ['Geen transacties gevonden in dit bestand.']);
});

test('rows without a Volgnr get a content id, numbered per identical row', () => {
  const text = [
    '"IBAN/BBAN","Volgnr","Datum","Bedrag","Saldo na trn","Naam tegenpartij"',
    '"NL00RABO0123456789","","2026-11-01","-3,50","+10,00","Voorbeeld Koffiebar"',
    '"NL00RABO0123456789","","2026-11-01","-3,50","+6,50","Voorbeeld Koffiebar"',
  ].join('\n');
  const r = parseRabobankAccountCsv(text);
  const ids = r.accounts[0].transactions.map((t) => t.externalId);
  assert.equal(ids.length, 2);
  assert.match(ids[0], /^raboh:NL00RABO0123456789:2026-11-01:-350:[0-9a-f]{12}#1$/);
  assert.equal(ids[1], ids[0].replace(/#1$/, '#2'));
  assert.ok(r.warnings.some((w) => /zonder volgnummer/.test(w)));
  // Without Volgnr the last row of the day (file order) gives the end-of-day balance.
  assert.deepEqual(r.accounts[0].balances, [{ date: '2026-11-01', balanceCents: 650 }]);
});
