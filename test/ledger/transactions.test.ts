import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run, type Db } from '../../server/db/db.ts';
import { HttpError } from '../../server/http/router.ts';
import {
  createManualTransaction, deleteManualTransaction, getTransaction, patchTransaction, queryTransactions, similarInfo,
} from '../../server/ledger/transactions.ts';
import { detectTransfers } from '../../server/ledger/transfers.ts';
import { seedIfEmpty } from '../../server/categorize/seed.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

function httpError(status: number, message?: RegExp) {
  return (err: unknown) => err instanceof HttpError && err.status === status && (!message || message.test(err.message));
}

function fixture() {
  const db = testDb();
  const checking = addAccount(db, { name: 'Betaalrekening', iban: 'NL00RABO0123456789' });
  const savings = addAccount(db, { name: 'Spaarrekening', type: 'savings', iban: 'NL02RABO0300065264' });
  const invest = addAccount(db, { name: 'Beleggen', type: 'investment', portfolioNumber: '1234567' });
  const groceries = addCategory(db, 'Boodschappen');
  const salary = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const own = addCategory(db, 'Eigen rekeningen', 'transfer', 'Overboekingen');
  const ids = {
    salary: addTx(db, { accountId: checking, date: '2026-11-25', cents: 245000, description: 'Salaris november', counterpartyName: 'Voorbeeld Werkgever BV', categoryId: salary }),
    ah1: addTx(db, { accountId: checking, date: '2026-11-03', cents: -2345, description: 'Apple Pay', counterpartyName: 'Albert Heijn 1234', categoryId: groceries }),
    ah2: addTx(db, { accountId: checking, date: '2026-11-10', cents: -5000, description: 'Apple Pay', counterpartyName: 'Albert Heijn 1234', categoryId: groceries }),
    refund: addTx(db, { accountId: checking, date: '2026-11-12', cents: 1000, description: 'Retour statiegeld', counterpartyName: 'Albert Heijn 1234', categoryId: groceries }),
    coffee: addTx(db, { accountId: checking, date: '2026-11-12', cents: -350, description: 'Koffie 100%_zeker', counterpartyName: 'Voorbeeld Koffiebar' }),
    gift: addTx(db, { accountId: checking, date: '2026-11-14', cents: 2500, description: 'Terugbetaling etentje', counterpartyName: 'J. Jansen' }),
    toSavings: addTx(db, { accountId: checking, date: '2026-11-15', cents: -50000, description: 'Sparen', counterpartyIban: 'NL02RABO0300065264', isTransfer: true }),
    savingsIn: addTx(db, { accountId: savings, date: '2026-11-15', cents: 50000, description: 'Sparen', isTransfer: true }),
    pending: addTx(db, { accountId: checking, date: '2026-11-30', cents: -4200, description: 'Tankstation', status: 'pending' }),
    dividend: addTx(db, { accountId: invest, date: '2026-11-20', cents: 1234, description: 'Dividend' }),
    october: addTx(db, { accountId: checking, date: '2026-10-28', cents: -9900, description: 'Oude boodschappen', counterpartyName: 'Jumbo', categoryId: groceries }),
  };
  run(db, `UPDATE transactions SET category_id = ?, category_source = 'rule' WHERE id IN (?, ?)`, own, ids.toSavings, ids.savingsIn);
  return { db, checking, savings, invest, groceries, salary, own, ids };
}

const idsOf = (r: { items: Array<{ id: number }> }) => r.items.map((t) => t.id);

describe('queryTransactions', () => {
  it('lists newest first with sequence and id as tie-breakers', () => {
    const db = testDb();
    const acc = addAccount(db);
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1 });
    const b = addTx(db, { accountId: acc, date: '2026-11-01', cents: -2 });
    const c = addTx(db, { accountId: acc, date: '2026-11-01', cents: -3 });
    const d = addTx(db, { accountId: acc, date: '2026-11-02', cents: -4 });
    run(db, 'UPDATE transactions SET sequence = ? WHERE id = ?', 20, a);
    run(db, 'UPDATE transactions SET sequence = ? WHERE id = ?', 10, b);
    run(db, 'UPDATE transactions SET sequence = ? WHERE id = ?', 10, c);
    assert.deepEqual(idsOf(queryTransactions(db, {})), [d, a, c, b]);
  });

  it('filters on account, category, dates and absolute amount', () => {
    const { db, savings, groceries, ids } = fixture();
    assert.deepEqual(idsOf(queryTransactions(db, { accountId: savings })), [ids.savingsIn]);
    assert.deepEqual(idsOf(queryTransactions(db, { categoryId: groceries })), [ids.refund, ids.ah2, ids.ah1, ids.october]);
    assert.deepEqual(idsOf(queryTransactions(db, { from: '2026-11-12', to: '2026-11-14' })).sort(), [ids.refund, ids.coffee, ids.gift].sort());
    assert.deepEqual(idsOf(queryTransactions(db, { minCents: 2500, maxCents: 5000 })).sort(), [ids.ah2, ids.gift, ids.pending].sort());
  });

  it('uncategorized means no category, not a transfer, not on an investment account', () => {
    const { db, ids } = fixture();
    assert.deepEqual(idsOf(queryTransactions(db, { uncategorized: true })).sort(), [ids.coffee, ids.gift, ids.pending].sort());
  });

  it('kind filters follow the report definitions', () => {
    const { db, ids } = fixture();
    assert.deepEqual(idsOf(queryTransactions(db, { kind: 'transfer' })).sort(), [ids.toSavings, ids.savingsIn].sort());
    assert.deepEqual(idsOf(queryTransactions(db, { kind: 'income' })).sort(), [ids.salary, ids.gift].sort(), 'investment accounts and transfers are not income');
    assert.deepEqual(idsOf(queryTransactions(db, { kind: 'expense' })).sort(), [ids.ah1, ids.ah2, ids.refund, ids.coffee, ids.pending, ids.october].sort());
  });

  it('searches payee, description, counterparty and notes; every word must match', () => {
    const { db, ids } = fixture();
    run(db, `UPDATE transactions SET notes = 'verjaardag oma' WHERE id = ?`, ids.gift);
    assert.deepEqual(idsOf(queryTransactions(db, { q: 'verjaardag' })), [ids.gift]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: 'albert retour' })), [ids.refund]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: 'WERKGEVER' })), [ids.salary]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: 'NL02RABO' })), [ids.toSavings]);
  });

  it('treats LIKE wildcards literally and matches amounts written as euros', () => {
    const { db, ids } = fixture();
    assert.deepEqual(idsOf(queryTransactions(db, { q: '100%_' })), [ids.coffee]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: '%' })), [ids.coffee]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: '3,50' })), [ids.coffee]);
    assert.deepEqual(idsOf(queryTransactions(db, { q: "'; DROP TABLE transactions; --" })), []);
    assert.ok(get(db, 'SELECT COUNT(*) AS n FROM transactions'));
  });

  it('paginates with a default and maximum limit, totals cover the whole filtered set', () => {
    const db = testDb();
    const acc = addAccount(db);
    for (let i = 0; i < 620; i++) addTx(db, { accountId: acc, date: '2026-11-01', cents: i % 2 === 0 ? -100 : 300 });
    const page = queryTransactions(db, {});
    assert.equal(page.items.length, 100);
    assert.equal(page.total, 620);
    assert.equal(page.expenseCents, 310 * 100);
    assert.equal(page.incomeCents, 310 * 300);
    assert.equal(queryTransactions(db, { limit: 10_000 }).items.length, 500);
    assert.equal(queryTransactions(db, { limit: 0 }).items.length, 1);
    assert.equal(queryTransactions(db, { limit: 50, offset: 600 }).items.length, 20);
    assert.equal(queryTransactions(db, { offset: -5 }).items.length, 100);
  });

  it('totals exclude transfers, pending rows and investment accounts, and net refunds per category', () => {
    const { db } = fixture();
    const r = queryTransactions(db, { from: '2026-11-01', to: '2026-11-30' });
    // Income: salary 2450,00 + uncategorised 25,00 back from a friend.
    assert.equal(r.incomeCents, 245000 + 2500);
    // Expense: groceries 23,45 + 50,00 - 10,00 refund, plus the uncategorised coffee.
    assert.equal(r.expenseCents, 2345 + 5000 - 1000 + 350);
    assert.equal(r.total, 10, 'the list itself includes everything');
  });
});

describe('getTransaction', () => {
  it('maps the row and 404s on unknown ids', () => {
    const { db, ids, groceries } = fixture();
    const t = getTransaction(db, ids.ah1);
    assert.equal(t.categoryId, groceries);
    assert.equal(t.categoryName, 'Boodschappen');
    assert.equal(t.accountName, 'Betaalrekening');
    assert.throws(() => getTransaction(db, 9999), httpError(404, /niet gevonden/));
  });
});

describe('patchTransaction', () => {
  function seeded() {
    const db = testDb();
    seedIfEmpty(db);
    const acc = addAccount(db, { iban: 'NL00RABO0123456789' });
    const cat = (name: string) => get<{ id: number }>(db, 'SELECT id FROM categories WHERE name = ?', name)!.id;
    return { db, acc, cat };
  }

  it('a manual category becomes manual, learns a rule and can apply to similar rows', () => {
    const { db, acc, cat } = seeded();
    const hobby = cat("Hobby's");
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1500, merchantKey: 'voorbeeld modelbouw', counterpartyName: 'Voorbeeld Modelbouw' });
    const b = addTx(db, { accountId: acc, date: '2026-11-08', cents: -2500, merchantKey: 'voorbeeld modelbouw' });
    const c = addTx(db, { accountId: acc, date: '2026-11-09', cents: -3500, merchantKey: 'voorbeeld modelbouw', categoryId: cat('Kleding') });
    run(db, `UPDATE transactions SET rule_id = (SELECT MIN(id) FROM rules), category_source = 'rule', category_id = ? WHERE id = ?`, cat('Boodschappen'), a);

    const info = similarInfo(db, a);
    assert.deepEqual({ ...info, items: info.items.map((t) => t.id) }, { count: 1, field: 'merchant_key', value: 'voorbeeld modelbouw', direction: 'out', operator: 'equals', items: [b] });
    const res = patchTransaction(db, a, { categoryId: hobby, applyToSimilar: true });
    assert.equal(res.transaction.categoryId, hobby);
    assert.equal(res.transaction.categorySource, 'manual');
    assert.equal(res.transaction.ruleId, null);
    assert.equal(res.rule?.origin, 'learned');
    assert.equal(res.rule?.value, 'voorbeeld modelbouw');
    assert.equal(res.updatedSimilar, 1);
    assert.equal(getTransaction(db, b).categoryId, hobby);
    assert.equal(getTransaction(db, b).ruleId, res.rule?.id);
    assert.equal(getTransaction(db, c).categoryName, 'Kleding', 'manual rows are never overwritten');
  });

  it('similarIds limits "apply to similar" to the rows the user ticked; unknown ids are ignored', () => {
    const { db, acc, cat } = seeded();
    const hobby = cat("Hobby's");
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1500, merchantKey: 'voorbeeld modelbouw' });
    const b = addTx(db, { accountId: acc, date: '2026-11-08', cents: -2500, merchantKey: 'voorbeeld modelbouw' });
    const c = addTx(db, { accountId: acc, date: '2026-11-09', cents: -3500, merchantKey: 'voorbeeld modelbouw' });
    const other = addTx(db, { accountId: acc, date: '2026-11-09', cents: -900, merchantKey: 'voorbeeld bakker' });
    const info = similarInfo(db, a);
    assert.deepEqual(info.items.map((t) => t.id), [c, b], 'newest first');

    const res = patchTransaction(db, a, { categoryId: hobby, learn: false, applyToSimilar: true, similarIds: [c, other] });
    assert.equal(res.updatedSimilar, 1);
    assert.equal(res.rule, null);
    assert.equal(getTransaction(db, c).categoryId, hobby);
    assert.equal(getTransaction(db, c).categorySource, 'manual', 'without a rule the ticked rows become manual');
    assert.equal(getTransaction(db, b).categoryId, null, 'unticked row unchanged');
    assert.equal(getTransaction(db, other).categoryId, null, 'an id that is not similar is ignored');

    const none = patchTransaction(db, b, { categoryId: hobby, learn: false, applyToSimilar: true, similarIds: [] });
    assert.equal(none.updatedSimilar, 0);
  });

  it('an edited rule condition drives both the learned rule and which rows are similar', () => {
    const { db, acc, cat } = seeded();
    const hobby = cat("Hobby's");
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1500, description: 'Voorbeeld Modelbouw Utrecht', merchantKey: 'voorbeeld modelbouw utrecht' });
    const b = addTx(db, { accountId: acc, date: '2026-11-08', cents: -2500, description: 'Voorbeeld Modelbouw Amersfoort', merchantKey: 'voorbeeld modelbouw amersfoort' });
    const refund = addTx(db, { accountId: acc, date: '2026-11-09', cents: 700, description: 'Voorbeeld Modelbouw retour', merchantKey: 'voorbeeld modelbouw retour' });
    assert.equal(similarInfo(db, a).count, 0, 'the default (exact shop) matches nothing else');

    const cond = { field: 'merchant_key' as const, operator: 'starts_with' as const, value: 'voorbeeld modelbouw', direction: 'out' as const };
    const info = similarInfo(db, a, cond);
    assert.deepEqual(info.items.map((t) => t.id), [b], 'the refund goes the other way');
    assert.equal(info.operator, 'starts_with');

    const res = patchTransaction(db, a, { categoryId: hobby, learn: true, applyToSimilar: true, similarIds: [b, refund], rule: cond });
    assert.equal(res.updatedSimilar, 1);
    assert.equal(res.rule?.operator, 'starts_with');
    assert.equal(res.rule?.value, 'voorbeeld modelbouw');
    assert.equal(res.rule?.direction, 'out');
    assert.equal(getTransaction(db, b).ruleId, res.rule?.id);
    assert.equal(getTransaction(db, refund).categoryId, null);
  });

  it('learn: false does not create a rule; an unchanged category does not learn by default', () => {
    const { db, acc, cat } = seeded();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1500, merchantKey: 'voorbeeld modelbouw' });
    assert.equal(patchTransaction(db, t, { categoryId: cat("Hobby's"), learn: false }).rule, null);
    assert.equal(patchTransaction(db, t, { categoryId: cat("Hobby's") }).rule, null);
    assert.equal(all(db, `SELECT id FROM rules WHERE origin = 'learned'`).length, 0);
  });

  it('marking as transfer clears a non-transfer category; a transfer category marks the row', () => {
    const { db, acc, cat } = seeded();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, description: 'Naar partner', categoryId: cat('Boodschappen') });
    let r = patchTransaction(db, t, { isTransfer: true });
    assert.deepEqual([r.transaction.isTransfer, r.transaction.categoryId, r.transaction.categorySource], [true, null, 'manual']);
    r = patchTransaction(db, t, { isTransfer: true, categoryId: cat('Eigen rekeningen'), learn: false });
    assert.deepEqual([r.transaction.isTransfer, r.transaction.categoryName], [true, 'Eigen rekeningen']);
    r = patchTransaction(db, t, { categoryId: cat('Cadeaus & goede doelen'), learn: false });
    assert.deepEqual([r.transaction.isTransfer, r.transaction.categoryName], [false, 'Cadeaus & goede doelen']);
    r = patchTransaction(db, t, { categoryId: cat('Eigen rekeningen'), learn: false });
    assert.equal(r.transaction.isTransfer, true);
  });

  it('unmarking a detected transfer unpairs both legs and sticks on re-detection', () => {
    const { db, acc } = seeded();
    const savings = addAccount(db, { type: 'savings', iban: 'NL02RABO0300065264' });
    const out = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, counterpartyIban: 'NL02RABO0300065264' });
    const inn = addTx(db, { accountId: savings, date: '2026-11-01', cents: 5000, counterpartyIban: 'NL00RABO0123456789' });
    detectTransfers(db);
    assert.equal(getTransaction(db, out).transferAccountId, savings);
    const r = patchTransaction(db, out, { isTransfer: false });
    assert.deepEqual([r.transaction.isTransfer, r.transaction.transferAccountId, r.transaction.categoryId], [false, null, null]);
    assert.equal(get<{ p: number | null }>(db, 'SELECT transfer_pair_id AS p FROM transactions WHERE id = ?', inn)!.p, null);
    detectTransfers(db);
    assert.equal(getTransaction(db, out).isTransfer, false, 'the explicit choice is respected');
  });

  it('edits payee and notes; an empty payee falls back to the normalised merchant', () => {
    const { db, acc } = seeded();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -350, counterpartyName: 'CCV*BAKKERIJ DE ZON' });
    let r = patchTransaction(db, t, { payee: '  Bakker om de hoek ', notes: '  zondagsbroodjes ' });
    assert.deepEqual([r.transaction.payee, r.transaction.notes], ['Bakker om de hoek', 'zondagsbroodjes']);
    r = patchTransaction(db, t, { payee: '', notes: null });
    assert.deepEqual([r.transaction.payee, r.transaction.notes], ['Bakkerij de Zon', null]);
    assert.equal(r.transaction.categorySource, 'none', 'payee/notes edits do not touch the category');
  });

  it('rejects unknown categories and transactions', () => {
    const { db, acc } = seeded();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -350 });
    assert.throws(() => patchTransaction(db, t, { categoryId: 99999 }), httpError(400, /Categorie bestaat niet/));
    assert.throws(() => patchTransaction(db, 99999, { notes: 'x' }), httpError(404));
  });

  it('clearing the category removes the learned rule', () => {
    const { db, acc, cat } = seeded();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1500, merchantKey: 'voorbeeld modelbouw' });
    patchTransaction(db, t, { categoryId: cat("Hobby's") });
    assert.equal(all(db, `SELECT id FROM rules WHERE origin = 'learned'`).length, 1);
    const r = patchTransaction(db, t, { categoryId: null, learn: true });
    assert.equal(r.transaction.categoryId, null);
    assert.equal(all(db, `SELECT id FROM rules WHERE origin = 'learned'`).length, 0);
  });
});

describe('manual cash transactions', () => {
  function cash() {
    const db = testDb();
    seedIfEmpty(db);
    const acc = addAccount(db, { name: 'Contant', type: 'cash' });
    return { db, acc };
  }

  it('creates a manual row that rules categorise', () => {
    const { db, acc } = cash();
    const t = createManualTransaction(db, { accountId: acc, bookingDate: '2026-11-20', amountCents: -1250, description: 'Albert Heijn' });
    assert.equal(t.source, 'manual');
    assert.equal(t.payee, 'Albert Heijn');
    assert.equal(t.merchantKey, 'albert heijn');
    assert.equal(t.categoryName, 'Boodschappen');
    const ext = get<{ external_id: string }>(db, 'SELECT external_id FROM transactions WHERE id = ?', t.id)!.external_id;
    assert.match(ext, /^manual:[0-9a-f-]{36}$/);
  });

  it('keeps an explicit category as manual', () => {
    const { db, acc } = cash();
    const cat = get<{ id: number }>(db, `SELECT id FROM categories WHERE name = 'Uit eten & horeca'`)!.id;
    const t = createManualTransaction(db, { accountId: acc, bookingDate: '2026-11-20', amountCents: -800, description: 'Albert Heijn', categoryId: cat });
    assert.deepEqual([t.categoryId, t.categorySource], [cat, 'manual']);
  });

  it('validates input with Dutch messages', () => {
    const { db, acc } = cash();
    const base = { accountId: acc, bookingDate: '2026-11-20', amountCents: -100, description: 'Markt' };
    assert.throws(() => createManualTransaction(db, { ...base, accountId: 999 }), httpError(400, /Rekening bestaat niet/));
    assert.throws(() => createManualTransaction(db, { ...base, bookingDate: '2026-02-30' }), httpError(400, /geldige datum/));
    assert.throws(() => createManualTransaction(db, { ...base, amountCents: 1.5 }), httpError(400, /centen/));
    assert.throws(() => createManualTransaction(db, { ...base, amountCents: 0 }), httpError(400));
    assert.throws(() => createManualTransaction(db, { ...base, description: '   ' }), httpError(400, /Omschrijving/));
    assert.throws(() => createManualTransaction(db, { ...base, categoryId: 99999 }), httpError(400, /Categorie/));
  });

  it('only manual rows can be deleted', () => {
    const { db, acc } = cash();
    const t = createManualTransaction(db, { accountId: acc, bookingDate: '2026-11-20', amountCents: -100, description: 'Markt' });
    const imported = addTx(db, { accountId: acc, date: '2026-11-20', cents: -100, source: 'csv' });
    assert.throws(() => deleteManualTransaction(db, imported), httpError(400, /Alleen handmatig/));
    deleteManualTransaction(db, t.id);
    assert.throws(() => getTransaction(db, t.id), httpError(404));
    assert.throws(() => deleteManualTransaction(db, t.id), httpError(404));
  });
});
