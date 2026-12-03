import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  categorizeTransactions, compileRegex, learnFromCorrection, matchRules, similarTransactions, MAX_REGEX_LENGTH,
  type RuleRow, type TxLike,
} from '../../server/categorize/rules.ts';
import { all, get, run, type Db } from '../../server/db/db.ts';
import { detectTransfers } from '../../server/ledger/transfers.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

let nextId = 1;
function rule(p: Partial<RuleRow>): RuleRow {
  return {
    id: p.id ?? nextId++,
    field: p.field ?? 'merchant_key',
    operator: p.operator ?? 'equals',
    value: p.value ?? '',
    direction: p.direction ?? null,
    account_id: p.account_id ?? null,
    category_id: p.category_id ?? 1,
    mark_transfer: p.mark_transfer ?? 0,
    set_payee: p.set_payee ?? null,
    origin: p.origin ?? 'user',
    priority: p.priority ?? 0,
    enabled: p.enabled ?? 1,
  };
}

const coffee: TxLike = {
  accountId: 1,
  amountCents: -350,
  description: 'BEA, Apple Pay Koffiebar Voorbeeld,PAS123',
  counterpartyName: 'Koffiebar Voorbeeld',
  counterpartyIban: 'NL91ABNA0417164300',
  creditorId: 'NL00ZZZ000000000001',
  merchantKey: 'koffiebar voorbeeld',
  payee: 'Koffiebar Voorbeeld',
};

describe('matchRules precedence', () => {
  it('origin user beats learned beats seed, even with a weaker field', () => {
    const seed = rule({ origin: 'seed', field: 'creditor_id', value: 'NL00ZZZ000000000001', category_id: 1 });
    const learned = rule({ origin: 'learned', field: 'merchant_key', value: 'koffiebar voorbeeld', category_id: 2 });
    const user = rule({ origin: 'user', field: 'any_text', operator: 'contains', value: 'koffie', category_id: 3 });
    assert.equal(matchRules([seed, learned, user], coffee)?.id, user.id);
    assert.equal(matchRules([seed, learned], coffee)?.id, learned.id);
    assert.equal(matchRules([seed], coffee)?.id, seed.id);
  });

  it('within one origin the stronger field wins', () => {
    const rules = [
      rule({ field: 'any_text', operator: 'contains', value: 'koffie' }),
      rule({ field: 'description', operator: 'contains', value: 'koffiebar' }),
      rule({ field: 'counterparty_name', value: 'Koffiebar Voorbeeld' }),
      rule({ field: 'merchant_key', value: 'koffiebar voorbeeld' }),
      rule({ field: 'counterparty_iban', value: 'NL91 ABNA 0417 1643 00' }),
      rule({ field: 'creditor_id', value: 'NL00ZZZ000000000001' }),
    ];
    const order = ['creditor_id', 'counterparty_iban', 'merchant_key', 'counterparty_name', 'description', 'any_text'];
    let remaining = [...rules];
    for (const field of order) {
      assert.equal(matchRules(remaining, coffee)?.field, field);
      remaining = remaining.filter((r) => r.field !== field);
    }
  });

  it('then higher priority, then operator strength, then lowest id', () => {
    const low = rule({ id: 100, field: 'description', operator: 'equals', value: coffee.description!, priority: 0 });
    const high = rule({ id: 101, field: 'description', operator: 'regex', value: 'koffie', priority: 5 });
    assert.equal(matchRules([low, high], coffee)?.id, 101);

    const eq = rule({ id: 200, field: 'merchant_key', operator: 'equals', value: 'koffiebar voorbeeld' });
    const sw = rule({ id: 199, field: 'merchant_key', operator: 'starts_with', value: 'koffiebar' });
    const ct = rule({ id: 198, field: 'merchant_key', operator: 'contains', value: 'voorbeeld' });
    const re = rule({ id: 197, field: 'merchant_key', operator: 'regex', value: '^koffie' });
    assert.equal(matchRules([re, ct, sw, eq], coffee)?.id, 200);
    assert.equal(matchRules([re, ct, sw], coffee)?.id, 199);
    assert.equal(matchRules([re, ct], coffee)?.id, 198);

    const a = rule({ id: 301, value: 'koffiebar voorbeeld' });
    const b = rule({ id: 300, value: 'koffiebar voorbeeld' });
    assert.equal(matchRules([a, b], coffee)?.id, 300);
  });

  it('ignores disabled rules and honours direction and account filters', () => {
    const disabled = rule({ value: 'koffiebar voorbeeld', enabled: 0 });
    assert.equal(matchRules([disabled], coffee), null);
    const inOnly = rule({ value: 'koffiebar voorbeeld', direction: 'in' });
    const outOnly = rule({ value: 'koffiebar voorbeeld', direction: 'out' });
    assert.equal(matchRules([inOnly], coffee), null);
    assert.equal(matchRules([inOnly, outOnly], coffee)?.id, outOnly.id);
    assert.equal(matchRules([rule({ value: 'koffiebar voorbeeld', account_id: 2 })], coffee), null);
    assert.equal(matchRules([rule({ value: 'koffiebar voorbeeld', account_id: 1 })], coffee)?.category_id, 1);
  });
});

describe('rule operators', () => {
  it('equals / contains / starts_with are case- and accent-insensitive', () => {
    const tx: TxLike = { accountId: 1, amountCents: -100, counterpartyName: 'Café DE Hoek', description: '' };
    assert.ok(matchRules([rule({ field: 'counterparty_name', value: 'cafe de hoek' })], tx));
    assert.ok(matchRules([rule({ field: 'counterparty_name', operator: 'starts_with', value: 'CAFÉ' })], tx));
    assert.ok(matchRules([rule({ field: 'counterparty_name', operator: 'contains', value: 'de hoek' })], tx));
    assert.equal(matchRules([rule({ field: 'counterparty_name', value: 'cafe' })], tx), null);
  });

  it('compares IBANs without spaces', () => {
    const tx: TxLike = { accountId: 1, amountCents: -100, counterpartyIban: 'NL02RABO0300065264' };
    assert.ok(matchRules([rule({ field: 'counterparty_iban', value: 'nl02 rabo 0300 0652 64' })], tx));
    assert.ok(matchRules([rule({ field: 'counterparty_iban', operator: 'regex', value: '^NL02RABO' })], tx));
  });

  it('any_text looks at payee, counterparty and description together', () => {
    const tx: TxLike = { accountId: 1, amountCents: -100, payee: 'Gym', counterpartyName: 'Sportschool BV', description: 'Lidmaatschap december' };
    assert.ok(matchRules([rule({ field: 'any_text', operator: 'contains', value: 'lidmaatschap' })], tx));
    assert.ok(matchRules([rule({ field: 'any_text', operator: 'contains', value: 'sportschool' })], tx));
    assert.ok(matchRules([rule({ field: 'any_text', operator: 'regex', value: 'gym.*december' })], tx));
  });

  it('empty fields never match', () => {
    const tx: TxLike = { accountId: 1, amountCents: -100, description: 'x' };
    assert.equal(matchRules([rule({ field: 'creditor_id', operator: 'regex', value: '.*' })], tx), null);
  });

  it('compiles regexes safely: invalid or overly long patterns never match', () => {
    assert.equal(compileRegex('(unclosed'), null);
    assert.equal(compileRegex('a'.repeat(MAX_REGEX_LENGTH + 1)), null);
    assert.ok(compileRegex('a'.repeat(MAX_REGEX_LENGTH)));
    assert.equal(compileRegex('HEIJN')!.test('albert heijn'), true, 'case-insensitive');
    const tx: TxLike = { accountId: 1, amountCents: -1, description: '(unclosed' };
    assert.equal(matchRules([rule({ field: 'description', operator: 'regex', value: '(unclosed' })], tx), null);
  });
});

// ---------- database-backed ----------

function setup(): { db: Db; acc: number; groceries: number; fun: number; own: number } {
  const db = testDb();
  const acc = addAccount(db, { iban: 'NL00RABO0123456789' });
  const groceries = addCategory(db, 'Boodschappen');
  const fun = addCategory(db, 'Uitjes');
  const own = addCategory(db, 'Eigen rekeningen', 'transfer', 'Overboekingen');
  return { db, acc, groceries, fun, own };
}

function addRule(db: Db, r: { field: string; operator?: string; value: string; categoryId?: number | null; origin?: string; markTransfer?: boolean; setPayee?: string | null; direction?: string | null; enabled?: boolean }): number {
  return run(
    db,
    `INSERT INTO rules (field, operator, value, direction, category_id, mark_transfer, set_payee, origin, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.field, r.operator ?? 'equals', r.value, r.direction ?? null, r.categoryId ?? null, r.markTransfer ? 1 : 0, r.setPayee ?? null,
    r.origin ?? 'user', r.enabled === false ? 0 : 1,
  ).lastInsertRowid;
}

function txRow(db: Db, id: number) {
  return { ...get<{ category_id: number | null; category_source: string; rule_id: number | null; payee: string | null; is_transfer: number }>(
    db, 'SELECT category_id, category_source, rule_id, payee, is_transfer FROM transactions WHERE id = ?', id,
  )! };
}

describe('categorizeTransactions', () => {
  it('applies the winning rule, counts hits and skips manual rows', () => {
    const { db, acc, groceries, fun } = setup();
    const ruleId = addRule(db, { field: 'merchant_key', value: 'albert heijn', categoryId: groceries, setPayee: 'AH' });
    const t1 = addTx(db, { accountId: acc, date: '2026-11-01', cents: -1234, merchantKey: 'albert heijn' });
    const t2 = addTx(db, { accountId: acc, date: '2026-11-02', cents: -500, merchantKey: 'albert heijn' });
    const manual = addTx(db, { accountId: acc, date: '2026-11-03', cents: -700, merchantKey: 'albert heijn', categoryId: fun });
    const other = addTx(db, { accountId: acc, date: '2026-11-03', cents: -700, merchantKey: 'jumbo' });

    assert.equal(categorizeTransactions(db), 2);
    assert.deepEqual(txRow(db, t1), { category_id: groceries, category_source: 'rule', rule_id: ruleId, payee: 'AH', is_transfer: 0 });
    assert.equal(txRow(db, t2).rule_id, ruleId);
    assert.equal(txRow(db, manual).category_id, fun);
    assert.equal(txRow(db, manual).category_source, 'manual');
    assert.equal(txRow(db, other).category_id, null);
    assert.equal(get<{ hit_count: number }>(db, 'SELECT hit_count FROM rules WHERE id = ?', ruleId)!.hit_count, 2);

    // Idempotent: nothing changes, hit count stays.
    assert.equal(categorizeTransactions(db), 0);
    assert.equal(get<{ hit_count: number }>(db, 'SELECT hit_count FROM rules WHERE id = ?', ruleId)!.hit_count, 2);
  });

  it('only touches the given ids', () => {
    const { db, acc, groceries } = setup();
    addRule(db, { field: 'merchant_key', value: 'jumbo', categoryId: groceries });
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'jumbo' });
    const b = addTx(db, { accountId: acc, date: '2026-11-01', cents: -200, merchantKey: 'jumbo' });
    assert.equal(categorizeTransactions(db, [a]), 1);
    assert.equal(txRow(db, a).category_id, groceries);
    assert.equal(txRow(db, b).category_id, null);
    assert.equal(categorizeTransactions(db, []), 0);
  });

  it('clears the rule category when the rule stops matching', () => {
    const { db, acc, groceries } = setup();
    const ruleId = addRule(db, { field: 'merchant_key', value: 'jumbo', categoryId: groceries });
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'jumbo' });
    categorizeTransactions(db);
    run(db, 'UPDATE rules SET enabled = 0 WHERE id = ?', ruleId);
    assert.equal(categorizeTransactions(db), 1);
    assert.deepEqual(txRow(db, t), { category_id: null, category_source: 'none', rule_id: null, payee: null, is_transfer: 0 });
  });

  it('a rename-only rule does not block a category rule', () => {
    const { db, acc, groceries } = setup();
    addRule(db, { field: 'merchant_key', value: 'jumbo', setPayee: 'Jumbo om de hoek', origin: 'user' });
    const catRule = addRule(db, { field: 'merchant_key', value: 'jumbo', categoryId: groceries, origin: 'seed' });
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'jumbo' });
    categorizeTransactions(db);
    assert.deepEqual(txRow(db, t), { category_id: groceries, category_source: 'rule', rule_id: catRule, payee: 'Jumbo om de hoek', is_transfer: 0 });
  });

  it('mark_transfer rules flag the row, and the flag goes when the rule does', () => {
    const { db, acc, own } = setup();
    const ruleId = addRule(db, { field: 'description', operator: 'contains', value: 'naar spaarpot', categoryId: own, markTransfer: true });
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, description: 'Overboeking naar spaarpot' });
    categorizeTransactions(db);
    assert.equal(txRow(db, t).is_transfer, 1);
    run(db, 'DELETE FROM rules WHERE id = ?', ruleId);
    categorizeTransactions(db);
    assert.equal(txRow(db, t).is_transfer, 0);
    assert.equal(txRow(db, t).category_id, null);
  });

  it('leaves rows flagged by transfer detection alone, and re-checks orphaned flags on a full run', () => {
    const { db, acc, groceries, own } = setup();
    const savings = addAccount(db, { iban: 'NL02RABO0300065264', type: 'savings' });
    const ruleId = addRule(db, { field: 'any_text', operator: 'contains', value: 'voorbeeld', categoryId: groceries });
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, description: 'Voorbeeld sparen', counterpartyIban: 'NL02RABO0300065264' });
    detectTransfers(db);
    const detected = { category_id: own, category_source: 'rule', rule_id: null, payee: null, is_transfer: 1 };
    assert.deepEqual(txRow(db, t), detected);
    assert.equal(categorizeTransactions(db, [t]), 0);
    assert.equal(categorizeTransactions(db), 0, 'a full run re-detects the transfer and reports no change');
    assert.deepEqual(txRow(db, t), detected);
    assert.equal(get<{ transfer_account_id: number }>(db, 'SELECT transfer_account_id FROM transactions WHERE id = ?', t)!.transfer_account_id, savings);

    // A flag left behind by a deleted mark_transfer rule looks the same, but detection does not confirm it.
    const orphan = addTx(db, { accountId: acc, date: '2026-11-02', cents: -700, description: 'Voorbeeld winkel' });
    run(db, `UPDATE transactions SET is_transfer = 1, category_id = ?, category_source = 'rule', rule_id = NULL WHERE id = ?`, own, orphan);
    assert.equal(categorizeTransactions(db, [orphan]), 0, 'a scoped run trusts the flag');
    assert.equal(categorizeTransactions(db), 1);
    assert.deepEqual(txRow(db, orphan), { category_id: groceries, category_source: 'rule', rule_id: ruleId, payee: null, is_transfer: 0 });
    assert.deepEqual(txRow(db, t), detected);
  });
});

describe('learnFromCorrection', () => {
  function learnedRules(db: Db) {
    return all<{ field: string; value: string; direction: string | null; category_id: number; mark_transfer: number }>(
      db, `SELECT field, value, direction, category_id, mark_transfer FROM rules WHERE origin = 'learned' ORDER BY id`,
    ).map((r) => ({ ...r }));
  }

  it('keys on the strongest identifier present', () => {
    const { db, acc, groceries } = setup();
    const t1 = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, creditorId: 'NL00ZZZ000000000001', counterpartyIban: 'NL91ABNA0417164300', merchantKey: 'x', counterpartyName: 'X' });
    const t2 = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, counterpartyIban: 'NL91ABNA0417164300', merchantKey: 'y', counterpartyName: 'Y' });
    const t3 = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'bakkerij de zon', counterpartyName: 'CCV*BAKKERIJ DE ZON' });
    const t4 = addTx(db, { accountId: acc, date: '2026-11-01', cents: 100, counterpartyName: 'J. Jansen' });
    assert.equal(learnFromCorrection(db, t1, groceries)?.field, 'creditor_id');
    assert.equal(learnFromCorrection(db, t2, groceries)?.field, 'counterparty_iban');
    assert.equal(learnFromCorrection(db, t3, groceries)?.field, 'merchant_key');
    const r4 = learnFromCorrection(db, t4, groceries);
    assert.equal(r4?.field, 'counterparty_name');
    assert.equal(r4?.direction, 'in');
    assert.equal(r4?.origin, 'learned');
    assert.equal(r4?.operator, 'equals');
  });

  it('never learns from own-account IBANs or description-only rows', () => {
    const { db, acc, groceries } = setup();
    addAccount(db, { iban: 'NL02RABO0300065264', type: 'savings' });
    const own = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, counterpartyIban: 'NL02RABO0300065264', counterpartyName: 'A. Voorbeeld', merchantKey: 'a. voorbeeld' });
    const descOnly = addTx(db, { accountId: acc, date: '2026-11-01', cents: -5000, description: 'Rente' });
    assert.equal(learnFromCorrection(db, own, groceries), null);
    assert.equal(learnFromCorrection(db, descOnly, groceries), null);
    assert.equal(learnedRules(db).length, 0);
  });

  it('ignores identifiers shared by payment intermediaries', () => {
    const { db, acc, groceries } = setup();
    // Mollie's creditor id, IBAN and name are shared by thousands of shops; only the shop's merchant key counts.
    const shop = addTx(db, { accountId: acc, date: '2026-11-01', cents: -2500, creditorId: 'NL00ZZZ000000000009', counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Stichting Mollie Payments', merchantKey: 'coolblue' });
    const unknown = addTx(db, { accountId: acc, date: '2026-11-01', cents: -2500, creditorId: 'NL00ZZZ000000000009', counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Stichting Mollie Payments', merchantKey: 'mollie' });
    assert.deepEqual([learnFromCorrection(db, shop, groceries)?.field, learnFromCorrection(db, shop, groceries)?.value], ['merchant_key', 'coolblue']);
    assert.equal(learnFromCorrection(db, unknown, groceries), null);
  });

  it('upserts instead of duplicating, removes on null and marks transfers for transfer categories', () => {
    const { db, acc, groceries, fun, own } = setup();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'bakkerij de zon' });
    const first = learnFromCorrection(db, t, groceries)!;
    const second = learnFromCorrection(db, t, fun)!;
    assert.equal(first.id, second.id);
    assert.deepEqual(learnedRules(db), [{ field: 'merchant_key', value: 'bakkerij de zon', direction: 'out', category_id: fun, mark_transfer: 0 }]);
    assert.equal(learnFromCorrection(db, t, own)!.markTransfer, true);
    assert.equal(learnFromCorrection(db, t, null), null);
    assert.equal(learnedRules(db).length, 0);
  });

  it('keeps separate rules per direction (Belastingdienst in vs out)', () => {
    const { db, acc, groceries, fun } = setup();
    const out = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'belastingdienst' });
    const inc = addTx(db, { accountId: acc, date: '2026-11-02', cents: 100, merchantKey: 'belastingdienst' });
    learnFromCorrection(db, out, groceries);
    learnFromCorrection(db, inc, fun);
    assert.deepEqual(learnedRules(db).map((r) => [r.direction, r.category_id]), [['out', groceries], ['in', fun]]);
  });

  it('a learned rule beats a seed rule on the next categorisation', () => {
    const { db, acc, groceries, fun } = setup();
    addRule(db, { field: 'merchant_key', value: 'hema', categoryId: groceries, origin: 'seed' });
    const a = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'hema' });
    const b = addTx(db, { accountId: acc, date: '2026-11-05', cents: -300, merchantKey: 'hema' });
    categorizeTransactions(db);
    assert.equal(txRow(db, b).category_id, groceries);
    learnFromCorrection(db, a, fun);
    categorizeTransactions(db);
    assert.equal(txRow(db, b).category_id, fun);
  });
});

describe('similarTransactions', () => {
  it('finds non-manual rows with the same identifier and direction', () => {
    const { db, acc, groceries } = setup();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, merchantKey: 'jumbo' });
    const same1 = addTx(db, { accountId: acc, date: '2026-11-02', cents: -200, merchantKey: 'jumbo' });
    const same2 = addTx(db, { accountId: acc, date: '2026-11-03', cents: -300, merchantKey: 'jumbo' });
    addTx(db, { accountId: acc, date: '2026-11-03', cents: 300, merchantKey: 'jumbo' }); // refund: other direction
    addTx(db, { accountId: acc, date: '2026-11-04', cents: -300, merchantKey: 'jumbo', categoryId: groceries }); // manual
    addTx(db, { accountId: acc, date: '2026-11-04', cents: -300, merchantKey: 'lidl' });
    assert.deepEqual(similarTransactions(db, t), { field: 'merchant_key', value: 'jumbo', ids: [same2, same1] });
  });

  it('returns nothing without an identifier', () => {
    const { db, acc } = setup();
    const t = addTx(db, { accountId: acc, date: '2026-11-01', cents: -100, description: 'Kosten' });
    assert.deepEqual(similarTransactions(db, t), { field: null, value: null, ids: [] });
    assert.deepEqual(similarTransactions(db, 999), { field: null, value: null, ids: [] });
  });
});
