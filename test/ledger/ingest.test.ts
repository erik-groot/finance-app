import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountRef, NormalizedTx, ParsedAccountData } from '../../server/contracts.ts';
import { all, get, run, type Db } from '../../server/db/db.ts';
import { createImportRecord, externalFamily, finishImportRecord, ingest, resolveAccount } from '../../server/ledger/ingest.ts';
import { seedIfEmpty } from '../../server/categorize/seed.ts';
import { parseImportFile } from '../../server/import/index.ts';
import { testDb } from '../helpers.ts';

const IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';
const OTHER_IBAN = 'NL91ABNA0417164300';

const checking: AccountRef = { kind: 'iban', key: IBAN, type: 'checking', currency: 'EUR', name: 'Rabo Betaalrekening' };
const bankRef: AccountRef = { kind: 'eb', key: 'idhash-1', type: 'checking', currency: 'EUR', iban: IBAN, name: 'Betaalrekening (bank)' };

function tx(p: Partial<NormalizedTx> & Pick<NormalizedTx, 'externalId' | 'bookingDate' | 'amountCents'>): NormalizedTx {
  return { currency: 'EUR', description: '', status: 'booked', raw: { id: p.externalId }, ...p };
}

/** Rabobank CSV row (family 'rabo'). */
function csvTx(seq: number, date: string, cents: number, extra: Partial<NormalizedTx> = {}): NormalizedTx {
  return tx({ externalId: `rabo:${IBAN}:${String(seq).padStart(18, '0')}`, bookingDate: date, amountCents: cents, sequence: seq, ...extra });
}

/** Enable Banking row (family 'eb'). */
function ebTx(ref: string, date: string, cents: number, extra: Partial<NormalizedTx> = {}): NormalizedTx {
  return tx({ externalId: `eb:${ref}`, bookingDate: date, amountCents: cents, ...extra });
}

const csv = (txs: NormalizedTx[], balances: ParsedAccountData['balances'] = []): ParsedAccountData[] => [{ ref: checking, transactions: txs, balances }];
const bank = (txs: NormalizedTx[], balances: ParsedAccountData['balances'] = []): ParsedAccountData[] => [{ ref: bankRef, transactions: txs, balances }];

interface Row {
  id: number; external_id: string; source: string; status: string; booking_date: string; amount_cents: number; description: string;
  counterparty_name: string | null; counterparty_iban: string | null; value_date: string | null; payment_ref: string | null;
  sequence: number | null; balance_after_cents: number | null; merchant_key: string | null; payee: string | null;
  category_id: number | null; category_source: string; notes: string | null; aliases: string | null;
}

function rows(db: Db): Row[] {
  return all<Row>(db, `SELECT *, json_extract(raw_json, '$._aliases') AS aliases FROM transactions ORDER BY booking_date, id`).map((r) => ({ ...r }));
}

function aliasIds(r: Row): string[] {
  return r.aliases ? (JSON.parse(r.aliases) as Array<{ externalId: string }>).map((a) => a.externalId) : [];
}

describe('externalFamily', () => {
  it('groups importer and bank id schemes per feed', () => {
    assert.equal(externalFamily(`rabo:${IBAN}:000000000000000001`, 'csv'), 'rabo');
    assert.equal(externalFamily(`raboh:${IBAN}:2026-10-01:-350:abc#1`, 'csv'), 'raboh'); // own family: cross-feed dedup against rabo: rows
    assert.equal(externalFamily('camt:ACCTSVCRREF1', 'csv'), 'camt');
    assert.equal(externalFamily('camtp:x', 'csv'), 'camt');
    assert.equal(externalFamily('cc:P900000000002#2', 'csv'), 'cc');
    assert.equal(externalFamily('eb:REF', 'bank'), 'eb');
    assert.equal(externalFamily('ebp:hash', 'bank'), 'eb');
    assert.equal(externalFamily('gen:csv:abcd#1', 'csv'), 'gen:csv');
    assert.equal(externalFamily('weird:1', 'bank'), 'bank/weird');
    assert.equal(externalFamily('no-prefix', 'bank'), 'src:bank');
    assert.equal(externalFamily(null, 'manual'), 'src:manual');
  });
});

describe('account resolution', () => {
  it('creates an account from an IBAN ref once, with normalised IBAN', () => {
    const db = testDb();
    const a = resolveAccount(db, { ...checking, key: 'nl00 rabo 0123 4567 89' });
    assert.equal(a.created, true);
    const b = resolveAccount(db, checking);
    assert.deepEqual(b, { id: a.id, name: 'Rabo Betaalrekening', created: false });
    const acc = get<{ iban: string; type: string; institution: string; currency: string }>(db, 'SELECT iban, type, institution, currency FROM accounts WHERE id = ?', a.id)!;
    assert.deepEqual({ ...acc }, { iban: IBAN, type: 'checking', institution: 'Rabobank', currency: 'EUR' });
  });

  it('matches cards on last 4 digits and never stores the funding IBAN on the card', () => {
    const db = testDb();
    const ref: AccountRef = { kind: 'card', key: '9876', type: 'credit_card', currency: 'EUR', iban: IBAN };
    const a = resolveAccount(db, ref);
    assert.equal(resolveAccount(db, ref).id, a.id);
    const acc = get<{ iban: string | null; card_last4: string; name: string }>(db, 'SELECT iban, card_last4, name FROM accounts WHERE id = ?', a.id)!;
    assert.equal(acc.iban, null);
    assert.equal(acc.card_last4, '9876');
    assert.equal(acc.name, 'Rabo Creditcard ...9876');
  });

  it('matches portfolios on their number', () => {
    const db = testDb();
    const ref: AccountRef = { kind: 'portfolio', key: '1234567', type: 'investment', currency: 'EUR' };
    const a = resolveAccount(db, ref);
    assert.equal(resolveAccount(db, ref).id, a.id);
    assert.equal(get<{ portfolio_number: string }>(db, 'SELECT portfolio_number FROM accounts WHERE id = ?', a.id)!.portfolio_number, '1234567');
  });

  it('matches bank accounts on the identification hash, falling back to the IBAN (and storing the hash)', () => {
    const db = testDb();
    const csvAcc = resolveAccount(db, checking);
    const conn = run(db, `INSERT INTO bank_connections (aspsp_name, aspsp_country, status) VALUES ('Rabobank', 'NL', 'active')`).lastInsertRowid;
    const viaIban = resolveAccount(db, bankRef, { connectionId: conn });
    assert.equal(viaIban.id, csvAcc.id);
    assert.equal(viaIban.created, false);
    const acc = get<{ eb_identification_hash: string; eb_connection_id: number }>(db, 'SELECT eb_identification_hash, eb_connection_id FROM accounts WHERE id = ?', csvAcc.id)!;
    assert.equal(acc.eb_identification_hash, 'idhash-1');
    assert.equal(acc.eb_connection_id, conn);
    // Later the hash alone is enough (e.g. after a re-consent the IBAN might be missing).
    assert.equal(resolveAccount(db, { ...bankRef, iban: null }).id, csvAcc.id);
  });
});

describe('ingest: exact dedup and bookkeeping', () => {
  it('re-importing the same CSV adds nothing', () => {
    const db = testDb();
    const data = csv([
      csvTx(1, '2026-10-01', 245000, { counterpartyName: 'Voorbeeld Werkgever BV', counterpartyIban: OTHER_IBAN, description: 'Salaris oktober' }),
      csvTx(2, '2026-10-01', -4567, { counterpartyName: 'Café Voorbeeld', description: 'Café Voorbeeld UTRECHT Apple Pay' }),
      csvTx(3, '2026-10-02', -350, { counterpartyName: 'Voorbeeld Koffiebar' }),
    ]);
    const first = ingest(db, data, { source: 'csv' });
    assert.equal(first.rowsNew, 3);
    assert.equal(first.accounts[0].created, true);
    const second = ingest(db, data, { source: 'csv' });
    assert.deepEqual([second.rowsNew, second.rowsDuplicate, second.accounts[0].created], [0, 3, false]);
    assert.equal(rows(db).length, 3);
  });

  it('computes merchant key and payee on insert and normalises the counterparty IBAN', () => {
    const db = testDb();
    ingest(db, csv([csvTx(1, '2026-10-01', -2345, { counterpartyName: 'ALBERT HEIJN 1234 UTRECHT', counterpartyIban: 'nl91 abna 0417 1643 00' })]), { source: 'csv' });
    const [r] = rows(db);
    assert.equal(r.merchant_key, 'albert heijn');
    assert.equal(r.payee, 'Albert Heijn');
    assert.equal(r.counterparty_iban, OTHER_IBAN);
  });

  it('records import counts when an import id is given', () => {
    const db = testDb();
    const importId = createImportRecord(db, 'CSV_A_test.csv', 'rabobank_account_csv');
    const result = ingest(db, csv([csvTx(1, '2026-10-01', -100), csvTx(2, '2026-10-01', -200)]), { source: 'csv', importId });
    finishImportRecord(db, importId, result, ['Waarschuwing van de parser.']);
    const rec = get<{ rows_total: number; rows_new: number; rows_duplicate: number; warnings_json: string }>(db, 'SELECT * FROM imports WHERE id = ?', importId)!;
    assert.deepEqual([rec.rows_total, rec.rows_new, rec.rows_duplicate], [2, 2, 0]);
    assert.deepEqual(JSON.parse(rec.warnings_json), ['Waarschuwing van de parser.']);
    assert.equal(all(db, 'SELECT id FROM transactions WHERE import_id = ?', importId).length, 2);
  });

  it('skips invalid rows with a Dutch warning and keeps the rest', () => {
    const db = testDb();
    const r = ingest(db, csv([csvTx(1, '2026-10-01', -100), csvTx(2, '01-10-2026', -100), csvTx(3, '2026-10-01', 1.5)]), { source: 'csv' });
    assert.equal(r.rowsNew, 1);
    assert.match(r.warnings[0], /2 transactie\(s\) overgeslagen/);
  });

  it('is atomic: a failing account rolls back the whole batch', () => {
    const db = testDb();
    const bad: ParsedAccountData = { ref: { kind: 'iban', key: '', type: 'checking', currency: 'EUR' }, transactions: [], balances: [] };
    assert.throws(() => ingest(db, [...csv([csvTx(1, '2026-10-01', -100)]), bad], { source: 'csv' }));
    assert.equal(rows(db).length, 0);
    assert.equal(all(db, 'SELECT id FROM accounts').length, 0);
  });

  it('stores balances as snapshots, one per date and source', () => {
    const db = testDb();
    ingest(db, csv([csvTx(1, '2026-10-01', -100)], [{ date: '2026-10-01', balanceCents: 100000 }]), { source: 'csv' });
    ingest(db, csv([], [{ date: '2026-10-01', balanceCents: 99000 }, { date: '2026-10-02', balanceCents: 98000 }]), { source: 'csv' });
    ingest(db, bank([], [{ date: '2026-10-02', balanceCents: 98000 }]), { source: 'bank' });
    const snaps = all<{ date: string; balance_cents: number; source: string }>(db, 'SELECT date, balance_cents, source FROM balance_snapshots ORDER BY date, source').map((r) => ({ ...r }));
    assert.deepEqual(snaps, [
      { date: '2026-10-01', balance_cents: 99000, source: 'csv' },
      { date: '2026-10-02', balance_cents: 98000, source: 'bank' },
      { date: '2026-10-02', balance_cents: 98000, source: 'csv' },
    ]);
  });
});

describe('ingest: cross-source dedup', () => {
  const csvCoffee = csvTx(12002, '2026-10-01', -4567, {
    counterpartyName: 'Café Voorbeeld', description: 'Café Voorbeeld UTRECHT Apple Pay', bankCode: 'ba', balanceAfterCents: 307488,
  });
  const ebCoffee = ebTx('REF-1', '2026-10-01', -4567, {
    description: 'BEA, Apple Pay CAFE VOORBEELD,PAS123 NR:XYZ 01.10.26/12:00 UTRECHT', valueDate: '2026-10-01', paymentRef: 'E2E-1',
  });

  it('CSV first, then bank: one row, missing fields filled, later syncs match exactly', () => {
    const db = testDb();
    ingest(db, csv([csvCoffee]), { source: 'csv' });
    const r = ingest(db, bank([ebCoffee]), { source: 'bank' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 1]);
    const all1 = rows(db);
    assert.equal(all1.length, 1);
    const row = all1[0];
    assert.equal(row.source, 'csv');
    assert.equal(row.external_id, csvCoffee.externalId);
    assert.equal(row.value_date, '2026-10-01');
    assert.equal(row.payment_ref, 'E2E-1');
    assert.equal(row.counterparty_name, 'Café Voorbeeld', 'existing data wins');
    assert.deepEqual(aliasIds(row), ['eb:REF-1']);

    assert.equal(ingest(db, bank([ebCoffee]), { source: 'bank' }).rowsNew, 0);
    assert.equal(ingest(db, csv([csvCoffee]), { source: 'csv' }).rowsNew, 0);
    assert.equal(rows(db).length, 1);
  });

  it('bank first, then CSV: one row, CSV details filled into the bank row', () => {
    const db = testDb();
    ingest(db, bank([ebCoffee]), { source: 'bank' });
    const r = ingest(db, csv([csvCoffee]), { source: 'csv' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 1]);
    const [row] = rows(db);
    assert.equal(rows(db).length, 1);
    assert.equal(row.source, 'bank');
    assert.equal(row.counterparty_name, 'Café Voorbeeld');
    assert.equal(row.sequence, 12002);
    assert.equal(row.balance_after_cents, 307488);
    assert.equal(row.merchant_key, 'cafe voorbeeld');
    assert.deepEqual(aliasIds(row), [csvCoffee.externalId]);
    assert.equal(ingest(db, csv([csvCoffee]), { source: 'csv' }).rowsNew, 0);
  });

  it('a CAMT.053 file and a CSV export of the same account dedup against each other', () => {
    const db = testDb();
    ingest(db, csv([csvTx(5, '2026-10-03', -8900, { counterpartyIban: OTHER_IBAN, counterpartyName: 'Fictief Energie BV' })]), { source: 'csv' });
    const camt = tx({ externalId: 'camt:ACCT-REF-5', bookingDate: '2026-10-03', amountCents: -8900, counterpartyIban: OTHER_IBAN, counterpartyName: 'FICTIEF ENERGIE B.V.', mandateRef: 'MANDAAT-0001' });
    const r = ingest(db, csv([camt]), { source: 'csv' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 1]);
    assert.equal(rows(db).length, 1);
    assert.equal(rows(db)[0].counterparty_iban, OTHER_IBAN);
    // ...and a bank sync still finds its twin in the merged row.
    assert.equal(ingest(db, bank([ebTx('R5', '2026-10-04', -8900, { counterpartyIban: OTHER_IBAN })]), { source: 'bank' }).rowsNew, 0);
    assert.equal(rows(db).length, 1);
  });

  it('keeps two identical coffees on one day as two rows on both sides', () => {
    const db = testDb();
    const cp = { counterpartyName: 'Voorbeeld Koffiebar' };
    ingest(db, csv([csvTx(1, '2026-10-07', -350, cp), csvTx(2, '2026-10-07', -350, cp)]), { source: 'csv' });
    let r = ingest(db, bank([ebTx('A', '2026-10-07', -350, cp)]), { source: 'bank' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 1]);
    r = ingest(db, bank([ebTx('A', '2026-10-07', -350, cp), ebTx('B', '2026-10-07', -350, cp)]), { source: 'bank' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 2], 'the second bank coffee takes the second CSV coffee');
    r = ingest(db, bank([ebTx('A', '2026-10-07', -350, cp), ebTx('B', '2026-10-07', -350, cp), ebTx('C', '2026-10-07', -350, cp)]), { source: 'bank' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [1, 2], 'a third coffee is new');
    const coffees = rows(db);
    assert.equal(coffees.length, 3);
    assert.deepEqual(coffees.map(aliasIds), [['eb:A'], ['eb:B'], []]);
  });

  it('two identical rows of the same feed are never merged', () => {
    const db = testDb();
    ingest(db, bank([ebTx('A', '2026-10-07', -350, { description: 'Koffie' })]), { source: 'bank' });
    const r = ingest(db, bank([ebTx('B', '2026-10-07', -350, { description: 'Koffie' })]), { source: 'bank' });
    assert.equal(r.rowsNew, 1);
    assert.equal(rows(db).length, 2);
  });

  it('pairs deterministically by date distance, not by input order', () => {
    const db = testDb();
    const cp = { counterpartyName: 'Voorbeeld Koffiebar' };
    ingest(db, csv([csvTx(1, '2026-10-01', -350, cp), csvTx(2, '2026-10-02', -350, cp)]), { source: 'csv' });
    ingest(db, bank([ebTx('LATE', '2026-10-02', -350, cp), ebTx('EARLY', '2026-10-01', -350, cp)]), { source: 'bank' });
    assert.deepEqual(rows(db).map(aliasIds), [['eb:EARLY'], ['eb:LATE']]);
  });

  it('does not merge different counterparties, other amounts or dates outside the window', () => {
    const db = testDb();
    ingest(db, csv([
      csvTx(1, '2026-10-10', -5000, { counterpartyIban: OTHER_IBAN, counterpartyName: 'Verhuurder' }),
      csvTx(2, '2026-10-10', -1234, { counterpartyName: 'Jumbo Utrecht' }),
      csvTx(3, '2026-10-10', -999, { counterpartyName: 'Lidl' }),
    ]), { source: 'csv' });
    const r = ingest(db, bank([
      ebTx('X1', '2026-10-10', -5000, { counterpartyIban: SAVINGS_IBAN, counterpartyName: 'Iemand anders' }), // other IBAN
      ebTx('X2', '2026-10-10', -1234, { counterpartyName: 'Albert Heijn 1234' }), // other shop
      ebTx('X3', '2026-10-13', -999, { counterpartyName: 'Lidl' }), // 3 days later
    ]), { source: 'bank' });
    assert.equal(r.rowsNew, 3);
    assert.equal(rows(db).length, 6);
  });

  it('re-categorises a merged row when the other feed brings a stronger identifier', () => {
    const db = testDb();
    seedIfEmpty(db);
    const energy = get<{ id: number }>(db, `SELECT id FROM categories WHERE name = 'Energie'`)!.id;
    run(db, `INSERT INTO rules (field, operator, value, category_id, origin) VALUES ('creditor_id', 'equals', 'NL00ZZZ000000000001', ?, 'learned')`, energy);
    ingest(db, bank([ebTx('INC1', '2026-10-02', -8900, { description: 'Termijnbedrag oktober' })]), { source: 'bank' });
    assert.equal(rows(db)[0].category_id, null);
    ingest(db, csv([csvTx(3, '2026-10-02', -8900, { counterpartyIban: OTHER_IBAN, counterpartyName: 'Fictief Energie BV', creditorId: 'NL00ZZZ000000000001' })]), { source: 'csv' });
    assert.equal(rows(db).length, 1);
    assert.equal(rows(db)[0].category_id, energy);
  });

  it('merges within ±2 days when the counterparty is unknown on one side', () => {
    const db = testDb();
    ingest(db, csv([csvTx(1, '2026-10-10', -2500, { counterpartyName: 'Voorbeeld Webwinkel' })]), { source: 'csv' });
    const r = ingest(db, bank([ebTx('Y', '2026-10-12', -2500, { description: 'Betaling 123' })]), { source: 'bank' });
    assert.equal(r.rowsNew, 0);
    assert.equal(rows(db).length, 1);
  });
});

describe('ingest: pending bank rows', () => {
  const pending = (id: string, date: string, cents: number, extra: Partial<NormalizedTx> = {}) =>
    tx({ externalId: `ebp:${id}`, bookingDate: date, amountCents: cents, status: 'pending', counterpartyName: 'Voorbeeld Tankstation', ...extra });

  it('refreshes a pending row in place on the next sync', () => {
    const db = testDb();
    const r1 = ingest(db, bank([pending('p1', '2026-11-30', -5000)]), { source: 'bank' });
    assert.equal(r1.rowsNew, 1);
    const id = rows(db)[0].id;
    const r2 = ingest(db, bank([pending('p1', '2026-11-30', -5000, { description: 'bijgewerkt' })]), { source: 'bank' });
    assert.deepEqual([r2.rowsNew, r2.rowsDuplicate], [0, 1]);
    assert.equal(rows(db).length, 1);
    assert.equal(rows(db)[0].id, id);
    assert.equal(rows(db)[0].description, 'bijgewerkt');
  });

  it('pending -> booked under a new id: the pending row is replaced and manual work carries over', () => {
    const db = testDb();
    seedIfEmpty(db);
    const fun = get<{ id: number }>(db, `SELECT id FROM categories WHERE name = 'Uitjes & cultuur'`)!.id;
    ingest(db, bank([pending('p1', '2026-11-29', -5000)]), { source: 'bank' });
    run(db, `UPDATE transactions SET category_id = ?, category_source = 'manual', notes = 'met vrienden'`, fun);
    const r = ingest(db, bank([ebTx('B1', '2026-12-01', -5000, { counterpartyName: 'Voorbeeld Tankstation' })]), { source: 'bank' });
    assert.equal(r.rowsNew, 1);
    const all1 = rows(db);
    assert.equal(all1.length, 1);
    assert.deepEqual([all1[0].status, all1[0].external_id, all1[0].category_id, all1[0].category_source, all1[0].notes], ['booked', 'eb:B1', fun, 'manual', 'met vrienden']);
  });

  it('pending -> booked under the same id: promoted in place', () => {
    const db = testDb();
    ingest(db, bank([tx({ externalId: 'eb:SAME', bookingDate: '2026-11-30', amountCents: -4200, status: 'pending' })]), { source: 'bank' });
    const id = rows(db)[0].id;
    const r = ingest(db, bank([ebTx('SAME', '2026-12-01', -4250)]), { source: 'bank' });
    assert.equal(r.rowsNew, 0);
    assert.deepEqual(rows(db).map((x) => [x.id, x.status, x.booking_date, x.amount_cents]), [[id, 'booked', '2026-12-01', -4250]]);
  });

  it('a pending row that disappeared from the feed (cancelled) is removed', () => {
    const db = testDb();
    ingest(db, bank([pending('p1', '2026-11-30', -5000)]), { source: 'bank' });
    ingest(db, bank([]), { source: 'bank' });
    assert.equal(rows(db).length, 0);
  });

  it('a CSV with the booked row supersedes a pending bank row', () => {
    const db = testDb();
    ingest(db, bank([pending('p1', '2026-11-29', -5000)]), { source: 'bank' });
    run(db, `UPDATE transactions SET notes = 'tanken'`);
    const r = ingest(db, csv([csvTx(9, '2026-11-30', -5000, { counterpartyName: 'Voorbeeld Tankstation' })]), { source: 'csv' });
    assert.equal(r.rowsNew, 1);
    const all1 = rows(db);
    assert.deepEqual(all1.map((x) => [x.status, x.source, x.notes]), [['booked', 'csv', 'tanken']]);
  });

  it('a pending bank row whose booked twin is already in the CSV is not added', () => {
    const db = testDb();
    ingest(db, csv([csvTx(9, '2026-11-30', -5000, { counterpartyName: 'Voorbeeld Tankstation' })]), { source: 'csv' });
    const r = ingest(db, bank([pending('p1', '2026-11-29', -5000)]), { source: 'bank' });
    assert.deepEqual([r.rowsNew, r.rowsDuplicate], [0, 1]);
    assert.equal(rows(db).length, 1);
  });

  it('a booked row in the same sync does not swallow a separate new pending row', () => {
    const db = testDb();
    const cp = { counterpartyName: 'Voorbeeld Koffiebar' };
    ingest(db, bank([ebTx('B1', '2026-11-30', -350, cp), pending('p2', '2026-12-01', -350, cp)]), { source: 'bank' });
    assert.deepEqual(rows(db).map((x) => x.status), ['booked', 'pending']);
  });
});

describe('ingest: transfers, categories and investments', () => {
  it('detects own-account transfers and categorises new rows after inserting', () => {
    const db = testDb();
    seedIfEmpty(db);
    const savingsRef: AccountRef = { kind: 'iban', key: SAVINGS_IBAN, type: 'savings', currency: 'EUR', name: 'Spaarrekening' };
    ingest(db, [
      { ref: checking, transactions: [
        csvTx(1, '2026-10-02', -25000, { counterpartyIban: SAVINGS_IBAN, counterpartyName: 'A. Voorbeeld', description: 'Sparen' }),
        csvTx(2, '2026-10-03', -2345, { counterpartyName: 'Albert Heijn 1234 Utrecht' }),
      ], balances: [] },
      { ref: savingsRef, transactions: [
        tx({ externalId: `rabo:${SAVINGS_IBAN}:000000000000000301`, bookingDate: '2026-10-02', amountCents: 25000, counterpartyIban: IBAN, counterpartyName: 'A. Voorbeeld', description: 'Sparen' }),
      ], balances: [] },
    ], { source: 'csv' });
    const r = all<{ amount_cents: number; is_transfer: number; transfer_pair_id: number | null; name: string | null }>(
      db, `SELECT t.amount_cents, t.is_transfer, t.transfer_pair_id, c.name FROM transactions t LEFT JOIN categories c ON c.id = t.category_id ORDER BY t.id`,
    ).map((x) => ({ ...x }));
    assert.equal(r[0].is_transfer, 1);
    assert.equal(r[0].name, 'Eigen rekeningen');
    assert.equal(r[2].is_transfer, 1);
    assert.ok(r[0].transfer_pair_id && r[2].transfer_pair_id);
    assert.deepEqual([r[1].is_transfer, r[1].name], [0, 'Boodschappen']);
  });

  it('stores trades and positions, and position values as a csv snapshot', () => {
    const db = testDb();
    const ref: AccountRef = { kind: 'portfolio', key: '7654321', type: 'investment', currency: 'EUR' };
    const r = ingest(db, [{
      ref, transactions: [], balances: [],
      trades: [
        { externalId: 'inv:1', date: '2026-01-09', kind: 'buy', isin: 'NL0000000019', securityName: 'Voorbeeld Wereld Indexfonds', quantity: 3, price: 90.5, amountCents: -27350, raw: {} },
        { externalId: 'inv:2', date: '2026-03-31', kind: 'fee', amountCents: -375, raw: {} },
      ],
    }], { source: 'csv' });
    assert.equal(r.rowsNew, 2);
    assert.equal(ingest(db, [{ ref, transactions: [], balances: [], trades: [{ externalId: 'inv:1', date: '2026-01-09', kind: 'buy', isin: 'NL0000000019', quantity: 3, raw: {} }] }], { source: 'csv' }).rowsDuplicate, 1);
    const pos = get<{ quantity: number }>(db, 'SELECT quantity FROM positions')!;
    assert.equal(pos.quantity, 3);

    const holdings: ParsedAccountData = {
      ref, transactions: [], balances: [],
      positions: [
        { isin: 'NL0000000019', name: 'Voorbeeld Wereld Indexfonds', quantity: 15, date: '2026-11-30', valueCents: 123150 },
        { isin: 'IE0000000077', name: 'Voorbeeld Obligatiefonds', quantity: 30.5, date: '2026-11-30', valueCents: 30500 },
      ],
    };
    const h = ingest(db, [holdings], { source: 'csv' });
    assert.equal(h.rowsNew, 2);
    assert.deepEqual(all<{ isin: string; quantity: number }>(db, 'SELECT s.isin, p.quantity FROM positions p JOIN securities s ON s.id = p.security_id ORDER BY s.isin').map((x) => [x.isin, x.quantity]),
      [['IE0000000077', 30.5], ['NL0000000019', 15]]);
    assert.deepEqual({ ...get(db, `SELECT date, balance_cents, source FROM balance_snapshots`)! }, { date: '2026-11-30', balance_cents: 153650, source: 'csv' });
    assert.equal(ingest(db, [holdings], { source: 'csv' }).rowsDuplicate, 2, 'same holdings again');
  });

  it('does not write a partial portfolio value when a position has no value', () => {
    const db = testDb();
    const ref: AccountRef = { kind: 'portfolio', key: '1111111', type: 'investment', currency: 'EUR' };
    ingest(db, [{ ref, transactions: [], balances: [], positions: [
      { isin: 'NL0000000019', quantity: 1, date: '2026-11-30', valueCents: 8000 },
      { isin: 'IE0000000077', quantity: 2, date: '2026-11-30', valueCents: null },
    ] }], { source: 'csv' });
    assert.equal(all(db, 'SELECT id FROM balance_snapshots').length, 0);
  });
});

describe('ingest: real parser output (synthetic fixtures)', () => {
  const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'import', name)));

  it('account CSV: second import adds nothing, card CSV settlement is a transfer', () => {
    const db = testDb();
    seedIfEmpty(db);
    const parsed = parseImportFile(fixture('CSV_A_NL00RABO0123456789_EUR_20261001_20261031.csv'), 'CSV_A_NL00RABO0123456789_EUR_20261001_20261031.csv');
    const first = ingest(db, parsed.accounts, { source: 'csv' });
    assert.ok(first.rowsNew > 0);
    const second = ingest(db, parsed.accounts, { source: 'csv' });
    assert.equal(second.rowsNew, 0);
    assert.equal(second.rowsDuplicate, first.rowsNew + first.rowsDuplicate);

    const card = parseImportFile(fixture('RA_CC_9876_20261001_20261031.csv'), 'RA_CC_9876_20261001_20261031.csv');
    const c1 = ingest(db, card.accounts, { source: 'csv' });
    assert.ok(c1.rowsNew > 0);
    assert.equal(ingest(db, card.accounts, { source: 'csv' }).rowsNew, 0);
    const settlement = get<{ is_transfer: number; name: string | null }>(
      db,
      `SELECT t.is_transfer, c.name FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id
       WHERE a.type = 'credit_card' AND t.description LIKE 'BIJSCHRIJVING SALDO%'`,
    );
    assert.deepEqual({ ...settlement! }, { is_transfer: 1, name: 'Creditcard aflossing' });
  });
});
