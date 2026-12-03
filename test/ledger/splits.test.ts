// Split transactions (docs/SPLITS.md): pure math, storage, patch interplay, rules engine, learning, ingest and
// transfer detection. Synthetic data only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountRef, NormalizedTx, ParsedAccountData } from '../../server/contracts.ts';
import { all, get, run, type Db } from '../../server/db/db.ts';
import { categorizeTransactions, learnFromCorrection, similarTransactions } from '../../server/categorize/rules.ts';
import { ingest } from '../../server/ledger/ingest.ts';
import {
  applyTemplate, clearSplits, isValidTemplate, loadSplitLines, parseTemplate, rescaleSplits, scaleAmounts, setSplits,
  sharesFromAmounts, validateSplitLines,
} from '../../server/ledger/splits.ts';
import { getTransaction, patchTransaction, putSplits, queryTransactions } from '../../server/ledger/transactions.ts';
import { detectTransfers } from '../../server/ledger/transfers.ts';
import { HttpError } from '../../server/http/router.ts';
import { mapEbTransactions } from '../../server/bank/map.ts';
import type { EbTransaction } from '../../server/bank/types.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const status = (fn: () => unknown): number => {
  try {
    fn();
  } catch (err) {
    if (err instanceof HttpError) return err.status;
    throw err;
  }
  return 200;
};

/** The insurance example from the spec: € 74,80 = 12,40 + 17,15 + 18,90 + 26,35. */
function insuranceSetup() {
  const db = testDb();
  const acc = addAccount(db, { name: 'Betaal', iban: 'NL00TEST0000000001' });
  const aansprakelijkheid = addCategory(db, 'Aansprakelijkheid', 'expense', 'Verzekeringen');
  const auto = addCategory(db, 'Auto', 'expense', 'Verzekeringen');
  const inboedel = addCategory(db, 'Inboedel', 'expense', 'Verzekeringen');
  const woonhuis = addCategory(db, 'Woonhuis', 'expense', 'Verzekeringen');
  const boodschappen = addCategory(db, 'Boodschappen', 'expense', 'Dagelijks');
  const salaris = addCategory(db, 'Salaris', 'income', 'Inkomsten');
  const eigen = addCategory(db, 'Eigen rekeningen', 'transfer', 'Overboekingen');
  const id = addTx(db, {
    accountId: acc, date: '2026-11-25', cents: -7480, description: 'Alles in een Polis', counterpartyName: 'Voorbeeld Verzekeringen',
    creditorId: 'NL00ZZZ000000000001',
  });
  const lines = [
    { categoryId: aansprakelijkheid, amountCents: -1240 },
    { categoryId: auto, amountCents: -1715 },
    { categoryId: inboedel, amountCents: -1890 },
    { categoryId: woonhuis, amountCents: -2635 },
  ];
  return { db, acc, id, lines, aansprakelijkheid, auto, inboedel, woonhuis, boodschappen, salaris, eigen };
}

function txRow(db: Db, id: number) {
  return get<{ category_id: number | null; category_source: string; rule_id: number | null; is_split: number; is_transfer: number; amount_cents: number }>(
    db, 'SELECT category_id, category_source, rule_id, is_split, is_transfer, amount_cents FROM transactions WHERE id = ?', id,
  )!;
}

function addRule(db: Db, r: { field: string; value: string; categoryId?: number | null; split?: Array<{ categoryId: number; share: number }> | null; origin?: string; direction?: string | null }): number {
  return run(
    db,
    `INSERT INTO rules (field, operator, value, direction, category_id, origin, priority, enabled, split_json)
     VALUES (?, 'equals', ?, ?, ?, ?, 0, 1, ?)`,
    r.field, r.value, r.direction ?? null, r.categoryId ?? null, r.origin ?? 'user', r.split ? JSON.stringify(r.split) : null,
  ).lastInsertRowid;
}

// ---------- pure math ----------

describe('applyTemplate (rule 5)', () => {
  it('rounds each line and gives the remainder to the last line', () => {
    // 1000 cents at 1/3 each: 333 + 333 + 334.
    const r = applyTemplate(-1000, [{ categoryId: 1, share: 333_333 }, { categoryId: 2, share: 333_333 }, { categoryId: 3, share: 333_334 }]);
    assert.ok('lines' in r);
    assert.deepEqual(r.lines, [{ categoryId: 1, amountCents: -333 }, { categoryId: 2, amountCents: -333 }, { categoryId: 3, amountCents: -334 }]);
    // Halves round away from zero, symmetric for in and out: 0.5 cent -> 1.
    const up = applyTemplate(3, [{ categoryId: 1, share: 500_000 }, { categoryId: 2, share: 500_000 }]);
    assert.ok('lines' in up);
    assert.deepEqual(up.lines.map((l) => l.amountCents), [2, 1]);
    const down = applyTemplate(-3, [{ categoryId: 1, share: 500_000 }, { categoryId: 2, share: 500_000 }]);
    assert.ok('lines' in down);
    assert.deepEqual(down.lines.map((l) => l.amountCents), [-2, -1]);
  });

  it('the insurance template reproduces the lines exactly and the sum is always exact', () => {
    const template = [
      { categoryId: 1, share: 165_775 }, { categoryId: 2, share: 229_278 }, { categoryId: 3, share: 252_674 }, { categoryId: 4, share: 352_273 },
    ];
    const r = applyTemplate(-7480, template);
    assert.ok('lines' in r);
    assert.deepEqual(r.lines.map((l) => l.amountCents), [-1240, -1715, -1890, -2635]);
    for (const amount of [-1, -7, -99, -6631, -123_456_789, 10_000_000_000_000, 42]) {
      const x = applyTemplate(amount, template);
      const sum = 'lines' in x ? x.lines.reduce((s, l) => s + l.amountCents, 0) : amount;
      assert.equal(sum, amount);
      if ('lines' in x) assert.ok(x.lines.every((l) => l.amountCents !== 0));
    }
  });

  it('drops lines that come out at 0', () => {
    // 10 cents with a 1% line: round(0.1) = 0 -> dropped.
    const r = applyTemplate(-10, [{ categoryId: 1, share: 10_000 }, { categoryId: 2, share: 490_000 }, { categoryId: 3, share: 500_000 }]);
    assert.ok('lines' in r);
    assert.deepEqual(r.lines, [{ categoryId: 2, amountCents: -5 }, { categoryId: 3, amountCents: -5 }]);
  });

  it('fewer than 2 lines left: the whole amount goes to the largest-share category', () => {
    assert.deepEqual(applyTemplate(-1, [{ categoryId: 1, share: 400_000 }, { categoryId: 2, share: 600_000 }]), { categoryId: 2 });
    assert.deepEqual(applyTemplate(-2, [{ categoryId: 7, share: 100_000 }, { categoryId: 8, share: 100_000 }, { categoryId: 9, share: 800_000 }]), { categoryId: 9 });
    // Tie: the first one.
    assert.deepEqual(applyTemplate(0, [{ categoryId: 5, share: 500_000 }, { categoryId: 6, share: 500_000 }]), { categoryId: 5 });
  });
});

describe('scaleAmounts / sharesFromAmounts / templates', () => {
  it('scales proportionally with the remainder on the last line', () => {
    assert.deepEqual(scaleAmounts([-1240, -1715, -1890, -2635], -7480, -7000), [-1160, -1605, -1769, -2466]);
    assert.equal(scaleAmounts([-1240, -1715, -1890, -2635], -7480, -7000).reduce((a, b) => a + b, 0), -7000);
    assert.deepEqual(scaleAmounts([1000, -200], 800, 900), [1125, -225]);
    // Old total 0 (lines cancel out): the difference goes to the last line.
    assert.deepEqual(scaleAmounts([500, -500], 0, 100), [500, -400]);
  });

  it('shares from line amounts (remember) sum to 1 000 000; impossible templates give null', () => {
    const s = sharesFromAmounts([-1240, -1715, -1890, -2635], -7480)!;
    assert.deepEqual(s, [165_775, 229_278, 252_674, 352_273]);
    assert.equal(s.reduce((a, b) => a + b, 0), 1_000_000);
    assert.equal(sharesFromAmounts([1000, -200], 800), null); // opposite-sign line
    assert.equal(sharesFromAmounts([-1, -10_000_000], -10_000_001), null); // < 1 ppm
    assert.equal(sharesFromAmounts([100, -100], 0), null);
  });

  it('parses only valid templates', () => {
    assert.equal(isValidTemplate([{ categoryId: 1, share: 1_000_000 }]), false);
    assert.equal(isValidTemplate([{ categoryId: 1, share: 600_000 }, { categoryId: 2, share: 300_000 }]), false);
    assert.equal(isValidTemplate([{ categoryId: 1, share: 0 }, { categoryId: 2, share: 1_000_000 }]), false);
    assert.equal(isValidTemplate([{ categoryId: 1, share: 0.5 }, { categoryId: 2, share: 999_999.5 }]), false);
    assert.deepEqual(parseTemplate('[{"categoryId":1,"share":250000},{"categoryId":2,"share":750000}]'), [{ categoryId: 1, share: 250_000 }, { categoryId: 2, share: 750_000 }]);
    assert.equal(parseTemplate('nope'), null);
    assert.equal(parseTemplate(null), null);
  });
});

// ---------- storage and validation ----------

describe('setSplits / clearSplits', () => {
  it('splits a transaction: lines stored in order, parent category cleared, source manual', () => {
    const s = insuranceSetup();
    run(s.db, "UPDATE transactions SET category_id = ?, category_source = 'manual' WHERE id = ?", s.boodschappen, s.id);
    setSplits(s.db, s.id, s.lines.map((l, i) => ({ ...l, memo: i === 1 ? '  auto  ' : null })));
    const row = txRow(s.db, s.id);
    assert.equal(row.is_split, 1);
    assert.equal(row.category_id, null);
    assert.equal(row.category_source, 'manual');
    const t = getTransaction(s.db, s.id);
    assert.equal(t.isSplit, true);
    assert.deepEqual(t.splits.map((l) => [l.categoryName, l.amountCents, l.memo, l.source]), [
      ['Aansprakelijkheid', -1240, null, 'manual'], ['Auto', -1715, 'auto', 'manual'],
      ['Inboedel', -1890, null, 'manual'], ['Woonhuis', -2635, null, 'manual'],
    ]);
    // Replacing keeps exactly the new lines.
    setSplits(s.db, s.id, [{ categoryId: s.auto, amountCents: -6000 }, { categoryId: null, amountCents: -1480 }]);
    assert.deepEqual(loadSplitLines(s.db, s.id).map((l) => [l.categoryId, l.amountCents]), [[s.auto, -6000], [null, -1480]]);
  });

  it('validates: 2+ lines, no zero lines, exact sum, existing non-transfer categories', () => {
    const s = insuranceSetup();
    const v = (lines: Array<{ categoryId: number | null; amountCents: number }>) => status(() => validateSplitLines(s.db, -7480, lines));
    assert.equal(v([{ categoryId: s.auto, amountCents: -7480 }]), 400);
    assert.equal(v([{ categoryId: s.auto, amountCents: -7480 }, { categoryId: s.inboedel, amountCents: 0 }]), 400);
    assert.equal(v([{ categoryId: s.auto, amountCents: -6000 }, { categoryId: s.inboedel, amountCents: -600 }]), 400);
    assert.equal(v([{ categoryId: s.auto, amountCents: -6000 }, { categoryId: 9999, amountCents: -1480 }]), 400);
    assert.equal(v([{ categoryId: s.auto, amountCents: -6000 }, { categoryId: s.eigen, amountCents: -1480 }]), 400);
    assert.equal(v([{ categoryId: s.auto, amountCents: -6000.5 }, { categoryId: s.inboedel, amountCents: -1479.5 }]), 400);
    // Mixed signs are fine (like YNAB), as are uncategorised lines.
    assert.equal(v([{ categoryId: s.auto, amountCents: -8000 }, { categoryId: null, amountCents: 520 }]), 200);
    try {
      validateSplitLines(s.db, -7480, [{ categoryId: s.auto, amountCents: -6000 }, { categoryId: s.inboedel, amountCents: -600 }]);
    } catch (err) {
      assert.match((err as Error).message, /tellen op tot .*66,00.*transactie is .*74,80/);
    }
  });

  it('refuses to split a transfer (rule 3)', () => {
    const s = insuranceSetup();
    run(s.db, 'UPDATE transactions SET is_transfer = 1 WHERE id = ?', s.id);
    assert.equal(status(() => setSplits(s.db, s.id, s.lines)), 400);
    assert.equal(txRow(s.db, s.id).is_split, 0);
    assert.equal(loadSplitLines(s.db, s.id).length, 0);
  });

  it('clearSplits: the row becomes unsplit and uncategorised; a row that is not split is left alone', () => {
    const s = insuranceSetup();
    setSplits(s.db, s.id, s.lines);
    assert.equal(clearSplits(s.db, s.id), true);
    assert.deepEqual({ ...txRow(s.db, s.id) }, { category_id: null, category_source: 'manual', rule_id: null, is_split: 0, is_transfer: 0, amount_cents: -7480 });
    assert.equal(loadSplitLines(s.db, s.id).length, 0);
    run(s.db, "UPDATE transactions SET category_id = ? WHERE id = ?", s.auto, s.id);
    assert.equal(clearSplits(s.db, s.id), false);
    assert.equal(txRow(s.db, s.id).category_id, s.auto);
  });

  it('rescaleSplits drops lines that reach 0 and unsplits to the largest line when fewer than 2 remain', () => {
    const s = insuranceSetup();
    setSplits(s.db, s.id, [{ categoryId: s.auto, amountCents: -7479 }, { categoryId: s.inboedel, amountCents: -1 }]);
    run(s.db, 'UPDATE transactions SET amount_cents = -100 WHERE id = ?', s.id);
    assert.equal(rescaleSplits(s.db, s.id, -100), true); // -1 * 100 / 7480 rounds to 0
    const row = txRow(s.db, s.id);
    assert.equal(row.is_split, 0);
    assert.equal(row.category_id, s.auto);
    assert.equal(row.category_source, 'manual');
    assert.equal(loadSplitLines(s.db, s.id).length, 0);
  });
});

// ---------- queries, patch and putSplits ----------

describe('transaction queries with splits', () => {
  it('categoryId filter finds the split via its line; totals sum only the matching lines', () => {
    const s = insuranceSetup();
    addTx(s.db, { accountId: s.acc, date: '2026-11-26', cents: -2000, categoryId: s.auto, description: 'Stalling' });
    addTx(s.db, { accountId: s.acc, date: '2026-11-27', cents: -500, categoryId: s.boodschappen, description: 'Bakker' });
    setSplits(s.db, s.id, s.lines);

    const auto = queryTransactions(s.db, { categoryId: s.auto });
    assert.equal(auto.total, 2);
    assert.deepEqual(auto.items.map((t) => t.amountCents), [-2000, -7480]);
    assert.equal(auto.expenseCents, 2000 + 1715);
    assert.equal(auto.incomeCents, 0);
    const split = auto.items.find((t) => t.isSplit)!;
    assert.equal(split.splits.length, 4);
    assert.equal(split.categoryId, null);

    // No filter: every transaction once, totals over all lines = the account flow.
    const everything = queryTransactions(s.db, {});
    assert.equal(everything.total, 3);
    assert.equal(everything.items.length, 3);
    assert.equal(everything.expenseCents, 7480 + 2000 + 500);

    // A search on a line category or on a line amount finds the split transaction once.
    assert.deepEqual(queryTransactions(s.db, { q: 'woonhuis' }).items.map((t) => t.id), [s.id]);
    assert.deepEqual(queryTransactions(s.db, { q: '26,35' }).items.map((t) => t.id), [s.id]);
    assert.deepEqual(queryTransactions(s.db, { q: '74,80' }).items.map((t) => t.id), [s.id]);
    // Amount bounds use the transaction amount.
    assert.deepEqual(queryTransactions(s.db, { minCents: 6000 }).items.map((t) => t.id), [s.id]);
    assert.deepEqual(queryTransactions(s.db, { maxCents: 1500 }).items.map((t) => t.amountCents), [-500]);
  });

  it('uncategorized and kind filters work per line', () => {
    const s = insuranceSetup();
    setSplits(s.db, s.id, [{ categoryId: s.auto, amountCents: -6000 }, { categoryId: null, amountCents: -1480 }]);
    assert.deepEqual(queryTransactions(s.db, { uncategorized: true }).items.map((t) => t.id), [s.id]);
    setSplits(s.db, s.id, s.lines);
    assert.equal(queryTransactions(s.db, { uncategorized: true }).total, 0);

    // A refund-like income line inside an expense: kind=income matches through that line only.
    const pay = addTx(s.db, { accountId: s.acc, date: '2026-11-28', cents: 300_000, description: 'Salaris' });
    setSplits(s.db, pay, [{ categoryId: s.salaris, amountCents: 320_000 }, { categoryId: s.boodschappen, amountCents: -20_000 }]);
    const income = queryTransactions(s.db, { kind: 'income' });
    assert.deepEqual(income.items.map((t) => t.id), [pay]);
    assert.equal(income.incomeCents, 320_000);
    assert.equal(income.expenseCents, 0);
    const expense = queryTransactions(s.db, { kind: 'expense' });
    assert.deepEqual(expense.items.map((t) => t.id), [pay, s.id]);
    assert.equal(expense.expenseCents, 20_000 + 7480);
  });

  it('PATCH with a single category removes the split; notes keep it; a transfer flag removes it', () => {
    const s = insuranceSetup();
    setSplits(s.db, s.id, s.lines);
    const kept = patchTransaction(s.db, s.id, { notes: 'jaarpolis' }).transaction;
    assert.equal(kept.isSplit, true);
    assert.equal(kept.splits.length, 4);
    assert.equal(kept.notes, 'jaarpolis');

    const r = patchTransaction(s.db, s.id, { categoryId: s.woonhuis, learn: false });
    assert.equal(r.transaction.isSplit, false);
    assert.deepEqual(r.transaction.splits, []);
    assert.equal(r.transaction.categoryId, s.woonhuis);
    assert.equal(loadSplitLines(s.db, s.id).length, 0);

    setSplits(s.db, s.id, s.lines);
    const none = patchTransaction(s.db, s.id, { categoryId: null }).transaction;
    assert.equal(none.isSplit, false);
    assert.equal(none.categoryId, null);
    assert.equal(none.categorySource, 'manual');

    setSplits(s.db, s.id, s.lines, { source: 'rule', ruleId: null });
    const notTransfer = patchTransaction(s.db, s.id, { isTransfer: false }).transaction;
    assert.equal(notTransfer.isSplit, true);
    assert.equal(notTransfer.categorySource, 'rule');

    setSplits(s.db, s.id, s.lines);
    const tr = patchTransaction(s.db, s.id, { isTransfer: true }).transaction;
    assert.equal(tr.isSplit, false);
    assert.equal(tr.isTransfer, true);
    assert.equal(loadSplitLines(s.db, s.id).length, 0);
  });

  it('putSplits: split, unsplit, refuse transfers, unknown ids', () => {
    const s = insuranceSetup();
    const r = putSplits(s.db, s.id, { lines: s.lines });
    assert.equal(r.transaction.isSplit, true);
    assert.equal(r.rule, null);
    assert.equal(r.updatedSimilar, 0);
    const off = putSplits(s.db, s.id, { lines: [] });
    assert.equal(off.transaction.isSplit, false);
    assert.equal(off.transaction.categoryId, null);
    assert.equal(status(() => putSplits(s.db, 9999, { lines: s.lines })), 404);
    run(s.db, 'UPDATE transactions SET is_transfer = 1 WHERE id = ?', s.id);
    assert.equal(status(() => putSplits(s.db, s.id, { lines: s.lines })), 400);
  });
});

// ---------- rules engine ----------

describe('rule split templates (rule 4/5)', () => {
  const template = (s: ReturnType<typeof insuranceSetup>) => [
    { categoryId: s.aansprakelijkheid, share: 165_775 }, { categoryId: s.auto, share: 229_278 },
    { categoryId: s.inboedel, share: 252_674 }, { categoryId: s.woonhuis, share: 352_273 },
  ];

  it('a rule with split_json creates rule splits; the rule id is kept and the hit counted', () => {
    const s = insuranceSetup();
    const ruleId = addRule(s.db, { field: 'creditor_id', value: 'NL00ZZZ000000000001', split: template(s) });
    assert.equal(categorizeTransactions(s.db), 1);
    const row = txRow(s.db, s.id);
    assert.equal(row.is_split, 1);
    assert.equal(row.category_id, null);
    assert.equal(row.category_source, 'rule');
    assert.equal(row.rule_id, ruleId);
    const t = getTransaction(s.db, s.id);
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents, l.source]), [
      [s.aansprakelijkheid, -1240, 'rule'], [s.auto, -1715, 'rule'], [s.inboedel, -1890, 'rule'], [s.woonhuis, -2635, 'rule'],
    ]);
    assert.equal(get<{ n: number }>(s.db, 'SELECT hit_count AS n FROM rules WHERE id = ?', ruleId)!.n, 1);
    // Idempotent.
    assert.equal(categorizeTransactions(s.db), 0);
  });

  it('rule splits follow template changes and go away when the rule no longer matches', () => {
    const s = insuranceSetup();
    const ruleId = addRule(s.db, { field: 'creditor_id', value: 'NL00ZZZ000000000001', split: template(s) });
    categorizeTransactions(s.db);
    run(s.db, 'UPDATE rules SET split_json = ? WHERE id = ?', JSON.stringify([{ categoryId: s.auto, share: 500_000 }, { categoryId: s.woonhuis, share: 500_000 }]), ruleId);
    assert.equal(categorizeTransactions(s.db), 1);
    assert.deepEqual(loadSplitLines(s.db, s.id).map((l) => [l.categoryId, l.amountCents]), [[s.auto, -3740], [s.woonhuis, -3740]]);

    // Another (category) rule takes over: the rule split is replaced by that category.
    run(s.db, 'UPDATE rules SET enabled = 0 WHERE id = ?', ruleId);
    const other = addRule(s.db, { field: 'counterparty_name', value: 'Voorbeeld Verzekeringen', categoryId: s.inboedel });
    categorizeTransactions(s.db);
    assert.deepEqual({ ...txRow(s.db, s.id) }, { category_id: s.inboedel, category_source: 'rule', rule_id: other, is_split: 0, is_transfer: 0, amount_cents: -7480 });
    assert.equal(loadSplitLines(s.db, s.id).length, 0);

    // Back to the split rule, then no rule at all: unsplit and uncategorised.
    run(s.db, 'UPDATE rules SET enabled = 1 WHERE id = ?', ruleId);
    run(s.db, 'DELETE FROM rules WHERE id = ?', other);
    categorizeTransactions(s.db);
    assert.equal(txRow(s.db, s.id).is_split, 1);
    run(s.db, 'DELETE FROM rules WHERE id = ?', ruleId);
    categorizeTransactions(s.db);
    assert.deepEqual({ ...txRow(s.db, s.id) }, { category_id: null, category_source: 'none', rule_id: null, is_split: 0, is_transfer: 0, amount_cents: -7480 });
    assert.equal(loadSplitLines(s.db, s.id).length, 0);
  });

  it('a template that leaves fewer than 2 lines categorises the row normally', () => {
    const s = insuranceSetup();
    const small = addTx(s.db, { accountId: s.acc, date: '2026-11-26', cents: -1, counterpartyName: 'Voorbeeld Verzekeringen', creditorId: 'NL00ZZZ000000000001' });
    const ruleId = addRule(s.db, { field: 'creditor_id', value: 'NL00ZZZ000000000001', split: [{ categoryId: s.auto, share: 400_000 }, { categoryId: s.woonhuis, share: 600_000 }] });
    categorizeTransactions(s.db);
    assert.deepEqual({ ...txRow(s.db, small) }, { category_id: s.woonhuis, category_source: 'rule', rule_id: ruleId, is_split: 0, is_transfer: 0, amount_cents: -1 });
    assert.equal(txRow(s.db, s.id).is_split, 1);
  });

  it('a template line whose category was deleted becomes an uncategorised line', () => {
    const s = insuranceSetup();
    addRule(s.db, { field: 'creditor_id', value: 'NL00ZZZ000000000001', split: [{ categoryId: s.auto, share: 500_000 }, { categoryId: s.inboedel, share: 500_000 }] });
    run(s.db, 'DELETE FROM categories WHERE id = ?', s.inboedel);
    categorizeTransactions(s.db, [s.id]);
    assert.deepEqual(loadSplitLines(s.db, s.id).map((l) => [l.categoryId, l.amountCents]), [[s.auto, -3740], [null, -3740]]);
  });

  it('a rename-only rule does not block a split rule', () => {
    const s = insuranceSetup();
    run(s.db, "INSERT INTO rules (field, operator, value, set_payee, origin, priority, enabled) VALUES ('creditor_id', 'equals', 'NL00ZZZ000000000001', 'Verzekeraar', 'user', 0, 1)");
    addRule(s.db, { field: 'counterparty_name', value: 'Voorbeeld Verzekeringen', split: template(s), origin: 'seed' });
    categorizeTransactions(s.db);
    const t = getTransaction(s.db, s.id);
    assert.equal(t.payee, 'Verzekeraar');
    assert.equal(t.isSplit, true);
  });

  it('manual splits survive categorizeTransactions and a full reapply', () => {
    const s = insuranceSetup();
    setSplits(s.db, s.id, s.lines);
    addRule(s.db, { field: 'creditor_id', value: 'NL00ZZZ000000000001', categoryId: s.boodschappen });
    addRule(s.db, { field: 'counterparty_name', value: 'Voorbeeld Verzekeringen', split: [{ categoryId: s.auto, share: 500_000 }, { categoryId: s.woonhuis, share: 500_000 }] });
    assert.equal(categorizeTransactions(s.db, [s.id]), 0);
    assert.equal(categorizeTransactions(s.db), 0);
    const t = getTransaction(s.db, s.id);
    assert.equal(t.categorySource, 'manual');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents, l.source]), s.lines.map((l) => [l.categoryId, l.amountCents, 'manual']));
  });
});

// ---------- learning ----------

describe('remember and learning (rules 7, 9)', () => {
  it('remember creates a learned split rule that splits the next payment of that payee', () => {
    const s = insuranceSetup();
    const r = putSplits(s.db, s.id, { lines: s.lines, remember: true });
    assert.ok(r.rule);
    assert.equal(r.rule.origin, 'learned');
    assert.equal(r.rule.field, 'creditor_id');
    assert.equal(r.rule.value, 'NL00ZZZ000000000001');
    assert.equal(r.rule.direction, 'out');
    assert.equal(r.rule.categoryId, null);
    assert.deepEqual(r.rule.split, [
      { categoryId: s.aansprakelijkheid, share: 165_775 }, { categoryId: s.auto, share: 229_278 },
      { categoryId: s.inboedel, share: 252_674 }, { categoryId: s.woonhuis, share: 352_273 },
    ]);

    // Next month the premium is a bit higher: split with the same shares.
    const next = addTx(s.db, { accountId: s.acc, date: '2026-12-25', cents: -7000, counterpartyName: 'Voorbeeld Verzekeringen', creditorId: 'NL00ZZZ000000000001' });
    categorizeTransactions(s.db, [next]);
    const t = getTransaction(s.db, next);
    assert.equal(t.categorySource, 'rule');
    assert.equal(t.ruleId, r.rule.id);
    assert.deepEqual(t.splits.map((l) => l.amountCents), [-1160, -1605, -1769, -2466]);

    // Remembering again updates the same rule.
    const again = putSplits(s.db, s.id, { lines: [{ categoryId: s.auto, amountCents: -3740 }, { categoryId: s.woonhuis, amountCents: -3740 }], remember: true });
    assert.equal(again.rule!.id, r.rule.id);
    assert.deepEqual(again.rule!.split, [{ categoryId: s.auto, share: 500_000 }, { categoryId: s.woonhuis, share: 500_000 }]);
    assert.equal(all(s.db, "SELECT id FROM rules WHERE origin = 'learned'").length, 1);

    // A later single-category correction turns the learned rule back into a category rule.
    const plain = patchTransaction(s.db, next, { categoryId: s.inboedel });
    assert.equal(plain.rule!.id, r.rule.id);
    assert.equal(plain.rule!.categoryId, s.inboedel);
    assert.equal(plain.rule!.split, null);
  });

  it('remember is impossible with an uncategorised or opposite-sign line (rule null, split still saved)', () => {
    const s = insuranceSetup();
    const r = putSplits(s.db, s.id, { lines: [{ categoryId: s.auto, amountCents: -6000 }, { categoryId: null, amountCents: -1480 }], remember: true });
    assert.equal(r.rule, null);
    assert.equal(r.ruleSkipped, 'invalid-template');
    assert.equal(r.transaction.isSplit, true);
    const r2 = putSplits(s.db, s.id, { lines: [{ categoryId: s.auto, amountCents: -8000 }, { categoryId: s.salaris, amountCents: 520 }], remember: true });
    assert.equal(r2.rule, null);
    assert.equal(r2.ruleSkipped, 'invalid-template', 'a mixed-sign split is not reported as a missing counterparty');
    assert.equal(all(s.db, 'SELECT id FROM rules').length, 0);
  });

  it('remember reports why no rule was made: no identifier, or nothing to report', () => {
    const s = insuranceSetup();
    const anon = addTx(s.db, { accountId: s.acc, date: '2026-11-26', cents: -1000, description: 'Kasopname', counterpartyName: null });
    const lines = [{ categoryId: s.auto, amountCents: -600 }, { categoryId: s.woonhuis, amountCents: -400 }];
    const r = putSplits(s.db, anon, { lines, remember: true });
    assert.equal(r.rule, null);
    assert.equal(r.ruleSkipped, 'no-identifier');
    // A valid template on a row with an identifier: a rule and no reason; without remember: no reason either.
    const ok = putSplits(s.db, s.id, { lines: s.lines, remember: true });
    assert.notEqual(ok.rule, null);
    assert.equal(ok.ruleSkipped, null);
    assert.equal(putSplits(s.db, s.id, { lines: s.lines }).ruleSkipped, null);
  });

  it('learnFromCorrection and similarTransactions ignore split rows', () => {
    const s = insuranceSetup();
    const other = addTx(s.db, { accountId: s.acc, date: '2026-10-25', cents: -7480, counterpartyName: 'Voorbeeld Verzekeringen', creditorId: 'NL00ZZZ000000000001' });
    const third = addTx(s.db, { accountId: s.acc, date: '2026-09-25', cents: -7480, counterpartyName: 'Voorbeeld Verzekeringen', creditorId: 'NL00ZZZ000000000001' });
    setSplits(s.db, s.id, s.lines);
    assert.equal(learnFromCorrection(s.db, s.id, s.auto), null);
    assert.deepEqual(similarTransactions(s.db, s.id).ids, []);
    // As candidates: a rule-split row is left out of "apply to similar".
    run(s.db, "UPDATE transactions SET is_split = 1, category_source = 'rule' WHERE id = ?", third);
    run(s.db, 'INSERT INTO transaction_splits (transaction_id, category_id, amount_cents, sort_order, source) VALUES (?, ?, -3000, 0, \'rule\'), (?, ?, -4480, 1, \'rule\')', third, s.auto, third, s.woonhuis);
    assert.deepEqual(similarTransactions(s.db, other).ids, []);
  });
});

// ---------- ingest and transfers ----------

const IBAN = 'NL00RABO0123456789';
const bankRef: AccountRef = { kind: 'eb', key: 'idhash-1', type: 'checking', currency: 'EUR', iban: IBAN, name: 'Betaalrekening (bank)' };
const bank = (txs: NormalizedTx[]): ParsedAccountData[] => [{ ref: bankRef, transactions: txs, balances: [] }];
const ntx = (p: Partial<NormalizedTx> & Pick<NormalizedTx, 'externalId' | 'bookingDate' | 'amountCents'>): NormalizedTx =>
  ({ currency: 'EUR', description: '', status: 'booked', raw: { id: p.externalId }, counterpartyName: 'Voorbeeld Tankstation', ...p });

/**
 * One Enable Banking sync as the real mapper produces it: pending rows get `ebp:<hash of date|amount|party|text>`,
 * booked rows `eb:<entry_reference>`. A pending amount that changes therefore always arrives under a new id.
 */
const ebSync = (list: Array<Partial<EbTransaction> & { amount: string }>): ParsedAccountData[] => bank(mapEbTransactions(
  list.map(({ amount, ...t }) => ({
    credit_debit_indicator: 'DBIT', creditor: { name: 'Voorbeeld Tankstation' }, remittance_information: ['Tankstation 1234'],
    transaction_amount: { amount, currency: 'EUR' }, ...t,
  })),
  IBAN,
).transactions);

describe('ingest with splits (rule 6)', () => {
  function fuelSetup() {
    const db = testDb();
    const fuel = addCategory(db, 'Brandstof', 'expense');
    const snacks = addCategory(db, 'Snacks', 'expense');
    return { db, fuel, snacks };
  }

  it('a pending bank row that books with another amount under a new id rescales its manual split', () => {
    const { db, fuel, snacks } = fuelSetup();
    const sync1 = ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]);
    assert.match(sync1[0].transactions[0].externalId, /^ebp:[0-9a-f]{32}$/, 'the real pending id scheme');
    ingest(db, sync1, { source: 'bank' });
    const pendingId = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    putSplits(db, pendingId, { lines: [{ categoryId: fuel, amountCents: -4000 }, { categoryId: snacks, amountCents: -1000, memo: 'koffie' }] });

    // The pre-authorisation of 50,00 books the next day for 48,50 with an entry reference; the pending row is gone.
    ingest(db, ebSync([{ status: 'BOOK', entry_reference: 'REF1', booking_date: '2026-11-30', amount: '48.50' }]), { source: 'bank' });
    const rows = all<{ id: number; external_id: string }>(db, 'SELECT id, external_id FROM transactions');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].external_id, 'eb:REF1');
    const t = getTransaction(db, rows[0].id);
    assert.equal(t.status, 'booked');
    assert.equal(t.amountCents, -4850);
    assert.equal(t.isSplit, true);
    assert.equal(t.categorySource, 'manual');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents, l.memo]), [[fuel, -3880, null], [snacks, -970, 'koffie']]);
    assert.equal(all(db, 'SELECT id FROM transaction_splits').length, 2);
  });

  it('a pending bank row re-quoted with another amount (still pending) keeps its split, rescaled', () => {
    const { db, fuel, snacks } = fuelSetup();
    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]), { source: 'bank' });
    const first = get<{ id: number; external_id: string }>(db, 'SELECT id, external_id FROM transactions')!;
    putSplits(db, first.id, { lines: [{ categoryId: fuel, amountCents: -4000 }, { categoryId: snacks, amountCents: -1000 }] });

    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '52.00' }]), { source: 'bank' });
    const rows = all<{ id: number; status: string; external_id: string }>(db, 'SELECT id, status, external_id FROM transactions');
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].external_id, first.external_id, 'the bank sent it under a new (hash) id');
    const t = getTransaction(db, rows[0].id);
    assert.equal(t.status, 'pending');
    assert.equal(t.amountCents, -5200);
    assert.equal(t.isSplit, true);
    assert.equal(t.categorySource, 'manual');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents]), [[fuel, -4160], [snacks, -1040]]);
  });

  it('another counterparty with another amount does not inherit the split; the closest amount wins', () => {
    const { db, fuel, snacks } = fuelSetup();
    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]), { source: 'bank' });
    const pendingId = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    putSplits(db, pendingId, { lines: [{ categoryId: fuel, amountCents: -4000 }, { categoryId: snacks, amountCents: -1000 }] });

    // The pre-authorisation disappears; a different shop and a refund from the same station land instead.
    ingest(db, ebSync([
      { status: 'BOOK', entry_reference: 'OTHER', booking_date: '2026-11-30', amount: '48.50', creditor: { name: 'Voorbeeld Bakkerij' }, remittance_information: ['Bakkerij 99'] },
      { status: 'BOOK', entry_reference: 'REFUND', booking_date: '2026-11-30', amount: '48.50', credit_debit_indicator: 'CRDT', debtor: { name: 'Voorbeeld Tankstation' } },
    ]), { source: 'bank' });
    assert.equal(all(db, 'SELECT id FROM transaction_splits').length, 0, 'nothing inherited the split');
    for (const r of all<{ id: number }>(db, 'SELECT id FROM transactions')) {
      const t = getTransaction(db, r.id);
      assert.equal(t.isSplit, false);
      assert.notEqual(t.categorySource, 'manual');
    }

    // Same station twice: the booking closest in amount takes the split, the other purchase stays untouched.
    const db2 = fuelSetup();
    ingest(db2.db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]), { source: 'bank' });
    const p2 = get<{ id: number }>(db2.db, 'SELECT id FROM transactions')!.id;
    putSplits(db2.db, p2, { lines: [{ categoryId: db2.fuel, amountCents: -4000 }, { categoryId: db2.snacks, amountCents: -1000 }] });
    ingest(db2.db, ebSync([
      { status: 'BOOK', entry_reference: 'SMALL', booking_date: '2026-11-30', amount: '13.00' },
      { status: 'BOOK', entry_reference: 'REAL', booking_date: '2026-11-30', amount: '45.00' },
    ]), { source: 'bank' });
    const real = getTransaction(db2.db, get<{ id: number }>(db2.db, "SELECT id FROM transactions WHERE external_id = 'eb:REAL'")!.id);
    const small = getTransaction(db2.db, get<{ id: number }>(db2.db, "SELECT id FROM transactions WHERE external_id = 'eb:SMALL'")!.id);
    assert.deepEqual(real.splits.map((l) => [l.categoryId, l.amountCents]), [[db2.fuel, -3600], [db2.snacks, -900]]);
    assert.equal(small.isSplit, false);
    assert.notEqual(small.categorySource, 'manual');
  });

  it('a manual category (unsplit) on a pending bank row also follows a changed amount', () => {
    const { db, fuel } = fuelSetup();
    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]), { source: 'bank' });
    const pendingId = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    patchTransaction(db, pendingId, { categoryId: fuel, notes: 'tanken vakantie' });
    ingest(db, ebSync([{ status: 'BOOK', entry_reference: 'REF1', booking_date: '2026-12-01', amount: '61.37' }]), { source: 'bank' });
    const t = getTransaction(db, get<{ id: number }>(db, 'SELECT id FROM transactions')!.id);
    assert.equal(t.categoryId, fuel);
    assert.equal(t.categorySource, 'manual');
    assert.equal(t.notes, 'tanken vakantie');
  });

  it('a rule split follows the new amount too', () => {
    const { db, fuel, snacks } = fuelSetup();
    addRule(db, { field: 'counterparty_name', value: 'Voorbeeld Tankstation', split: [{ categoryId: fuel, share: 750_000 }, { categoryId: snacks, share: 250_000 }] });
    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '40.01' }]), { source: 'bank' });
    const id = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    assert.deepEqual(loadSplitLines(db, id).map((l) => l.amountCents), [-3001, -1000]);
    ingest(db, ebSync([{ status: 'BOOK', entry_reference: 'REF1', booking_date: '2026-11-30', amount: '80.00' }]), { source: 'bank' });
    const rows = all<{ id: number }>(db, 'SELECT id FROM transactions');
    assert.equal(rows.length, 1);
    const t = getTransaction(db, rows[0].id);
    assert.equal(t.categorySource, 'rule');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents, l.source]), [[fuel, -6000, 'rule'], [snacks, -2000, 'rule']]);
  });

  it('rescaleSplits: a row refreshed in place with another amount rescales manual and rule splits', () => {
    // The in-place path of refreshPending (a feed that resends a pending row under the same id).
    const { db, fuel, snacks } = fuelSetup();
    ingest(db, bank([ntx({ externalId: 'camtp:P1', bookingDate: '2026-11-29', amountCents: -5000, status: 'pending' })]), { source: 'bank' });
    const id = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    setSplits(db, id, [{ categoryId: fuel, amountCents: -4000 }, { categoryId: snacks, amountCents: -1000 }]);
    ingest(db, bank([ntx({ externalId: 'camtp:P1', bookingDate: '2026-11-30', amountCents: -6000 })]), { source: 'bank' });
    const t = getTransaction(db, id);
    assert.equal(t.status, 'booked');
    assert.equal(t.amountCents, -6000);
    assert.equal(t.categorySource, 'manual');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents]), [[fuel, -4800], [snacks, -1200]]);
  });

  it('a manual split on a pending row carries over when it books under a new id', () => {
    const { db, fuel, snacks } = fuelSetup();
    ingest(db, ebSync([{ status: 'PDNG', booking_date: '2026-11-29', amount: '50.00' }]), { source: 'bank' });
    const pendingId = get<{ id: number }>(db, 'SELECT id FROM transactions')!.id;
    setSplits(db, pendingId, [{ categoryId: fuel, amountCents: -4000 }, { categoryId: snacks, amountCents: -1000, memo: 'koffie' }]);

    ingest(db, ebSync([{ status: 'BOOK', entry_reference: 'B1', booking_date: '2026-11-30', amount: '50.00' }]), { source: 'bank' });
    const rows = all<{ id: number; status: string }>(db, 'SELECT id, status FROM transactions');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'booked');
    const t = getTransaction(db, rows[0].id);
    assert.equal(t.isSplit, true);
    assert.equal(t.categorySource, 'manual');
    assert.deepEqual(t.splits.map((l) => [l.categoryId, l.amountCents, l.memo]), [[fuel, -4000, null], [snacks, -1000, 'koffie']]);
    assert.equal(all(db, 'SELECT id FROM transaction_splits').length, 2);
  });
});

describe('transfer detection skips split rows (rule 3)', () => {
  it('a split row with an own-account counterparty is neither flagged nor used as the opposite leg', () => {
    const db = testDb();
    const checking = addAccount(db, { name: 'Betaal', iban: 'NL00TEST0000000001' });
    const savings = addAccount(db, { name: 'Spaar', type: 'savings', iban: 'NL00TEST0000000002' });
    const a = addCategory(db, 'Sparen', 'expense');
    const b = addCategory(db, 'Vakantie', 'expense');
    const out = addTx(db, { accountId: checking, date: '2026-11-10', cents: -10_000, counterpartyIban: 'NL00TEST0000000002' });
    const inn = addTx(db, { accountId: savings, date: '2026-11-10', cents: 10_000, counterpartyIban: 'NL00TEST0000000001' });
    setSplits(db, out, [{ categoryId: a, amountCents: -6000 }, { categoryId: b, amountCents: -4000 }]);
    detectTransfers(db);
    assert.equal(txRow(db, out).is_transfer, 0);
    assert.equal(txRow(db, out).is_split, 1);
    // The savings leg is still a transfer (its own counterparty is an own account) but not paired with the split row.
    const legs = get<{ is_transfer: number; transfer_pair_id: number | null }>(db, 'SELECT is_transfer, transfer_pair_id FROM transactions WHERE id = ?', inn)!;
    assert.equal(legs.is_transfer, 1);
    assert.equal(legs.transfer_pair_id, null);
  });
});
