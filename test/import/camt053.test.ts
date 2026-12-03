import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImportError } from '../../server/contracts.ts';
import { parseCamt053 } from '../../server/import/camt053.ts';
import { parseImportFile } from '../../server/import/index.ts';
import { fixtureBytes, fixtureText, utf8 } from './util.ts';

function v02() {
  return parseImportFile(fixtureBytes('camt053-v02.xml'), 'camt053-v02.xml');
}

/** Wraps entries in a minimal statement for small inline cases. */
function statement(entries: string, extra = ''): string {
  return `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
    <Acct><Id><IBAN>NL00RABO0123456789</IBAN></Id><Ccy>EUR</Ccy></Acct>${extra}${entries}</Stmt></BkToCstmrStmt></Document>`;
}

test('statement: account, closing balances (CLBD over CLAV, OPBD ignored)', () => {
  const r = v02();
  assert.equal(r.format, 'camt053');
  assert.equal(r.accounts.length, 1); // two statements of the same account are merged
  const [acc] = r.accounts;
  assert.deepEqual(acc.ref, { kind: 'iban', key: 'NL00RABO0123456789', type: 'checking', currency: 'EUR', name: 'Rabobank ...6789', iban: 'NL00RABO0123456789' });
  assert.deepEqual(acc.balances, [
    { date: '2026-10-30', balanceCents: 298_779 },
    { date: '2026-10-31', balanceCents: 298_480 },
  ]);
  assert.equal(acc.transactions.length, 12);
  assert.equal(r.rowsTotal, 13);
  // The transactions of 30 October add up to CLBD - OPBD.
  const sum30 = acc.transactions.filter((t) => t.bookingDate === '2026-10-30').reduce((s, t) => s + t.amountCents, 0);
  assert.equal(sum30, 298_779 - 100_000);
});

test('CRDT entry: the debtor is the counterparty; Ustrd lines are joined', () => {
  const salary = v02().accounts[0].transactions.find((t) => t.externalId === 'camt:REF-0001')!;
  assert.equal(salary.amountCents, 250_000);
  assert.equal(salary.status, 'booked');
  assert.equal(salary.bookingDate, '2026-10-30');
  assert.equal(salary.valueDate, '2026-10-30');
  assert.equal(salary.counterpartyName, 'Voorbeeld Werkgever BV');
  assert.equal(salary.counterpartyIban, 'NL91ABNA0417164300');
  assert.equal(salary.description, 'Salaris oktober 2026');
  assert.equal(salary.paymentRef, 'E2E-0001');
  assert.equal(salary.bankCode, 'PMNT/RCDT/ESCT');
});

test('DBIT direct debit: creditor, SEPA creditor id, mandate, structured reference, CDATA', () => {
  const dd = v02().accounts[0].transactions.find((t) => t.externalId === 'camt:REF-0002')!;
  assert.equal(dd.amountCents, -8900);
  assert.equal(dd.counterpartyName, 'Fictief Energie BV');
  assert.equal(dd.counterpartyIban, 'NL91ABNA0417164300');
  assert.equal(dd.creditorId, 'NL00ZZZ000000000001');
  assert.equal(dd.mandateRef, 'MANDAAT-0001');
  assert.equal(dd.paymentRef, '1234567890123456'); // EndToEndId 'NOTPROVIDED' is ignored
  assert.equal(dd.description, 'Termijn <oktober> & meer');
});

test('batch entry with individual amounts is split into one transaction per TxDtls', () => {
  const txs = v02().accounts[0].transactions;
  const parts = txs.filter((t) => t.externalId.startsWith('camt:REF-0003'));
  assert.deepEqual(parts.map((t) => [t.externalId, t.amountCents, t.counterpartyName, t.description, t.paymentRef]), [
    ['camt:REF-0003:1', -10_000, 'Voorbeeld Verhuur', 'Huur garagebox', 'E2E-B1'],
    ['camt:REF-0003-B', -20_000, 'Voorbeeld Opslag', 'Opslag oktober', 'E2E-B2'], // own AcctSvcrRef
  ]);
  assert.equal(parts[0].bankCode, 'BTCH');
  const raw = parts[0].raw as { Ntry: Record<string, unknown>; TxDtls: Record<string, unknown> };
  assert.equal(raw.Ntry.AcctSvcrRef, 'REF-0003');
  assert.equal(raw.Ntry.NtryDtls, undefined); // the batch is not copied into every part
  assert.ok(raw.TxDtls.RmtInf);
});

test('batch entry without individual amounts stays one transaction', () => {
  const tx = v02().accounts[0].transactions.find((t) => t.externalId === 'camt:REF-0004')!;
  assert.equal(tx.amountCents, -5000);
  assert.equal(tx.description, 'Verzamelbetaling 2 posten');
  assert.equal(tx.counterpartyName, 'Voorbeeld Club'); // the same in every TxDtls
});

test('foreign currency and value date; no bank reference -> content hash id', () => {
  const tx = v02().accounts[0].transactions.find((t) => t.counterpartyName === 'Example Hotel Group')!;
  assert.match(tx.externalId, /^camth:[0-9a-f]{16}#1$/);
  assert.equal(tx.amountCents, -5896);
  assert.equal(tx.originalAmountCents, -6425);
  assert.equal(tx.originalCurrency, 'USD');
  assert.equal(tx.fxRate, 1.0897);
  assert.equal(tx.valueDate, '2026-10-29');
  assert.equal(tx.bankCode, 'PMNT/CCRD/POSD');
});

test('two identical entries without a reference are two transactions (#1, #2)', () => {
  const coffees = v02().accounts[0].transactions.filter((t) => t.description === 'Koffie');
  assert.equal(coffees.length, 2);
  const [a, b] = coffees.map((t) => t.externalId);
  assert.match(a, /#1$/);
  assert.equal(b, a.replace(/#1$/, '#2'));
});

test('entities and numeric character references are decoded', () => {
  const tx = v02().accounts[0].transactions.find((t) => t.externalId === 'camt:REF-0008')!;
  assert.equal(tx.counterpartyName, 'Café Voorbeeld & Zn');
  assert.equal(tx.description, 'Lunch <2 pers.> "zakelijk" \'ok\' €7,25');
});

test('in-file duplicates are dropped, a reused reference with other content is kept as #2', () => {
  const r = v02();
  const ids = r.accounts[0].transactions.map((t) => t.externalId);
  assert.equal(ids.filter((id) => id === 'camt:REF-0001').length, 1);
  assert.ok(ids.includes('camt:REF-0010') && ids.includes('camt:REF-0010#2'));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(r.warnings, ['1 dubbele boeking(en) in het bestand genegeerd (zelfde bankreferentie).']);
  // Entry without TxDtls: AddtlNtryInf is the description.
  assert.equal(r.accounts[0].transactions.find((t) => t.externalId === 'camt:REF-0009')!.description, 'Rente');
});

test('re-parsing is deterministic', () => {
  assert.deepEqual(v02(), v02());
});

test('v08 with namespace prefix: Sts/Cd, Pty/Nm, DtTm, CLAV fallback, pending, INFO skipped', () => {
  const r = parseImportFile(fixtureBytes('camt053-v08.xml'), 'statement.xml');
  assert.equal(r.format, 'camt053');
  assert.deepEqual(r.warnings, ['1 informatieve boeking(en) (status INFO) overgeslagen.']);
  const [savings, other] = r.accounts;

  assert.equal(savings.ref.key, 'NL02RABO0300065264'); // spaces removed
  assert.deepEqual(savings.balances, [{ date: '2026-11-02', balanceCents: 1_025_000 }]); // only CLAV present
  const [dep] = savings.transactions;
  assert.equal(dep.externalId, 'camt:SAV-0001');
  assert.equal(dep.bookingDate, '2026-11-02'); // 2026-11-01T23:30Z is 00:30 in Amsterdam
  assert.equal(dep.counterpartyName, 'A. Voorbeeld'); // Dbtr/Pty/Nm
  assert.equal(dep.counterpartyIban, 'NL00RABO0123456789');
  assert.equal(dep.paymentRef, null); // NOTPROVIDED

  assert.equal(other.ref.name, 'ABN AMRO ...4300');
  assert.deepEqual(other.balances, [{ date: '2026-11-02', balanceCents: -1250 }]); // DBIT closing balance
  const [pending] = other.transactions;
  assert.equal(pending.status, 'pending');
  assert.equal(pending.externalId, 'camtp:ABN-P-1'); // a later booked version must not collide
  assert.equal(pending.creditorId, 'NL00ZZZ000000000002'); // Cdtr/Pty/Id/PrvtId/Othr
  assert.equal(pending.mandateRef, 'MANDAAT-0002');
  assert.equal(pending.counterpartyName, 'Voorbeeld Parkeerbedrijf');
  assert.equal(pending.amountCents, -1250);
});

test('batch amounts that do not add up: one transaction for the entry and a warning', () => {
  const xml = statement(`<Ntry><Amt Ccy="EUR">10.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-03</Dt></BookgDt>
    <AcctSvcrRef>B-1</AcctSvcrRef><NtryDtls>
      <TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">4.00</Amt></TxAmt></AmtDtls></TxDtls>
      <TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">5.00</Amt></TxAmt></AmtDtls></TxDtls>
    </NtryDtls></Ntry>`);
  const r = parseCamt053(xml);
  assert.deepEqual(r.accounts[0].transactions.map((t) => [t.externalId, t.amountCents, t.description]), [['camt:B-1', -1000, 'Verzamelboeking (2 transacties)']]);
  assert.ok(r.warnings.some((w) => /deelbedragen/.test(w)));
});

test('split batch with per-transaction direction (TxDtls/CdtDbtInd) and no references', () => {
  const xml = statement(`<Ntry><Amt Ccy="EUR">6.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-03</Dt></BookgDt>
    <NtryDtls>
      <TxDtls><Amt Ccy="EUR">10.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><RltdPties><Dbtr><Nm>Payer</Nm></Dbtr></RltdPties></TxDtls>
      <TxDtls><Amt Ccy="EUR">4.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><RltdPties><Cdtr><Nm>Payee</Nm></Cdtr></RltdPties></TxDtls>
    </NtryDtls></Ntry>`);
  const txs = parseCamt053(xml).accounts[0].transactions;
  assert.deepEqual(txs.map((t) => [t.amountCents, t.counterpartyName]), [[1000, 'Payer'], [-400, 'Payee']]);
  assert.ok(txs.every((t) => /^camth:[0-9a-f]{16}#1$/.test(t.externalId)));
  assert.notEqual(txs[0].externalId, txs[1].externalId);
});

test('invalid entries are skipped with a warning', () => {
  const xml = statement(`
    <Ntry><Amt Ccy="EUR">abc</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-11-03</Dt></BookgDt></Ntry>
    <Ntry><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>DBIT</CdtDbtInd></Ntry>
    <Ntry><Amt Ccy="EUR">2.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><ValDt><Dt>2026-11-04</Dt></ValDt><AcctSvcrRef>OK-1</AcctSvcrRef></Ntry>`);
  const r = parseCamt053(xml);
  assert.deepEqual(r.accounts[0].transactions.map((t) => [t.externalId, t.bookingDate]), [['camt:OK-1', '2026-11-04']]); // value date as fallback
  assert.deepEqual(r.warnings, ['Boeking 1 overgeslagen: ongeldig of ontbrekend bedrag.', 'Boeking 2 overgeslagen: geen boekdatum.']);
});

test('malformed XML is an ImportError with a Dutch message', () => {
  const broken = fixtureText('camt053-v02.xml').replace('</Stmt>', '');
  assert.throws(() => parseImportFile(utf8(broken), 'x.xml'), (e: unknown) => e instanceof ImportError && /beschadigd/.test(e.message));
});

test('a statement without IBAN is skipped with a warning', () => {
  const xml = `<Document><BkToCstmrStmt><Stmt><Acct><Id><Othr></Othr></Id></Acct>
    <Ntry><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-11-03</Dt></BookgDt></Ntry></Stmt></BkToCstmrStmt></Document>`;
  const r = parseCamt053(xml);
  assert.deepEqual(r.accounts, []);
  assert.ok(r.warnings[0].includes('zonder rekeningnummer'));
});
