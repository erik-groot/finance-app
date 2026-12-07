// Pure helpers for split transactions (web/src/components/split/logic.ts and web/src/lib/tx.ts). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Transaction, TransactionSplit } from '../../shared/types.ts';
import {
  addLine, checkSplit, emptyShares, fillRemainder, fillShareRemainder, fmtPctEdit, fmtShare, initialLines, lineCents, lineRaw,
  nextKey, parsePct, PPM, remainderCents, removeLine, rescaleDraft, shareTotal, sharesFromRule, sharesToRuleSplit, templateShares, txSign,
  type ShareDraft, type SplitLineDraft,
} from '../../web/src/components/split/logic.ts';
import { sharesFromAmounts } from '../../server/ledger/splits.ts';
import { amountForCategory, groupByDate, isSplitTx, splitDots, splitLabel } from '../../web/src/lib/tx.ts';

let nextId = 1;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: nextId++, accountId: 1, accountName: 'Betaalrekening', source: 'csv', status: 'booked',
    bookingDate: '2026-12-01', valueDate: null, amountCents: -7480, currency: 'EUR',
    originalAmountCents: null, originalCurrency: null, description: 'Verzekering', counterpartyName: null,
    counterpartyIban: null, creditorId: null, mandateRef: null, paymentRef: null, bankCode: null,
    merchantKey: null, payee: 'Testverzekeraar', balanceAfterCents: null, categoryId: 7, categoryName: 'Verzekeringen',
    categoryColor: '#2a78d6', categorySource: 'rule', ruleId: null, isTransfer: false, transferAccountId: null,
    notes: null, isSplit: false, splits: [], ...p,
  };
}

let splitId = 100;
function line(categoryId: number | null, amountCents: number, p: Partial<TransactionSplit> = {}): TransactionSplit {
  return {
    id: splitId++, categoryId, categoryName: categoryId === null ? null : `Cat ${categoryId}`,
    categoryColor: categoryId === null ? null : `#${String(categoryId).padStart(6, '0')}`, amountCents, memo: null, source: 'manual', ...p,
  };
}

// The docs/SPLITS.md example: one debit of € 74,80 over four categories.
const INSURANCE = [line(11, -1240), line(12, -1715), line(13, -1890), line(14, -2635)];

function draft(raw: string, categoryId: number | null = 1, key = 0, memo = ''): SplitLineDraft {
  return { key: key || nextId++, categoryId, raw, memo };
}

// ---------- signs ----------

test('lineCents applies the transaction sign; an explicit minus books the line the other way', () => {
  assert.equal(txSign(-7480), -1);
  assert.equal(txSign(250000), 1);
  assert.equal(txSign(0), 1);
  assert.equal(lineCents('12,40', -7480), -1240, 'outflow: typed positive becomes negative');
  assert.equal(lineCents('-2,50', -7480), 250, 'outflow: an explicit minus is money back');
  assert.equal(lineCents('12,40', 7480), 1240, 'inflow: stays positive');
  assert.equal(lineCents('-5', 7480), -500, 'inflow: an explicit minus is money out');
  assert.equal(lineCents('30-4,95', -7480), -2505, 'arithmetic works');
  assert.equal(lineCents('', -7480), 0);
  assert.equal(lineCents('   ', -7480), 0);
  assert.equal(lineCents('0', -7480), 0);
  assert.ok(!Object.is(lineCents('0', -7480), -0), 'no negative zero');
  assert.equal(lineCents('abc', -7480), null);
  assert.equal(lineCents('+5', -7480), null, 'a leading operator needs a current value, which split lines do not have');
});

test('lineRaw is the inverse of lineCents for display', () => {
  assert.equal(lineRaw(-1240, -7480), '12,40');
  assert.equal(lineRaw(250, -7480), '-2,50');
  assert.equal(lineRaw(-7480, -7480), '74,80');
  assert.equal(lineRaw(5000, 7480), '50');
  assert.equal(lineRaw(0, -7480), '');
  for (const c of [-1, -99, -100, -123456, 1, 4321]) assert.equal(lineCents(lineRaw(c, -7480), -7480), c);
});

// ---------- editor lines ----------

test('initialLines: the current category with the full amount plus an empty second line', () => {
  const lines = initialLines(tx({}));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => [l.categoryId, l.raw, l.memo]), [[7, '74,80', ''], [null, '', '']]);
  assert.equal(new Set(lines.map((l) => l.key)).size, 2, 'keys are unique');
  assert.equal(remainderCents(lines, -7480), 0, 'the prefill is already balanced');
  const uncategorised = initialLines(tx({ categoryId: null, amountCents: 1999 }));
  assert.deepEqual(uncategorised.map((l) => [l.categoryId, l.raw]), [[null, '19,99'], [null, '']]);
});

test('initialLines: an existing split opens with its lines, memos and signs', () => {
  const t = tx({ isSplit: true, categoryId: null, splits: [line(11, -8000, { memo: 'boodschappen' }), line(12, 520, { memo: 'statiegeld' })], amountCents: -7480 });
  const lines = initialLines(t);
  assert.deepEqual(lines.map((l) => [l.categoryId, l.raw, l.memo]), [[11, '80', 'boodschappen'], [12, '-5,20', 'statiegeld']]);
  assert.equal(remainderCents(lines, t.amountCents), 0);
});

test('remainder, "Verdeel rest" and "+ Regel" prefill', () => {
  let lines: SplitLineDraft[] = [draft('12,40', 11), draft('17,15', 12), draft('18,90', 13)];
  assert.equal(remainderCents(lines, -7480), -2635, 'remainder is signed like the transaction');
  lines = addLine(lines, -7480);
  assert.equal(lines.length, 4);
  assert.equal(lines[3].raw, '26,35', 'a new line gets the amount that is still to divide');
  assert.equal(lines[3].categoryId, null);
  assert.equal(remainderCents(lines, -7480), 0);

  // Over-allocated: a new line starts empty.
  const over = addLine([draft('60'), draft('20')], -7480);
  assert.equal(over[2].raw, '');
  assert.equal(remainderCents(over, -7480), 520);

  // "Verdeel rest" puts the remainder on the last line, whatever it held.
  const filled = fillRemainder([draft('60'), draft('20'), draft('1')], -7480);
  assert.equal(filled[2].raw, '-5,20', 'the last line goes the other way when the others are too much');
  assert.equal(remainderCents(filled, -7480), 0);
  const fromInvalid = fillRemainder([draft('60'), draft('abc')], -7480);
  assert.equal(fromInvalid[1].raw, '14,80', 'an unreadable last line is replaced');
  assert.equal(fillRemainder([draft('74,80'), draft('')], -7480)[1].raw, '', 'nothing left: the last line stays empty');
  assert.deepEqual(fillRemainder([], -7480), []);
});

test('removeLine and nextKey', () => {
  const a = draft('1', 1, 1);
  const b = draft('2', 2, 5);
  assert.deepEqual(removeLine([a, b], 1), [b]);
  assert.equal(nextKey([a, b]), 6);
  assert.equal(nextKey([]), 1);
});

// ---------- validation ----------

test('checkSplit: the docs example is ready to save and drops empty lines from the payload', () => {
  const lines = [draft('12,40', 11), draft('17,15', 12, 0, '  auto  '), draft('18,90', 13), draft('26,35', 14), draft('', null)];
  const c = checkSplit(lines, -7480);
  assert.equal(c.problem, null);
  assert.equal(c.warning, null);
  assert.equal(c.remainderCents, 0);
  assert.equal(c.nonZero, 4);
  assert.deepEqual(c.lines, [
    { categoryId: 11, amountCents: -1240, memo: null },
    { categoryId: 12, amountCents: -1715, memo: 'auto' },
    { categoryId: 13, amountCents: -1890, memo: null },
    { categoryId: 14, amountCents: -2635, memo: null },
  ]);
  assert.equal(c.lines.reduce((s, l) => s + l.amountCents, 0), -7480, 'Σ lines = transaction amount');
});

test('checkSplit: remainder, too few lines and unreadable amounts block saving', () => {
  // Messages call split parts "delen" (DESIGN §9b: "regel" only means a categorisation rule), so the expected
  // wording changed from "regels" / "regel 2" to "delen" / "deel 2" with the Grafiet & Papier redesign.
  const rest = checkSplit([draft('10'), draft('20')], -7480);
  assert.match(rest.problem ?? '', /nog €\s44,80 te verdelen/);
  const over = checkSplit([draft('60'), draft('20')], -7480);
  assert.match(over.problem ?? '', /€\s5,20 te veel verdeeld/);
  const one = checkSplit([draft('74,80'), draft('')], -7480);
  assert.match(one.problem ?? '', /minstens twee delen/);
  assert.equal(one.remainderCents, 0);
  const zeroLine = checkSplit([draft('74,80'), draft('0', 2)], -7480);
  assert.match(zeroLine.problem ?? '', /minstens twee delen/, 'zero lines do not count');
  const bad = checkSplit([draft('60', 1, 41), draft('6,3x', 2, 42)], -7480);
  assert.deepEqual(bad.invalidKeys, [42]);
  assert.match(bad.problem ?? '', /deel 2/);
});

test('checkSplit: uncategorised lines are allowed with a warning; mixed signs are fine', () => {
  const c = checkSplit([draft('80', 1), draft('-5,20', null)], -7480);
  assert.equal(c.problem, null);
  assert.equal(c.uncategorized, 1);
  assert.match(c.warning ?? '', /1 deel heeft geen categorie/); // "delen", DESIGN §9b
  assert.deepEqual(c.lines.map((l) => l.amountCents), [-8000, 520]);
  const two = checkSplit([draft('30', null), draft('44,80', null)], -7480);
  assert.match(two.warning ?? '', /2 delen hebben geen categorie/);
  const income = checkSplit([draft('2000', 30), draft('500', 31)], 250000);
  assert.equal(income.problem, null);
  assert.deepEqual(income.lines.map((l) => l.amountCents), [200000, 50000]);
});

// ---------- rule template ----------

test('parsePct / fmtPctEdit / fmtShare', () => {
  assert.equal(parsePct('15,88'), 1588);
  assert.equal(parsePct('15.88'), 1588);
  assert.equal(parsePct(' 25 % '), 2500);
  assert.equal(parsePct('100'), 10000);
  assert.equal(parsePct(',5'), 50);
  assert.equal(parsePct('7,'), 700);
  assert.equal(parsePct('15,881'), null, 'at most 2 decimals');
  assert.equal(parsePct('-5'), null);
  assert.equal(parsePct(''), null);
  assert.equal(parsePct('abc'), null);
  assert.equal(fmtPctEdit(1588), '15,88');
  assert.equal(fmtPctEdit(10000), '100,00');
  assert.equal(fmtPctEdit(5), '0,05');
  assert.equal(fmtShare(250000), '25%');
  assert.equal(fmtShare(165775), '16,58%');
  assert.equal(fmtShare(1_000_000), '100%');
});

test('sharesToRuleSplit converts % to ppm with Σ exactly 1 000 000', () => {
  const lines: ShareDraft[] = [
    { key: 1, categoryId: 11, raw: '15,88' }, { key: 2, categoryId: 12, raw: '21,51' },
    { key: 3, categoryId: 13, raw: '24,22' }, { key: 4, categoryId: 14, raw: '38,39' },
  ];
  assert.equal(shareTotal(lines), 10000);
  const res = sharesToRuleSplit(lines);
  assert.ok('split' in res);
  assert.deepEqual(res.split, [
    { categoryId: 11, share: 158800 }, { categoryId: 12, share: 215100 }, { categoryId: 13, share: 242200 }, { categoryId: 14, share: 383900 },
  ]);
  assert.equal(res.split.reduce((s, l) => s + l.share, 0), PPM);
  // Empty trailing lines are ignored.
  const withEmpty = sharesToRuleSplit([...lines, { key: 5, categoryId: null, raw: '' }]);
  assert.ok('split' in withEmpty && withEmpty.split.length === 4);
});

test('sharesFromRule shows 2 decimals summing to 100,00%, and unchanged lines keep their exact ppm', () => {
  const rule = [{ categoryId: 11, share: 165775 }, { categoryId: 12, share: 229278 }, { categoryId: 13, share: 252674 }, { categoryId: 14, share: 352273 }];
  const lines = sharesFromRule(rule);
  assert.deepEqual(lines.map((l) => l.raw), ['16,58', '22,93', '25,27', '35,22']);
  assert.equal(shareTotal(lines), 10000);
  const same = sharesToRuleSplit(lines);
  assert.ok('split' in same);
  assert.deepEqual(same.split, rule, 'saving without changes keeps the template exactly');

  // Thirds: 333333 + 333333 + 333334 shows as 33,33 + 33,33 + 33,34.
  const thirds = sharesFromRule([{ categoryId: 1, share: 333333 }, { categoryId: 2, share: 333333 }, { categoryId: 3, share: 333334 }]);
  assert.deepEqual(thirds.map((l) => l.raw), ['33,33', '33,33', '33,34']);

  // Change one share: unchanged lines keep their ppm, the last line takes the rounding.
  const edited = lines.map((l) => (l.key === 2 ? { ...l, raw: '20,00' } : l.key === 4 ? { ...l, raw: '38,15' } : l));
  const res = sharesToRuleSplit(edited);
  assert.ok('split' in res);
  assert.deepEqual(res.split.map((l) => l.share), [165775, 200000, 252674, 381551]);
  assert.equal(res.split.reduce((s, l) => s + l.share, 0), PPM);
});

test('sharesToRuleSplit errors: too few lines, missing category or share, total not 100%', () => {
  const err = (lines: ShareDraft[]) => { const r = sharesToRuleSplit(lines); return 'error' in r ? r.error : null; };
  assert.match(err(emptyShares()) ?? '', /minstens twee/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '100' }]) ?? '', /minstens twee/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '50' }, { key: 2, categoryId: null, raw: '50' }]) ?? '', /Kies een categorie voor regel 2/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '50' }, { key: 2, categoryId: 2, raw: '' }]) ?? '', /Vul een percentage in voor regel 2/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '50' }, { key: 2, categoryId: 2, raw: '50,123' }]) ?? '', /twee decimalen/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '100' }, { key: 2, categoryId: 2, raw: '0' }]) ?? '', /geen aandeel/);
  assert.match(err([{ key: 1, categoryId: 1, raw: '50' }, { key: 2, categoryId: 2, raw: '45' }]) ?? '', /95,00% in plaats van 100,00%/);
  assert.equal(err([{ key: 1, categoryId: 1, raw: '50' }, { key: 2, categoryId: 2, raw: '50' }]), null);
});

test('fillShareRemainder gives the last line 100% minus the others', () => {
  const lines: ShareDraft[] = [{ key: 1, categoryId: 1, raw: '15,88' }, { key: 2, categoryId: 2, raw: '21,51' }, { key: 3, categoryId: 3, raw: '' }];
  const filled = fillShareRemainder(lines);
  assert.equal(filled[2].raw, '62,61');
  assert.equal(shareTotal(filled), 10000);
  assert.equal(fillShareRemainder([{ key: 1, categoryId: 1, raw: '120' }, { key: 2, categoryId: 2, raw: '5' }])[1].raw, '', 'nothing left');
});

// ---------- lists ----------

test('isSplitTx, splitLabel and splitDots', () => {
  const plain = tx({});
  const split = tx({ isSplit: true, categoryId: null, splits: [...INSURANCE, line(null, 0)] });
  assert.equal(isSplitTx(plain), false);
  assert.equal(isSplitTx(tx({ isSplit: true, splits: [] })), false, 'no lines: shown as a normal row');
  assert.equal(isSplitTx(split), true);
  assert.equal(splitLabel(tx({ isSplit: true, splits: INSURANCE })), 'Gesplitst · 4');
  assert.deepEqual(splitDots(plain), []);
  assert.deepEqual(splitDots(split), ['#000011', '#000012', '#000013', '#000014'], 'at most 4 dots');
  assert.deepEqual(splitDots(tx({ isSplit: true, splits: [line(1, -1), line(null, -2)] })), ['#000001', null], 'uncategorised lines have no colour');
});

test('amountForCategory picks the matching lines of a split row', () => {
  const split = tx({ isSplit: true, categoryId: null, splits: [...INSURANCE, line(12, -100)] });
  assert.equal(amountForCategory(split, 11), -1240);
  assert.equal(amountForCategory(split, 12), -1815, 'several lines in one category add up');
  assert.equal(amountForCategory(split, 99), 0);
  assert.equal(amountForCategory(split, null), -7480);
  assert.equal(amountForCategory(tx({ amountCents: -350 }), 11), -350, 'unsplit rows count in full');
});

test('groupByDate with a category counts only that category\'s split lines', () => {
  const items = [
    tx({ bookingDate: '2026-12-02', isSplit: true, categoryId: null, splits: INSURANCE }),
    tx({ bookingDate: '2026-12-02', amountCents: -1200, categoryId: 12 }),
  ];
  assert.deepEqual(groupByDate(items).map((g) => g.totalCents), [-8680]);
  assert.deepEqual(groupByDate(items, { categoryId: 12 }).map((g) => g.totalCents), [-2915]);
});

// ---------- review regressions ----------

test('amountForCategory and groupByDate with "none" count only the uncategorised lines (Niet gecategoriseerd list)', () => {
  const webshop = tx({ bookingDate: '2026-10-05', amountCents: -1234, isSplit: true, categoryId: null, splits: [line(1, -1000), line(null, -234)] });
  const plainUncat = tx({ bookingDate: '2026-10-05', amountCents: -650, categoryId: null });
  assert.equal(amountForCategory(webshop, 'none'), -234, 'only the uncategorised line');
  assert.equal(amountForCategory(webshop, null), -1234);
  assert.equal(amountForCategory(plainUncat, 'none'), -650, 'an unsplit row counts in full');
  assert.deepEqual(groupByDate([webshop]).map((g) => g.totalCents), [-1234]);
  assert.deepEqual(groupByDate([webshop], { categoryId: 'none' }).map((g) => g.totalCents), [-234]);
  assert.deepEqual(groupByDate([webshop, plainUncat], { categoryId: 'none' }).map((g) => g.totalCents), [-884], 'matches the server total of the filter');
});

test('checkSplit: remember is blocked, with the right reason, for a mixed-sign split or a line too small for a share', () => {
  // The review example: -89,00 over Energie 50, Water -5 (money back) and Gemeentelijk 44, all categorised.
  const mixed = checkSplit([draft('50', 1), draft('-5', 2), draft('44', 3)], -8900);
  assert.equal(mixed.problem, null, 'the split itself can be saved');
  assert.equal(mixed.mixedSign, true);
  assert.match(mixed.rememberProblem ?? '', /andere kant op/);
  const plain = checkSplit([draft('50', 1), draft('39', 2)], -8900);
  assert.equal(plain.mixedSign, false);
  assert.equal(plain.rememberProblem, null);
  const uncat = checkSplit([draft('50', 1), draft('39', null)], -8900);
  assert.match(uncat.rememberProblem ?? '', /elk deel een categorie/); // "delen", DESIGN §9b
  // € 25 000 000,00 with a € 0,01 line: below 1 ppm, the server would refuse the template.
  const tiny = checkSplit([draft('24999999,99', 1), draft('0,01', 2)], -2_500_000_000);
  assert.equal(tiny.problem, null);
  assert.match(tiny.rememberProblem ?? '', /te klein/);
  // templateShares mirrors the server's sharesFromAmounts.
  for (const [amounts, total] of [[[-1240, -1715, -1890, -2635], -7480], [[-5000, 500, -4400], -8900], [[1, 249_999], 250_000], [[-249_999_999_999, -1], -250_000_000_000]] as Array<[number[], number]>) {
    assert.deepEqual(templateShares(amounts, total), sharesFromAmounts(amounts, total), `${amounts} / ${total}`);
  }
});

test('sharesFromRule never shows 0,00 or a negative share, and an unchanged template saves as it was', () => {
  // A learned template from a € 250,00 split with a € 0,01 line.
  const learned = [{ categoryId: 1, share: 999_960 }, { categoryId: 2, share: 40 }];
  const lines = sharesFromRule(learned);
  assert.deepEqual(lines.map((l) => l.raw), ['99,99', '0,01']);
  assert.equal(shareTotal(lines), 10000);
  const same = sharesToRuleSplit(lines);
  assert.ok('split' in same, 'error' in same ? same.error : '');
  assert.deepEqual(same.split, learned);
  // Rounding could push the last line negative before: 33,335 + 33,335 + 33,325 + 0,005.
  const odd = [{ categoryId: 1, share: 333_350 }, { categoryId: 2, share: 333_350 }, { categoryId: 3, share: 333_250 }, { categoryId: 4, share: 50 }];
  const oddLines = sharesFromRule(odd);
  assert.ok(oddLines.every((l) => (parsePct(l.raw) ?? 0) > 0), oddLines.map((l) => l.raw).join(' '));
  assert.equal(shareTotal(oddLines), 10000);
  const oddSame = sharesToRuleSplit(oddLines);
  assert.ok('split' in oddSame);
  assert.deepEqual(oddSame.split, odd);
  // Changing only the category of a line keeps the shares; editing a share still validates that line.
  const recat = sharesToRuleSplit(lines.map((l) => (l.key === 2 ? { ...l, categoryId: 3 } : l)));
  assert.ok('split' in recat);
  assert.deepEqual(recat.split, [{ categoryId: 1, share: 999_960 }, { categoryId: 3, share: 40 }]);
  const zero = sharesToRuleSplit(lines.map((l) => (l.key === 2 ? { ...l, raw: '0,00' } : l)));
  assert.ok('error' in zero);
  const edited = sharesToRuleSplit(lines.map((l) => (l.key === 1 ? { ...l, raw: '99,00' } : l.key === 2 ? { ...l, raw: '1,00' } : l)));
  assert.ok('split' in edited);
  assert.deepEqual(edited.split.map((l) => l.share), [990_000, 10_000]);
});

test('rescaleDraft: the editor follows a changed transaction amount like the server rescales a split', () => {
  const k = (raw: string, categoryId: number | null, key: number) => ({ key, categoryId, raw, memo: '' });
  // € -3,50 split 2 + 1,50; the row booked for € -4,00.
  const fresh = tx({ amountCents: -400, isSplit: false, categoryId: null, splits: [] });
  const out = rescaleDraft([k('2', 1, 1), k('1,50', 2, 2)], -350, fresh);
  assert.deepEqual(out.map((l) => l.raw), ['2,29', '1,71']);
  assert.equal(checkSplit(out, -400).problem, null, 'balanced again for the new amount');
  assert.deepEqual(out.map((l) => l.categoryId), [1, 2], 'categories kept');
  // Unbalanced drafts scale without forcing the remainder; unreadable and empty lines stay as typed.
  const partial = rescaleDraft([k('2', 1, 1), k('abc', 2, 2), k('', null, 3)], -350, fresh);
  assert.deepEqual(partial.map((l) => l.raw), ['2,29', 'abc', '']);
  // Same amount: unchanged; another direction: start over from the fresh transaction.
  const same = [k('2', 1, 1), k('1,50', 2, 2)];
  assert.equal(rescaleDraft(same, -350, tx({ amountCents: -350 })), same);
  const flipped = rescaleDraft(same, -350, tx({ amountCents: 400, categoryId: 5, isSplit: false, splits: [] }));
  assert.deepEqual(flipped.map((l) => [l.categoryId, l.raw]), [[5, '4'], [null, '']]);
});
