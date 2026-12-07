// Rapporten: the period in the URL, the data-generated verdict sentences and the grouped ranked list
// (web/src/lib/reports.ts, DESIGN.md §8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MonthTotals } from '../../shared/types.ts';
import {
  cadencePhrase, elapsedMonths, expectedPhrase, fixedCostClause, fixedCostShare, groupRanked, monthResultNote, monthsLabel, monthsPatch,
  monthsVerdict, monthsWithData, nearDate, rangeLabel, reportMonths, reportPeriod, reportTab, sharePct, shareWords, sumMonths,
  topShareVerdict, typicalMonthlyIncome, uncategorisedLeads, uncategorisedVerdict,
} from '../../web/src/lib/reports.ts';

const m = (month: string, income: number, expense: number): MonthTotals => ({
  month, incomeCents: income, expenseCents: expense, netCents: income - expense,
});

test('reportTab: the existing ?tab= values open a detail page, anything else the overview', () => {
  for (const tab of ['categories', 'monthly', 'networth', 'recurring', 'payees']) assert.equal(reportTab({ tab }), tab);
  assert.equal(reportTab({}), null);
  assert.equal(reportTab({ tab: 'nope' }), null);
});

test('reportMonths: ?months=, then the legacy period/range params, else 12', () => {
  assert.equal(reportMonths({}), 12);
  assert.equal(reportMonths({ months: '6' }), 6);
  assert.equal(reportMonths({ months: '36' }), 36);
  assert.equal(reportMonths({ months: '7' }), 12);
  assert.equal(reportMonths({ period: '6m' }), 6);
  assert.equal(reportMonths({ range: '3J' }), 36);
  assert.equal(reportMonths({ months: '24', range: '6M' }), 24);
});

test('monthsPatch keeps other params (only touches months/period/range) and omits the default', () => {
  assert.deepEqual(monthsPatch(12), { months: undefined, period: undefined, range: undefined });
  assert.deepEqual(monthsPatch(24), { months: '24', period: undefined, range: undefined });
  assert.equal(monthsLabel(6), 'Laatste 6 maanden');
});

test('reportPeriod: whole months ending with the current one, plus the month-end before the first', () => {
  const p = reportPeriod(12, '2026-11-18');
  assert.deepEqual(p, {
    months: 12, from: '2025-12-01', to: '2026-11-18', firstMonth: '2025-12', currentMonth: '2026-11', startClose: '2025-11-30',
  });
  assert.equal(reportPeriod(6, '2026-03-05').from, '2025-10-01');
  assert.equal(rangeLabel(p.from, p.to), '1 dec 2025 – 18 nov 2026');
});

test('shareWords / topShareVerdict', () => {
  assert.equal(shareWords(0.373), 'ruim een derde');
  assert.equal(shareWords(0.31), 'bijna een derde');
  assert.equal(shareWords(0.6), 'meer dan de helft');
  assert.equal(shareWords(0.1), null);
  assert.equal(shareWords(Number.NaN), null);
  assert.equal(topShareVerdict('Huur', 0.373), 'Huur is ruim een derde van alles wat je uitgaf.');
  assert.equal(topShareVerdict('Huur', 1), 'Huur is vrijwel alles wat je uitgaf.');
  assert.equal(topShareVerdict('Huur', 0.12), 'Huur is de grootste post, met 12%.');
});

test('monthsVerdict counts completed months with data only', () => {
  const months = [
    m('2025-12', 0, 0), // before the history starts
    m('2026-01', 3000_00, 2500_00),
    m('2026-02', 3000_00, 3200_00),
    m('2026-03', 3000_00, 2800_00),
    m('2026-04', 0, 900_00), // running month: left out
  ];
  assert.equal(monthsVerdict(months, '2026-04'), 'In 2 van de 3 maanden hield je geld over. Alleen februari was negatief.');
  assert.equal(monthsVerdict([m('2026-01', 10, 5), m('2026-02', 10, 5)], '2026-03'), 'Je hield elke maand geld over.');
  assert.equal(monthsVerdict([m('2026-01', 5, 10)], '2026-02'), 'In januari gaf je meer uit dan er binnenkwam.');
  assert.equal(
    monthsVerdict([m('2026-01', 10, 20), m('2026-02', 10, 20), m('2026-03', 20, 10)], '2026-04'),
    'In 1 van de 3 maanden hield je geld over. Januari en februari waren negatief.',
  );
  assert.equal(monthsVerdict([m('2026-04', 0, 900_00)], '2026-04'), null);
});

test('sumMonths and monthsWithData', () => {
  const months = [m('2026-01', 100, 40), m('2026-02', 0, 0), m('2026-03', 50, 80)];
  assert.deepEqual(sumMonths(months), { incomeCents: 150, expenseCents: 120, netCents: 30 });
  assert.equal(monthsWithData(months), 2);
});

test('cadencePhrase', () => {
  assert.equal(cadencePhrase({ cadence: 'monthly', nextExpectedDate: '2026-12-01' }), 'Elke 1e van de maand');
  assert.equal(cadencePhrase({ cadence: 'weekly', nextExpectedDate: '2026-12-07' }), 'Elke maandag');
  assert.equal(cadencePhrase({ cadence: 'quarterly', nextExpectedDate: '2026-12-07' }), 'Elk kwartaal');
  assert.equal(cadencePhrase({ cadence: 'yearly', nextExpectedDate: '2027-03-01' }), 'Elk jaar in maart');
});

test('nearDate drops the year for nearby dates only', () => {
  assert.equal(nearDate('2026-12-03', '2026-12-07'), '3 dec');
  assert.equal(nearDate('2027-01-01', '2026-12-07'), '1 jan');
  assert.equal(nearDate('2028-01-01', '2026-12-07'), '1 jan 2028');
});

test('groupRanked: groups in stored order, ranked inside, unknown groups last, uncategorised apart', () => {
  const rows = [
    { categoryId: 1, groupName: 'Variabele Kosten', cents: 500, name: '🛒 Boodschappen' },
    { categoryId: 2, groupName: 'Maandelijks Vast', cents: 1150, name: '🏠 Huur' },
    { categoryId: 3, groupName: 'Variabele Kosten', cents: 900, name: '🍽️ Uit eten' },
    { categoryId: 4, groupName: 'Onbekend', cents: 50, name: 'X' },
    { categoryId: 5, groupName: 'Maandelijks Vast', cents: 0, name: 'Leeg' },
    { categoryId: null, groupName: null, cents: 215, name: 'Zonder categorie' },
  ];
  const { groups, uncategorised } = groupRanked(rows, ['Maandelijks Vast', 'Jaarlijks Vast', 'Variabele Kosten']);
  assert.deepEqual(groups.map((g) => g.name), ['Maandelijks Vast', 'Variabele Kosten', 'Onbekend']);
  assert.deepEqual(groups[1].rows.map((r) => r.categoryId), [3, 1]);
  assert.equal(groups[1].cents, 1400);
  assert.deepEqual(groups[0].rows.map((r) => r.categoryId), [2]); // empty rows dropped
  assert.equal(groups[0].rows[0].name, '🏠 Huur'); // names untouched
  assert.equal(uncategorised?.cents, 215);
});

test('sharePct: whole percent, "<1%" for tiny shares, 0% for nothing', () => {
  assert.equal(sharePct(373, 1000), '37%');
  assert.equal(sharePct(4, 1000), '<1%');
  assert.equal(sharePct(0, 1000), '0%');
  assert.equal(sharePct(5, 0), '0%');
});

test('uncategorised money leads the verdict when it outweighs the largest category or is a fifth of everything', () => {
  // Real data: 59% without a category next to a largest category of 8%.
  assert.equal(uncategorisedLeads(124_921_86, 16_284_61, 210_170_66), true);
  assert.equal(uncategorisedVerdict(124_921_86, 210_170_66), '59% van je uitgaven heeft nog geen categorie.');
  assert.equal(uncategorisedVerdict(300_00, 1_000_00, 'inkomsten'), '30% van je inkomsten heeft nog geen categorie.');
  // A fifth of everything leads even when one category is larger.
  assert.equal(uncategorisedLeads(22_00, 40_00, 100_00), true);
  // A small leftover does not push the largest category out of the verdict.
  assert.equal(uncategorisedLeads(5_00, 37_00, 100_00), false);
  // Larger than every category (all small) leads as well.
  assert.equal(uncategorisedLeads(9_00, 8_00, 100_00), true);
  assert.equal(uncategorisedLeads(0, 0, 100_00), false);
  assert.equal(uncategorisedLeads(5_00, 0, 0), false);
});

test('typicalMonthlyIncome: the median of the completed months, so one windfall month does not move it', () => {
  const months = [
    m('2026-01', 7_100_00, 6_000_00), m('2026-02', 6_500_00, 6_000_00), m('2026-03', 6_900_00, 6_000_00),
    m('2026-04', 7_400_00, 6_000_00), m('2026-05', 104_757_30, 108_156_55), // house sale
    m('2026-06', 900_00, 2_000_00), // running month: left out
  ];
  assert.equal(typicalMonthlyIncome(months, '2026-06'), 7_100_00);
  // Months before the history starts do not count; fewer than three completed months is not enough to judge.
  assert.equal(typicalMonthlyIncome([m('2026-03', 0, 0), m('2026-04', 5_000_00, 1), m('2026-05', 5_000_00, 1), m('2026-06', 1, 1)], '2026-06'), null);
  assert.equal(typicalMonthlyIncome([m('2026-01', 0, 50), m('2026-02', 0, 50), m('2026-03', 0, 50)], '2026-06'), null); // no income at all
  // An even number of months: the mean of the two middle ones.
  assert.equal(typicalMonthlyIncome([m('2026-01', 100, 1), m('2026-02', 200, 1), m('2026-03', 400, 1), m('2026-04', 900, 1)], '2026-06'), 300);
});

test('fixedCostShare: never a share of an incomplete recurring income, never above 100%', () => {
  // Real data: € 2.682,66 of fixed costs, only € 1.143,52 of income detected as recurring (the salary varies, so
  // it is not), about € 7.000 in a normal month. "235% van je vaste inkomsten" must not be shown.
  const real = fixedCostShare(2_682_66, 1_143_52, 7_000_00)!;
  assert.equal(real.of, 'typical');
  assert.ok(Math.abs(real.ratio - 0.383) < 0.001);
  assert.equal(fixedCostClause(real), ', ongeveer 38% van wat er in een gewone maand binnenkomt');
  // Recurring income that looks complete (at least half of a normal month) and covers the costs is the base.
  const complete = fixedCostShare(1_540_00, 3_500_00, 3_600_00)!;
  assert.deepEqual(complete, { ratio: 0.44, of: 'recurring' });
  assert.equal(fixedCostClause(complete), ', 44% van je vaste inkomsten');
  // Costs above the detected recurring income fall back to the normal month, never to "112%".
  assert.equal(fixedCostShare(3_900_00, 3_500_00, 5_000_00)!.of, 'typical');
  // No honest figure: costs above a normal month's income, no normal month known yet, or nothing to pay.
  assert.equal(fixedCostShare(8_000_00, 1_000_00, 7_000_00), null);
  assert.equal(fixedCostShare(2_000_00, 3_000_00, null), null);
  assert.equal(fixedCostShare(2_000_00, 3_000_00, undefined), null);
  assert.equal(fixedCostShare(0, 3_000_00, 3_000_00), null);
  assert.equal(fixedCostClause(null), '');
  for (const [e, r, t] of [[2_682_66, 1_143_52, 7_000_00], [100, 1, 100], [500, 400, 800], [999, 1_000, 1_000]]) {
    assert.ok((fixedCostShare(e, r, t)?.ratio ?? 0) <= 1);
  }
});

test('expectedPhrase: a date that has passed is not "volgende"', () => {
  const item = { nextExpectedDate: '2026-12-06', lastDate: '2026-11-06' };
  assert.deepEqual(expectedPhrase({ ...item, nextExpectedDate: '2026-12-27' }, '2026-12-07'), { text: 'volgende 27 dec', state: 'upcoming' });
  assert.deepEqual(expectedPhrase({ ...item, nextExpectedDate: '2026-12-07' }, '2026-12-07'), { text: 'volgende 7 dec', state: 'upcoming' }); // due today
  assert.deepEqual(expectedPhrase(item, '2026-12-07'), { text: 'verwacht sinds 6 dec', state: 'late' });
  assert.deepEqual(expectedPhrase(item, '2026-12-11'), { text: 'verwacht sinds 6 dec', state: 'late' });
  assert.deepEqual(expectedPhrase(item, '2026-12-12'), { text: 'laatst 6 nov', state: 'missed' });
});

test('monthResultNote: a shortfall is "tekort", never a negative percentage "over"', () => {
  assert.equal(monthResultNote(540_00, 3_000_00), '18% over');
  assert.equal(monthResultNote(-1_200_00, 3_000_00), '40% tekort');
  assert.equal(monthResultNote(-3_240_00, 3_000_00), '108% tekort');
  assert.equal(monthResultNote(0, 3_000_00), '0% over');
  assert.equal(monthResultNote(-500_00, 0), null);
});

test('elapsedMonths: full months plus the part of the running month, from the first month with data', () => {
  const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const all = months.map(() => true);
  assert.ok(Math.abs(elapsedMonths(months, all, '2026-12-07') - (11 + 7 / 31)) < 1e-9); // 1 jan – 7 dec: 11,2 not 12
  assert.equal(elapsedMonths(months.slice(0, 11), all.slice(0, 11), '2026-11-30'), 11);
  // History starts in October; a month without spending in between still counts as time.
  const late = months.map((mm) => mm >= '2026-10');
  assert.ok(Math.abs(elapsedMonths(months, late, '2026-12-07') - (2 + 7 / 31)) < 1e-9);
  const gap = months.map((mm) => mm !== '2026-06');
  assert.ok(Math.abs(elapsedMonths(months, gap, '2026-12-07') - (11 + 7 / 31)) < 1e-9);
  assert.equal(elapsedMonths(months, months.map(() => false), '2026-12-07'), 0);
});
