// Pure helpers of the budget screen (web/src/components/budget/logic.ts). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BudgetCategoryRow, BudgetGroupRow, BudgetMonthResponse, Target, TargetProgress } from '../../shared/types.ts';
import { addMonths } from '../../shared/dates.ts';
import {
  amountPreview, applyAssignedLocally, autoNeedCents, autoNeedKind, budgetHash, budgetKeyAction, categoryNeed, centsToEdit, coverSources, describeTarget, duePill, sortByDue,
  DESK_MEDIA_QUERY, DESK_MIN_WIDTH, evalAmountExpression, evalAssignInput, findRow, flatRows, futureShortfall, groupNeed, groupOf, groupSummary, halfNeed,
  hiddenRows, isBeforeStart, isPaid, KEY_CONTROL_SELECTOR, KEY_OVERLAY_SELECTOR, keyFocus, type KeyFocus, landingMonth, matchesView, monthDayFraction,
  monthSubtitle, monthTitle, moveIsAssign, moveKindLabel, nameLabel, nameList, needSplit, neighbourMonth, nextNeedId, outcomeOfChanges, parseBudgetQuery,
  progressParts, rowMeta, rtaBreakdownRows, rtaState, rtaVerdict, segText, splitAmounts, shortDue, startMonthOptions, STRATEGIES, strategyAllowed,
  targetError, targetMet, undoBody, viewCounts, visibleGroups,
} from '../../web/src/components/budget/logic.ts';

// ---------- fixtures ----------

function progress(p: Partial<TargetProgress> = {}): TargetProgress {
  return { label: '', requiredCents: 0, underfundedCents: 0, overfundedCents: 0, overallLeftCents: null, pct: 0, snoozed: false, dueDate: null, ...p };
}

function target(t: Partial<Target> = {}): Target {
  return { categoryId: 1, type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', amountCents: 10000, day: null, dueDate: null, repeat: true, createdMonth: '2026-11', ...t };
}

function row(r: Partial<BudgetCategoryRow> & { id: number }): BudgetCategoryRow {
  const carryCents = r.carryCents ?? 0;
  const assignedCents = r.assignedCents ?? 0;
  const activityCents = r.activityCents ?? 0;
  const availableCents = r.availableCents ?? carryCents + assignedCents + activityCents;
  return {
    groupId: 1, name: `Cat ${r.id}`, color: '#2a78d6', note: null, hidden: false,
    carryCents, assignedCents, activityCents, availableCents,
    cashOverspentCents: Math.max(0, -availableCents),
    state: availableCents < 0 ? 'overspent' : availableCents > 0 ? 'funded' : 'zero',
    target: null, progress: null, hint: null,
    ...r,
  };
}

function group(id: number, categories: BudgetCategoryRow[], name = `Groep ${id}`): BudgetGroupRow {
  return {
    id, name, categories,
    assignedCents: categories.reduce((s, c) => s + c.assignedCents, 0),
    activityCents: categories.reduce((s, c) => s + c.activityCents, 0),
    availableCents: categories.reduce((s, c) => s + c.availableCents, 0),
  };
}

function month(groups: BudgetGroupRow[], extra: Partial<BudgetMonthResponse> = {}): BudgetMonthResponse {
  const assigned = groups.reduce((s, g) => s + g.assignedCents, 0);
  return {
    month: '2026-12', startMonth: '2026-11', currentMonth: '2026-12', editable: true,
    readyToAssignCents: 50000,
    rta: { leftoverCents: 0, incomeCents: 50000 + assigned, startingBalanceCents: 0, cashOverspentPrevCents: 0, assignedCents: assigned, assignedInFutureCents: 0 },
    totals: { carryCents: 0, assignedCents: assigned, activityCents: 0, availableCents: groups.reduce((s, g) => s + g.availableCents, 0) },
    groups,
    uncategorized: { activityCents: 0, availableCents: 0, count: 0 },
    counts: { overspent: 0, underfunded: 0, overfunded: 0, snoozed: 0, hidden: 0 },
    underfundedTotalCents: 0, costToBeMeCents: 0, future: [], ageOfMoneyDays: null,
    months: ['2026-11', '2026-12', '2027-01'],
    ...extra,
  };
}

// ---------- route ----------

test('parseBudgetQuery: month defaults to the month of today, cat and view are validated', () => {
  assert.deepEqual(parseBudgetQuery({}, '2026-12-02'), { month: '2026-12', cat: null, view: 'all' });
  assert.deepEqual(parseBudgetQuery({ month: '2027-01', cat: '12', view: 'underfunded' }, '2026-12-02'), { month: '2027-01', cat: 12, view: 'underfunded' });
  assert.deepEqual(parseBudgetQuery({ month: '2026-13', cat: 'x', view: 'nope' }, '2026-12-02'), { month: '2026-12', cat: null, view: 'all' });
  assert.equal(parseBudgetQuery({ cat: '0' }, '2026-12-02').cat, null);
  assert.equal(parseBudgetQuery({ cat: '-3' }, '2026-12-02').cat, null);
});

test('budgetHash: builds the route and drops empty parts and the default view', () => {
  assert.equal(budgetHash({ month: '2026-12' }), '#/budget?month=2026-12');
  assert.equal(budgetHash({ month: '2026-12', cat: 4, view: 'all' }), '#/budget?month=2026-12&cat=4');
  assert.equal(budgetHash({ month: '2026-12', view: 'overspent' }), '#/budget?month=2026-12&view=overspent');
  assert.equal(budgetHash({ month: null }), '#/budget');
  const back = parseBudgetQuery(Object.fromEntries(new URLSearchParams(budgetHash({ month: '2027-02', cat: 9, view: 'snoozed' }).split('?')[1])), '2026-12-02');
  assert.deepEqual(back, { month: '2027-02', cat: 9, view: 'snoozed' });
});

// ---------- amount expressions ----------

test('evalAmountExpression: plain amounts in Dutch and English notation', () => {
  assert.equal(evalAmountExpression('300'), 30000);
  assert.equal(evalAmountExpression('12,5'), 1250);
  assert.equal(evalAmountExpression('12,50'), 1250);
  assert.equal(evalAmountExpression('12.50'), 1250);
  assert.equal(evalAmountExpression('1.200'), 120000);
  assert.equal(evalAmountExpression('1.234,56'), 123456);
  assert.equal(evalAmountExpression('€ 1.234,56'), 123456);
  assert.equal(evalAmountExpression(',5'), 50);
  assert.equal(evalAmountExpression('0'), 0);
  assert.equal(evalAmountExpression('-0'), 0);
  assert.ok(!Object.is(evalAmountExpression('0-0'), -0));
});

test('evalAmountExpression: sums with precedence', () => {
  assert.equal(evalAmountExpression('300+25'), 32500);
  assert.equal(evalAmountExpression('300 + 25,50'), 32550);
  assert.equal(evalAmountExpression('1.200-150'), 105000);
  assert.equal(evalAmountExpression('3x100'), 30000);
  assert.equal(evalAmountExpression('3×100'), 30000);
  assert.equal(evalAmountExpression('100+2*25'), 15000);
  assert.equal(evalAmountExpression('100/3'), 3333);
  assert.equal(evalAmountExpression('100:4'), 2500);
  assert.equal(evalAmountExpression('0-5'), -500);
  assert.equal(evalAmountExpression('-5'), -500);
  assert.equal(evalAmountExpression('10--5'), 1500);
});

test('evalAmountExpression: a leading operator works on the current amount', () => {
  assert.equal(evalAmountExpression('+25', 30000), 32500);
  assert.equal(evalAmountExpression('-25', 30000), 27500);
  assert.equal(evalAmountExpression('*2', 12550), 25100);
  assert.equal(evalAmountExpression('/2', 10001), 5001);
  assert.equal(evalAmountExpression('+10', -500), 500);
  assert.equal(evalAmountExpression('+25'), null, 'no current amount');
  assert.equal(evalAmountExpression('-25'), -2500, 'a minus without a current amount is a negative number');
});

test('evalAmountExpression: rejects garbage, division by zero and absurd values', () => {
  for (const bad of ['', '   ', 'abc', '12a', '1+', '+', '1++', '5/0', '1..2', '1,2,3', '(1+2)', '1e5', '99999999999999']) {
    assert.equal(evalAmountExpression(bad), null, bad);
  }
});

test('centsToEdit and the round trip through evalAmountExpression', () => {
  assert.equal(centsToEdit(30000), '300');
  assert.equal(centsToEdit(12550), '125,50');
  assert.equal(centsToEdit(5), '0,05');
  assert.equal(centsToEdit(-500), '-5');
  assert.equal(centsToEdit(0), '0');
  for (const c of [0, 1, 99, 100, 12345, 120000, -4250]) assert.equal(evalAmountExpression(centsToEdit(c)), c);
});

// ---------- envelope state ----------

test('categoryNeed: target shortfall plus overspending; snoozed targets need nothing', () => {
  assert.equal(categoryNeed({ availableCents: 500, progress: null }), 0);
  assert.equal(categoryNeed({ availableCents: -4000, progress: null }), 4000);
  assert.equal(categoryNeed({ availableCents: 0, progress: progress({ underfundedCents: 9000 }) }), 9000);
  assert.equal(categoryNeed({ availableCents: -4000, progress: progress({ underfundedCents: 9000 }) }), 13000);
  assert.equal(categoryNeed({ availableCents: 0, progress: progress({ underfundedCents: 9000, snoozed: true }) }), 0);
  assert.equal(categoryNeed({ availableCents: 0, progress: progress({ underfundedCents: -5 }) }), 0);
});

test('halfNeed rounds up to a whole cent; rtaState has three states', () => {
  assert.equal(halfNeed(9000), 4500);
  assert.equal(halfNeed(9001), 4501);
  assert.equal(halfNeed(1), 1);
  assert.equal(halfNeed(0), 0);
  assert.equal(halfNeed(-10), 0);
  assert.equal(rtaState(1), 'positive');
  assert.equal(rtaState(0), 'zero');
  assert.equal(rtaState(-1), 'negative');
});

test('targetMet follows the server rule', () => {
  assert.equal(targetMet({ progress: null }), false);
  assert.equal(targetMet({ progress: progress({ requiredCents: 10000, underfundedCents: 0 }) }), true);
  assert.equal(targetMet({ progress: progress({ requiredCents: 10000, underfundedCents: 1 }) }), false);
  assert.equal(targetMet({ progress: progress({ requiredCents: 10000, snoozed: true }) }), false);
  assert.equal(targetMet({ progress: progress({ requiredCents: 0, pct: 1 }) }), true, 'balance target reached');
  assert.equal(targetMet({ progress: progress({ requiredCents: 0, pct: 0.4 }) }), false);
  // Finding 10: an expired one-off target is never "met", even when its final period was fully funded.
  assert.equal(targetMet({ progress: progress({ requiredCents: 0, pct: 1, expired: true }) }), false, 'expired one-off');
  assert.equal(targetMet({ progress: progress({ requiredCents: 0, pct: 0, expired: true }) }), false, 'expired, never funded');
});

// The tests below replace "progressParts: only categories with a target get a bar (like YNAB)". That rule was the
// old design on purpose; Grafiet & Papier (DESIGN.md §6) gives every row a bar of the money of the month
// (light = spent, dark = available, brick = overrun, hatched amber = what a target still misses), except paid rows
// and rows with nothing assigned, nothing spent and nothing missing. The pace tick only goes on rows with spending
// and no target.
/** Generated text with Intl's no-break spaces as plain spaces. */
const txt = (segs: Parameters<typeof segText>[0]) => segText(segs).replace(/\u00a0/g, ' ');
const close = (a: number | null | undefined, b: number, msg?: string) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} ≠ ${b}`);

test('progressParts: every category gets a bar of the money of the month (budget.html rows)', () => {
  // Boodschappen: 450 assigned, 312,35 spent → 69,4% light, 30,6% dark; pace tick at 60% of the month.
  const bood = progressParts(row({ id: 1, assignedCents: 45000, activityCents: -31235 }), 0.6);
  assert.ok(bood);
  close(bood.spent, 31235 / 45000);
  close(bood.avail, 13765 / 45000);
  assert.equal(bood.over, 0);
  assert.equal(bood.need, 0);
  close(bood.pace, 0.6);
  // Kleding: 60 assigned, nothing spent → a full dark bar, no tick (no spending).
  assert.deepEqual(progressParts(row({ id: 2, assignedCents: 6000 }), 0.6), { spent: 0, avail: 1, over: 0, need: 0, pace: null });
  // Carry counts as money of the month: Wegenbelasting 225 over + 45 assigned → full dark bar.
  assert.deepEqual(progressParts(row({ id: 3, carryCents: 22500, assignedCents: 4500 })), { spent: 0, avail: 1, over: 0, need: 0, pace: null });
});

test('progressParts: overspent shows the overrun as a brick end segment, the tick at the pace of the budget', () => {
  // Uit eten: 120 assigned, 146,20 spent → covered 82,1%, overrun 17,9%; tick at 60% × 120 / 146,20 = 49,2%.
  const uit = progressParts(row({ id: 1, assignedCents: 12000, activityCents: -14620 }), 0.6);
  assert.ok(uit);
  close(uit.spent, 12000 / 14620);
  close(uit.over, 2620 / 14620);
  assert.equal(uit.avail, 0);
  close(uit.pace, (0.6 * 12000) / 14620);
  // Nothing assigned and spent anyway: all brick, no tick (no budget to pace against).
  assert.deepEqual(progressParts(row({ id: 2, activityCents: -5000 }), 0.5), { spent: 0, avail: 0, over: 1, need: 0, pace: null });
});

test('progressParts: a target shortfall is a hatched need segment; no pace tick on target rows', () => {
  // Gemeentelijke belastingen: 180 over + 30 assigned = 210 available, target still misses 38 → 84,7% / 15,3%.
  const gem = progressParts(row({ id: 1, carryCents: 18000, assignedCents: 3000, target: target({ cadence: 'yearly', dueDate: '2027-01-31' }), progress: progress({ requiredCents: 6800, underfundedCents: 3800, pct: 0.85 }) }), 0.6);
  assert.ok(gem);
  close(gem.avail, 21000 / 24800);
  close(gem.need, 3800 / 24800);
  assert.equal(gem.pace, null, 'target rows have no pace tick');
  // Nothing assigned yet but the target needs money: a fully hatched bar.
  assert.deepEqual(progressParts(row({ id: 2, target: target(), progress: progress({ requiredCents: 5000, underfundedCents: 5000 }) })), { spent: 0, avail: 0, over: 0, need: 1, pace: null });
  // Spending on a target row: no tick either.
  const spent = progressParts(row({ id: 3, assignedCents: 10000, activityCents: -4000, target: target(), progress: progress({ requiredCents: 10000, pct: 1 }) }), 0.5);
  assert.ok(spent);
  assert.equal(spent.pace, null);
  // A snoozed target does not count: the row behaves like one without a target (and gets the tick).
  const snoozed = progressParts(row({ id: 4, assignedCents: 10000, activityCents: -4000, target: target(), progress: progress({ requiredCents: 10000, underfundedCents: 0, snoozed: true }) }), 0.5);
  assert.ok(snoozed);
  close(snoozed.pace, 0.5);
});

test('progressParts: no bar for paid rows and for empty rows', () => {
  assert.equal(progressParts(row({ id: 1 })), null, 'nothing at all');
  assert.equal(progressParts(row({ id: 2, assignedCents: 115000, activityCents: -115000 }), 0.6), null, 'Huur: paid');
  assert.equal(progressParts(row({ id: 3, carryCents: 18900 })), null, 'Museumkaart: only carry, nothing assigned or spent');
  assert.equal(progressParts(row({ id: 4, carryCents: 18900, target: target({ type: 'balance', cadence: null, behavior: null, amountCents: 18900 }), progress: progress({ pct: 1 }) })), null);
});

test('monthDayFraction, shortDue, isPaid', () => {
  assert.equal(monthDayFraction('2026-11', '2026-11-18'), 18 / 30);
  assert.equal(monthDayFraction('2026-12', '2026-11-18'), null, 'not the current month');
  assert.equal(shortDue('2027-01-31', '2026-11'), '31 jan');
  assert.equal(shortDue('2027-12-15', '2026-11'), '15 dec 2027');
  assert.equal(isPaid(row({ id: 1, assignedCents: 2800, activityCents: -2800 })), true);
  assert.equal(isPaid(row({ id: 1, assignedCents: 2800 })), false);
  assert.equal(isPaid(row({ id: 1, assignedCents: 2800, activityCents: -2800, target: target(), progress: progress({ requiredCents: 5000, underfundedCents: 2200 }) })), false, 'still missing money');
});

test('duePill: monthly day, weekday, yearly / custom due date; nothing without a dated need target', () => {
  const r = (t: Partial<Target> | null, p: Partial<TargetProgress> | null = null) => row({ id: 1, target: t ? target(t) : null, progress: p ? progress(p) : null });
  assert.deepEqual(duePill(r({ day: 6 }), '2026-12'), { text: '6e', label: 'elke maand op de 6e' });
  assert.equal(duePill(r({ day: null }), '2026-12'), null, 'monthly without a day: due "deze maand"');
  assert.deepEqual(duePill(r({ cadence: 'weekly', day: 1 }), '2026-12'), { text: 'ma', label: 'elke maandag' });
  assert.deepEqual(duePill(r({ cadence: 'yearly', dueDate: '2027-03-06' }, { dueDate: '2027-03-06' }), '2026-12'), { text: '6 mrt', label: 'vervalt op 6 maart' });
  // the period's due date from the server wins over the stored first due date (a repeating target moved on)
  assert.equal(duePill(r({ cadence: 'yearly', dueDate: '2025-09-23' }, { dueDate: '2026-09-23' }), '2026-01')?.text, '23 sep');
  assert.deepEqual(duePill(r({ cadence: 'custom', everyN: 18, dueDate: '2028-06-01' }), '2026-12'), { text: '1 jun 2028', label: 'vervalt op 1 juni 2028' });
  assert.equal(duePill(r({ cadence: 'yearly', dueDate: '2026-09-23', repeat: false }, { dueDate: '2026-09-23', expired: true }), '2026-12'), null);
  assert.equal(duePill(r({ type: 'balance', cadence: null, dueDate: '2027-06-01' }), '2026-12'), null);
  assert.equal(duePill(r(null), '2026-12'), null);
});

test('sortByDue: monthly by day, weekly, yearly by due date, undated last in stored order', () => {
  const r = (id: number, t: Partial<Target> | null, due: string | null = null) => row({ id, target: t ? target(t) : null, progress: due ? progress({ dueDate: due }) : null });
  const rows = [
    r(1, null), r(2, { cadence: 'yearly', dueDate: '2027-11-23' }, '2027-11-23'), r(3, { day: 24 }), r(4, { day: null }),
    r(5, { cadence: 'yearly', dueDate: '2027-03-23' }, '2027-03-23'), r(6, { day: 1 }), r(7, { cadence: 'weekly', day: 2 }),
    r(8, { cadence: 'yearly', dueDate: '2027-05-06' }, '2027-05-06'), r(9, { day: 1 }),
  ];
  assert.deepEqual(sortByDue(rows).map((x) => x.id), [6, 9, 3, 7, 5, 8, 2, 1, 4]);
});

test('rowMeta: data-generated meta lines (DESIGN.md §6 copy)', () => {
  const ctx = { month: '2026-11', editable: true };
  const meta = (r: BudgetCategoryRow, c = ctx) => {
    const x = rowMeta(r, c);
    return x ? `${x.tone ?? '-'}|${x.icon ?? '-'}|${txt(x.segs)}${x.cover ? ' · Dekken' : ''}` : null;
  };
  assert.equal(meta(row({ id: 1, assignedCents: 45000, activityCents: -31235 })), '-|-|€ 312,35 van € 450,00 uitgegeven');
  assert.equal(meta(row({ id: 2, assignedCents: 115000, activityCents: -115000 })), 'ok|check|betaald');
  assert.equal(meta(row({ id: 3, assignedCents: 12000, activityCents: -14620 })), 'neg|-|€ 26,20 te veel uitgegeven · Dekken');
  assert.equal(meta(row({ id: 3, assignedCents: 12000, activityCents: -14620 }), { month: '2026-11', editable: false }), 'neg|-|€ 26,20 te veel uitgegeven', 'no Dekken in a read-only month');
  assert.equal(meta(row({ id: 4, carryCents: 104000, assignedCents: 20000 })), '-|-|+€ 200,00 toegewezen in november');
  assert.equal(meta(row({ id: 5, assignedCents: 6000 })), '-|-|€ 0,00 van € 60,00 uitgegeven');
  assert.equal(meta(row({ id: 6, carryCents: 18000, assignedCents: 3000, target: target({ cadence: 'yearly', dueDate: '2027-01-31' }), progress: progress({ requiredCents: 6800, underfundedCents: 3800, dueDate: '2027-01-31' }) })), 'warn|-|Nog € 38,00 nodig vóór 31 jan');
  assert.equal(meta(row({ id: 7, assignedCents: 1000, target: target(), progress: progress({ requiredCents: 3000, underfundedCents: 2000 }) })), 'warn|-|Nog € 20,00 nodig deze maand');
  assert.equal(meta(row({ id: 8, carryCents: 22500, assignedCents: 4500, target: target({ amountCents: 4500 }), progress: progress({ label: '€ 45 per maand', requiredCents: 4500, pct: 1 }) })), '-|-|€ 45 per maand · op schema');
  assert.equal(meta(row({ id: 9, carryCents: 18900, target: target({ type: 'balance', cadence: null, behavior: null, amountCents: 18900 }), progress: progress({ pct: 1 }) })), 'ok|check|Doel bereikt');
  assert.equal(meta(row({ id: 10, assignedCents: 2400, target: target({ amountCents: 2400, day: 24 }), progress: progress({ requiredCents: 2400, pct: 1, dueDate: '2026-11-24' }) })), '-|-|Klaar voor de afschrijving op 24 nov');
  assert.equal(meta(row({ id: 11 })), null, 'empty row: no meta line');
  assert.equal(meta(row({ id: 12, carryCents: 5000 })), '-|-|€ 50,00 over van oktober');
  assert.equal(meta(row({ id: 13, activityCents: 1500 })), '-|-|+€ 15,00 ontvangen');
});

test('rtaVerdict: three states and a sentence that names who still needs money', () => {
  const kerst = row({ id: 1, name: '🎄 Kerst', carryCents: 15000, target: target(), progress: progress({ requiredCents: 5000, underfundedCents: 5000 }) });
  const gem = row({ id: 2, name: 'Gemeentelijke belastingen', carryCents: 21000, target: target(), progress: progress({ requiredCents: 3800, underfundedCents: 3800 }) });
  const ok = row({ id: 3, name: 'Huur', assignedCents: 1000 });
  const g = [group(1, [gem, ok, kerst])];
  const v = rtaVerdict({ readyToAssignCents: 31240, underfundedTotalCents: 8800, groups: g });
  assert.equal(v.state, 'positive');
  assert.equal(v.label, 'Klaar om toe te wijzen');
  // Names as the rows show them next to their tile: the stored name minus its leading emoji, otherwise untouched
  // (budget.html: "Kerst en Gemeentelijke belastingen missen nog …"); most needed first.
  assert.equal(txt(v.segs), 'Kerst en Gemeentelijke belastingen missen nog € 88,00. Daarna blijft er € 224,40 vrij.');
  assert.equal(txt(rtaVerdict({ readyToAssignCents: 5000, underfundedTotalCents: 8800, groups: g }).segs), 'Kerst en Gemeentelijke belastingen missen nog € 88,00. Dat is € 38,00 meer dan er klaarstaat.');
  assert.equal(nameLabel('🎄 Kerst'), 'Kerst');
  assert.equal(nameLabel('Maandelijks Vast'), 'Maandelijks Vast');
  assert.equal(txt(rtaVerdict({ readyToAssignCents: 5000, underfundedTotalCents: 0, groups: [group(1, [ok])] }).segs), 'Elke categorie heeft wat ze nodig heeft. Geef dit geld een taak.');
  const zero = rtaVerdict({ readyToAssignCents: 0, underfundedTotalCents: 0, groups: [group(1, [ok])] });
  assert.deepEqual([zero.state, zero.label, txt(zero.segs)], ['zero', 'Alles toegewezen', 'Elke euro heeft een taak.']);
  const neg = rtaVerdict({ readyToAssignCents: -2500, underfundedTotalCents: 0, groups: g });
  assert.deepEqual([neg.state, neg.label], ['negative', 'Te veel toegewezen']);
  assert.match(txt(neg.segs), /^Je hebt € 25,00 meer toegewezen/);
  assert.equal(nameList(['A', 'B', 'C', 'D']), 'A, B en 2 andere categorieën');
  assert.equal(nameList(['A', 'B', 'C']), 'A, B en 1 andere categorie');
  assert.equal(autoNeedCents({ readyToAssignCents: 31240, underfundedTotalCents: 8800 }), 8800);
  assert.equal(autoNeedCents({ readyToAssignCents: 5000, underfundedTotalCents: 8800 }), 5000, 'no more than is there');
  assert.equal(autoNeedCents({ readyToAssignCents: -100, underfundedTotalCents: 8800 }), 0);
});

test('rtaVerdict: "missen nog" names target shortfalls only; overspending is called overspending', () => {
  // The data of budget.html: Kerst (€ 50) and Gemeentelijke belastingen (€ 38) miss money for their target, Uit eten
  // is € 26,20 overspent. The segments say "Nog nodig 2" and "Overbesteed 1"; the verdict must count the same way.
  const kerst = row({ id: 1, name: '🎄 Kerst', carryCents: 15000, target: target(), progress: progress({ requiredCents: 5000, underfundedCents: 5000 }) });
  const gem = row({ id: 2, name: 'Gemeentelijke belastingen', carryCents: 21000, target: target(), progress: progress({ requiredCents: 3800, underfundedCents: 3800 }) });
  const uit = row({ id: 3, name: '🍽️ Uit eten', assignedCents: 6000, activityCents: -8620 });
  const boo = row({ id: 4, name: 'Boodschappen', assignedCents: 40000, activityCents: -45000 });
  const ok = row({ id: 5, name: 'Huur', assignedCents: 1000 });
  const verdict = (rta: number, rows: BudgetCategoryRow[]) => {
    const groups = [group(1, rows)];
    const total = rows.reduce((s, r) => s + categoryNeed(r), 0);
    return txt(rtaVerdict({ readyToAssignCents: rta, underfundedTotalCents: total, groups }).segs);
  };

  // Shortfall and overspending together: both are said, each in its own words, and what stays free is what is left
  // after the "Nog nodig" capsule assigned everything it fills (€ 88,00 + € 26,20).
  const mixed = [gem, uit, ok, kerst];
  assert.equal(verdict(31240, mixed), 'Kerst en Gemeentelijke belastingen missen nog € 88,00, en er is € 26,20 overbesteed. Daarna blijft er € 198,20 vrij.');
  assert.equal(autoNeedCents({ readyToAssignCents: 31240, underfundedTotalCents: 11420 }), 11420);
  const split = needSplit([group(1, mixed)]);
  assert.deepEqual(split.shortRows.map((r) => r.id), [1, 2], 'most needed first');
  assert.deepEqual(split.overRows.map((r) => r.id), [3]);
  assert.deepEqual([split.shortCents, split.overCents, split.overTargetCents, split.totalCents], [8800, 2620, 0, 11420]);
  // The named categories are the ones the Nog nodig segment counts.
  const counts = viewCounts([group(1, mixed)]);
  assert.deepEqual([counts.underfunded, counts.overspent], [split.shortRows.length, split.overRows.length]);
  assert.equal(autoNeedKind(split), 'need');
  assert.equal(verdict(5000, mixed), 'Kerst en Gemeentelijke belastingen missen nog € 88,00, en er is € 26,20 overbesteed. Dat is € 64,20 meer dan er klaarstaat.');
  assert.equal(verdict(0, mixed), 'Kerst en Gemeentelijke belastingen missen nog € 88,00, en er is € 26,20 overbesteed. Verplaats geld uit een categorie met ruimte.');

  // Only overspending (a budget that just started, nothing assigned): no "missen nog", and not "Elke categorie heeft
  // wat ze nodig heeft" either. The banner under the slab names who is overspent; the verdict gives the amount and
  // what is left once it is covered.
  assert.equal(verdict(31240, [uit, ok]), 'Er is € 26,20 overbesteed. Na het dekken blijft er € 286,20 vrij.');
  assert.equal(verdict(31240, [uit, boo, ok]), 'Er is € 76,20 overbesteed. Na het dekken blijft er € 236,20 vrij.');
  assert.equal(verdict(2000, [uit, ok]), 'Er is € 26,20 overbesteed. Dat is € 6,20 meer dan er klaarstaat.');
  assert.equal(verdict(0, [uit, boo, ok]), 'Er is € 76,20 overbesteed. Dek het uit een categorie met ruimte.');
  const over = needSplit([group(1, [uit, boo, ok])]);
  assert.deepEqual(over.overRows.map((r) => r.id), [4, 3], 'most overspent first');
  assert.equal(autoNeedKind(over), 'cover', 'the capsule is then called Dekken');
  assert.doesNotMatch(verdict(31240, [uit, boo, ok]), /missen nog|mist nog|nodig heeft/);
  assert.equal(autoNeedKind(needSplit([group(1, [ok])])), 'need', 'nothing to fill: the capsule is not shown, the kind does not matter');

  // An overspent category whose target also misses money needs both (docs/BUDGET.md §6); the amounts still add up
  // to what the capsule assigns, and it keeps the name "Nog nodig" because a target is filled too.
  const both = row({ id: 6, name: 'Kleding', activityCents: -4000, target: target(), progress: progress({ requiredCents: 9000, underfundedCents: 9000 }) });
  assert.equal(categoryNeed(both), 13000);
  assert.equal(verdict(50000, [both, ok]), 'Wat overbesteed is heeft € 130,00 nodig. Daarna blijft er € 370,00 vrij.');
  assert.equal(verdict(50000, [both, uit, kerst]), 'Kerst mist nog € 50,00, en wat overbesteed is heeft € 156,20 nodig. Daarna blijft er € 293,80 vrij.');
  const edge = needSplit([group(1, [both, uit, kerst])]);
  assert.deepEqual([edge.shortCents, edge.overCents, edge.overTargetCents, edge.totalCents], [5000, 6620, 9000, 20620]);
  assert.equal(autoNeedKind(edge), 'need');
  assert.equal(autoNeedKind(needSplit([group(1, [both])])), 'need');
  // Hidden categories are in neither part (auto-assign skips them).
  assert.equal(needSplit([group(1, [row({ id: 7, hidden: true, activityCents: -500 })])]).totalCents, 0);
});

test('desktop shortcuts step aside for open menus and sheets, handled keys and Enter on a focused control', () => {
  const ctx = (o: Partial<{ overlay: boolean; focus: KeyFocus; selected: boolean; editable: boolean; rows: number }> = {}) =>
    ({ overlay: false, focus: 'free' as KeyFocus, selected: true, editable: true, rows: 5, ...o });
  // Nothing in the way: the documented shortcuts.
  assert.equal(budgetKeyAction({ key: 'ArrowDown' }, ctx()), 'next');
  assert.equal(budgetKeyAction({ key: 'ArrowUp' }, ctx({ selected: false })), 'prev');
  assert.equal(budgetKeyAction({ key: 'Enter' }, ctx()), 'edit');
  assert.equal(budgetKeyAction({ key: 'Escape' }, ctx()), 'close');
  assert.equal(budgetKeyAction({ key: 'z', metaKey: true }, ctx()), 'undo');
  assert.equal(budgetKeyAction({ key: 'Z', metaKey: true, shiftKey: true }, ctx()), 'redo');
  assert.equal(budgetKeyAction({ key: 'y', ctrlKey: true }, ctx()), 'redo');
  assert.equal(budgetKeyAction({ key: 'a' }, ctx()), null);
  assert.equal(budgetKeyAction({ key: 'ArrowDown' }, ctx({ rows: 0 })), null);
  assert.equal(budgetKeyAction({ key: 'ArrowDown', altKey: true }, ctx()), null);
  assert.equal(budgetKeyAction({ key: 'Enter' }, ctx({ selected: false })), null);
  assert.equal(budgetKeyAction({ key: 'Enter' }, ctx({ editable: false })), null);
  assert.equal(budgetKeyAction({ key: 'Escape' }, ctx({ selected: false })), null);
  assert.equal(budgetKeyAction({ key: 'z', metaKey: true }, ctx({ editable: false })), null);

  // The toolbar menu is a portalled div[role=menu], not a <dialog>: while it is open every key is its own
  // (↑/↓ move through its items, Enter picks one, Esc closes it), also when the focus is not inside it.
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
    assert.equal(budgetKeyAction({ key }, ctx({ overlay: true })), null, `${key} with a menu or sheet open`);
    assert.equal(budgetKeyAction({ key }, ctx({ overlay: true, focus: 'control' })), null);
    assert.equal(budgetKeyAction({ key, defaultPrevented: true }, ctx()), null, `${key} already handled elsewhere`);
  }
  assert.equal(budgetKeyAction({ key: 'z', metaKey: true }, ctx({ overlay: true })), null);
  assert.match(KEY_OVERLAY_SELECTOR, /dialog\[open\]/);
  assert.match(KEY_OVERLAY_SELECTOR, /\.glass-menu/);
  assert.match(KEY_OVERLAY_SELECTOR, /\[role="menu"\]/);

  // Enter on a focused button or link activates that control (it used to be cancelled and start inline editing);
  // on the name button of the selected row it still edits. Arrows and Esc keep working from a focused control.
  assert.equal(budgetKeyAction({ key: 'Enter' }, ctx({ focus: 'control' })), null);
  assert.equal(budgetKeyAction({ key: 'Enter' }, ctx({ focus: 'row' })), 'edit');
  assert.equal(budgetKeyAction({ key: 'ArrowDown' }, ctx({ focus: 'control' })), 'next');
  assert.equal(budgetKeyAction({ key: 'Escape' }, ctx({ focus: 'control' })), 'close');
  for (const key of ['ArrowDown', 'Enter', 'Escape']) assert.equal(budgetKeyAction({ key }, ctx({ focus: 'typing' })), null);
  assert.equal(budgetKeyAction({ key: 'z', metaKey: true }, ctx({ focus: 'typing' })), null, 'the field keeps its own undo');

  // keyFocus reads the event target (a structural stand-in for an Element here).
  const el = (tagName: string, matches: string[] = [], isContentEditable = false) =>
    ({ tagName, isContentEditable, closest: (sel: string) => (matches.includes(sel) ? {} : null) });
  assert.equal(keyFocus(null, 4), 'free');
  assert.equal(keyFocus(el('BODY'), 4), 'free');
  assert.equal(keyFocus(el('DIV'), null), 'free');
  assert.equal(keyFocus(el('INPUT'), 4), 'typing');
  assert.equal(keyFocus(el('TEXTAREA'), 4), 'typing');
  assert.equal(keyFocus(el('select'), 4), 'typing');
  assert.equal(keyFocus(el('DIV', [], true), 4), 'typing');
  assert.equal(keyFocus(el('BUTTON', [KEY_CONTROL_SELECTOR]), 4), 'control', 'a menu item, an inspector button, a pill');
  assert.equal(keyFocus(el('SPAN', [KEY_CONTROL_SELECTOR]), null), 'control', 'something inside a button');
  assert.equal(keyFocus(el('BUTTON', [KEY_CONTROL_SELECTOR, '#bt-4 .trw-name']), 4), 'row', 'the name of the selected row');
  assert.equal(keyFocus(el('BUTTON', [KEY_CONTROL_SELECTOR, '#bt-7 .trw-name']), 4), 'control', 'the name of another row selects that row');
  assert.equal(keyFocus(el('BUTTON', [KEY_CONTROL_SELECTOR, '#bt-4 .trw-name']), null), 'control');
  assert.equal(keyFocus({ tagName: 'DIV' }, 4), 'free', 'no closest(): not an element');
  for (const sel of ['button', 'a[href]', '[role="menuitem"]', '[role="menuitemradio"]', '[role="option"]', '[role="radio"]']) {
    assert.ok(KEY_CONTROL_SELECTOR.split(', ').includes(sel), sel);
  }
});

test('splitAmounts: every euro amount in server text becomes its own piece (privacy blur)', () => {
  const nb = '\u00a0';
  const pieces = splitAmounts(`Gemiddeld €${nb}818,57 per maand, tot +€ 1.200,00 of €${nb}-25`);
  assert.deepEqual(pieces.filter((p) => p.amt).map((p) => p.text), [`€${nb}818,57`, '+€ 1.200,00', `€${nb}-25`]);
  assert.equal(pieces.map((p) => p.text).join(''), `Gemiddeld €${nb}818,57 per maand, tot +€ 1.200,00 of €${nb}-25`, 'nothing lost');
  assert.deepEqual(splitAmounts('€ 45 per maand'), [{ text: '€ 45', amt: true }, { text: ' per maand', amt: false }]);
  assert.deepEqual(splitAmounts('Doel bereikt'), [{ text: 'Doel bereikt', amt: false }]);
  assert.deepEqual(splitAmounts(''), []);
  // The texts that reach the screen as plain strings: the server's hint lines (assign mode), the RTA breakdown sub
  // line and the toasts. Every amount in them must come out as an "amt" piece, and no € may stay in a plain piece.
  const amounts = (text: string) => {
    const parts = splitAmounts(text);
    assert.ok(parts.filter((x) => !x.amt).every((x) => !/[€\d]/.test(x.text)), `amount left in plain text: ${text}`);
    return parts.filter((x) => x.amt).map((x) => x.text.replace(/\u00a0/g, ' '));
  };
  assert.deepEqual(amounts('Toegewezen € 200 · besteed € 160,50'), ['€ 200', '€ 160,50']);
  assert.deepEqual(amounts('Toegewezen € 1.200 · ontvangen € 15'), ['€ 1.200', '€ 15']);
  assert.deepEqual(amounts('Nog € 1.250,00 tot doel'), ['€ 1.250,00']);
  assert.deepEqual(amounts('€ 40 te veel uitgegeven'), ['€ 40']);
  assert.deepEqual(amounts(`waarvan startsaldo €${nb}6.937,34`), ['€ 6.937,34']);
  assert.deepEqual(amounts(`waarvan startsaldo €${nb}-12,00`), ['€ -12,00']);
  assert.deepEqual(amounts(`€${nb}25,00 toegewezen aan Boodschappen`), ['€ 25,00']);
  assert.deepEqual(amounts(`€${nb}26,20 van Boodschappen naar Uit eten`), ['€ 26,20']);
  assert.deepEqual(amounts(`Het bedrag is gewijzigd van €${nb}74,80 naar €${nb}80,00`), ['€ 74,80', '€ 80,00']);
});

test('monthSubtitle, monthTitle, groupSummary, coverSources', () => {
  assert.equal(monthSubtitle({ month: '2026-11', currentMonth: '2026-11', ageOfMoneyDays: 57 }, '2026-11-18'), 'Nog 12 dagen · Leeftijd van je geld 57 dagen');
  assert.equal(monthSubtitle({ month: '2026-11', currentMonth: '2026-11', ageOfMoneyDays: null }, '2026-11-30'), 'Laatste dag');
  assert.equal(monthSubtitle({ month: '2026-10', currentMonth: '2026-11', ageOfMoneyDays: null }, '2026-11-18'), 'Afgesloten maand');
  assert.equal(monthTitle('2026-11'), 'November');
  const paid = row({ id: 1, assignedCents: 100, activityCents: -100 });
  assert.equal(groupSummary([paid, row({ id: 2, assignedCents: 50 })]), '1 van 2 betaald');
  assert.equal(groupSummary([paid, row({ id: 3, assignedCents: 50, activityCents: -80 })]), '1 overbesteed');
  const g = [group(1, [row({ id: 1, assignedCents: 13765 }), row({ id: 2, assignedCents: 6000 }), row({ id: 3, assignedCents: 12000, activityCents: -14620 }), row({ id: 4, hidden: true, assignedCents: 99999 })])];
  assert.deepEqual(coverSources(g, 3, 2620).map((s) => [s.row.id, s.afterCents]), [[1, 11145], [2, 3380]], 'most room first, hidden and the anchor left out');
});

// ---------- views ----------

function sample(): BudgetMonthResponse {
  const huur = row({ id: 1, name: 'Huur', assignedCents: 120000, activityCents: -120000, state: 'funded', target: target({ amountCents: 120000 }), progress: progress({ requiredCents: 120000, pct: 1 }) });
  const bood = row({ id: 2, name: 'Boodschappen', assignedCents: 40000, activityCents: -46000, state: 'overspent' });
  const uit = row({ id: 3, name: 'Uit eten', carryCents: 6000, state: 'underfunded', target: target({ behavior: 'refill', amountCents: 15000 }), progress: progress({ requiredCents: 15000, underfundedCents: 9000, pct: 0.4 }) });
  const vak = row({ id: 4, name: 'Vakantie', assignedCents: 30000, state: 'funded', target: target({ amountCents: 20000 }), progress: progress({ requiredCents: 20000, overfundedCents: 10000, pct: 1 }) });
  const oud = row({ id: 5, name: 'Oud', hidden: true, carryCents: 2500 });
  const snz = row({ id: 6, name: 'Sport', state: 'zero', target: target({ amountCents: 3000 }), progress: progress({ requiredCents: 3000, snoozed: true }) });
  return month([group(10, [huur, bood]), group(20, [uit, vak, snz]), group(30, [oud], 'Verborgen spul')]);
}

test('matchesView / viewCounts count visible categories only', () => {
  const m = sample();
  // Grafiet & Papier: the segmented control shows "Nog nodig n" and "Overbesteed n" side by side (budget.html),
  // so the Nog nodig view counts target shortfalls only; an overspent category is counted once, under Overbesteed.
  // (Before the redesign overspending also counted as "Nog nodig": underfunded was 2 here.)
  assert.deepEqual(viewCounts(m.groups), { all: 5, underfunded: 1, overspent: 1, available: 2, overfunded: 1, snoozed: 1 });
  const bood = findRow(m, 2);
  assert.ok(bood);
  assert.equal(matchesView(bood, 'overspent'), true);
  assert.equal(matchesView(bood, 'underfunded'), false, 'overspending has its own segment');
  assert.equal(categoryNeed(bood), 6000, 'it still needs money (auto-assign "Nog nodig" covers it)');
  assert.equal(matchesView(bood, 'available'), false);
});

test('visibleGroups drops hidden categories and empty groups in filtered views', () => {
  const m = sample();
  const all = visibleGroups(m.groups, 'all');
  assert.deepEqual(all.map((g) => g.group.id), [10, 20], 'a group with only hidden categories is not shown');
  assert.deepEqual(all[1].rows.map((r) => r.id), [3, 4, 6]);
  const over = visibleGroups(m.groups, 'overspent');
  assert.deepEqual(over.map((g) => [g.group.id, g.rows.map((r) => r.id)]), [[10, [2]]]);
  assert.deepEqual(visibleGroups(m.groups, 'snoozed').map((g) => g.rows.map((r) => r.id)), [[6]]);
  assert.deepEqual(hiddenRows(m.groups).map((r) => r.id), [5]);
  const empty = month([group(1, [])]);
  assert.deepEqual(visibleGroups(empty.groups, 'all'), [], 'a group without categories is not shown');
});

test('groupNeed, flatRows, findRow, groupOf', () => {
  const m = sample();
  assert.equal(groupNeed(m.groups[0]), 6000);
  assert.equal(groupNeed(m.groups[1]), 9000);
  assert.deepEqual(flatRows(m.groups).map((r) => r.id), [1, 2, 3, 4, 6]);
  assert.deepEqual(flatRows(m.groups, true).map((r) => r.id), [1, 2, 3, 4, 6, 5]);
  assert.equal(findRow(m, 4)?.name, 'Vakantie');
  assert.equal(findRow(m, 99), null);
  assert.equal(findRow(undefined, 1), null);
  assert.equal(findRow(m, null), null);
  assert.equal(groupOf(m, 3)?.id, 20);
  assert.equal(groupOf(m, 99), null);
});

test('nextNeedId walks forward to the next category in need and wraps', () => {
  const rows = flatRows(sample().groups);
  assert.equal(nextNeedId(rows, null), 2);
  assert.equal(nextNeedId(rows, 2), 3);
  assert.equal(nextNeedId(rows, 3), 2, 'wraps around');
  assert.equal(nextNeedId(rows, 4), 2);
  assert.equal(nextNeedId([], null), null);
  assert.equal(nextNeedId([row({ id: 1, availableCents: 5 })], null), null);
  assert.equal(nextNeedId([row({ id: 1, availableCents: -5 })], 1), null, 'never returns the current row');
});

test('futureShortfall finds the first future month with a negative Klaar om toe te wijzen', () => {
  assert.equal(futureShortfall({ future: [] }), null);
  assert.equal(futureShortfall({ future: [{ month: '2027-01', assignedCents: 100, readyToAssignCents: 0 }] }), null);
  assert.deepEqual(
    futureShortfall({ future: [{ month: '2027-01', assignedCents: 100, readyToAssignCents: 0 }, { month: '2027-02', assignedCents: 100, readyToAssignCents: -4000 }] }),
    { month: '2027-02', assignedCents: 100, readyToAssignCents: -4000 },
  );
});

// ---------- optimistic update ----------

test('applyAssignedLocally moves RTA, totals and Available by the difference', () => {
  const m = sample();
  const next = applyAssignedLocally(m, 2, 46000); // cover Boodschappen' overspending of € 60
  assert.equal(next.readyToAssignCents, m.readyToAssignCents - 6000);
  assert.equal(next.rta.assignedCents, m.rta.assignedCents + 6000);
  assert.equal(next.totals.assignedCents, m.totals.assignedCents + 6000);
  assert.equal(next.totals.availableCents, m.totals.availableCents + 6000);
  const bood = findRow(next, 2);
  assert.ok(bood);
  assert.equal(bood.assignedCents, 46000);
  assert.equal(bood.availableCents, 0);
  assert.equal(bood.cashOverspentCents, 0);
  assert.equal(bood.state, 'zero');
  assert.equal(next.groups[0].assignedCents, m.groups[0].assignedCents + 6000);
  assert.equal(next.groups[0].availableCents, m.groups[0].availableCents + 6000);
  assert.equal(next.groups[1], m.groups[1], 'untouched groups keep their identity');
  assert.equal(next.underfundedTotalCents, 9000);
  assert.equal(findRow(m, 2)?.assignedCents, 40000, 'the input is not mutated');
  assert.equal(applyAssignedLocally(m, 2, 40000), m, 'no change returns the same object');
  assert.equal(applyAssignedLocally(m, 999, 1), m, 'unknown category');
});

test('applyAssignedLocally recomputes the target shortfall both ways', () => {
  const m = sample();
  // Uit eten: refill to € 150 with € 60 carry → € 90 short.
  const part = applyAssignedLocally(m, 3, 4000);
  const uit = findRow(part, 3);
  assert.ok(uit?.progress);
  assert.equal(uit.progress.underfundedCents, 5000);
  assert.equal(uit.state, 'underfunded');
  const full = findRow(applyAssignedLocally(m, 3, 9000), 3);
  assert.equal(full?.progress?.underfundedCents, 0);
  assert.equal(full?.state, 'funded');
  assert.equal(full?.progress?.pct, 1);
  // Vakantie: set aside € 200, € 300 assigned (€ 100 over). Lowering to € 150 leaves € 50 short.
  const vak = findRow(applyAssignedLocally(m, 4, 15000), 4);
  assert.equal(vak?.progress?.underfundedCents, 5000);
  assert.equal(vak?.progress?.overfundedCents, 0);
  assert.equal(vak?.state, 'underfunded');
  // Snoozed targets stay at zero need.
  const snz = findRow(applyAssignedLocally(m, 6, -500), 6);
  assert.equal(snz?.progress?.underfundedCents, 0);
  assert.equal(snz?.state, 'overspent');
});

// ---------- targets ----------

test('describeTarget mirrors the server label', () => {
  assert.equal(describeTarget({ type: 'need', cadence: 'monthly', behavior: 'set_aside', amountCents: 6200, day: 27 }).replace(/\s/g, ' '), '€ 62 per maand op de 27e');
  assert.equal(describeTarget({ type: 'need', cadence: 'monthly', behavior: 'refill', amountCents: 15000, day: null }).replace(/\s/g, ' '), 'Aanvullen tot € 150 per maand');
  assert.equal(describeTarget({ type: 'need', cadence: 'weekly', behavior: 'refill', amountCents: 12500, day: 6 }).replace(/\s/g, ' '), 'Aanvullen tot € 125 per week op zaterdag');
  assert.equal(describeTarget({ type: 'need', cadence: 'yearly', amountCents: 60000, dueDate: '2027-12-31', repeat: true }).replace(/\s/g, ' '), '€ 600 per jaar, uiterlijk december');
  assert.equal(describeTarget({ type: 'need', cadence: 'yearly', amountCents: 60000, dueDate: '2027-12-31', repeat: false }).replace(/\s/g, ' '), '€ 600 uiterlijk december 2027');
  assert.equal(describeTarget({ type: 'need', cadence: 'custom', everyN: 3, amountCents: 30000, dueDate: '2027-03-15', repeat: true }).replace(/\s/g, ' '), '€ 300 elke 3 maanden, uiterlijk maart');
  assert.equal(describeTarget({ type: 'need', cadence: 'custom', everyN: 24, amountCents: 30000, dueDate: '2028-03-15', repeat: true }).replace(/\s/g, ' '), '€ 300 elke 2 jaar, uiterlijk maart');
  assert.equal(describeTarget({ type: 'need', cadence: 'custom', everyN: 1, amountCents: 30000, dueDate: '2027-03-15', repeat: true }).replace(/\s/g, ' '), '€ 300 per maand, uiterlijk de 15e');
  assert.equal(describeTarget({ type: 'balance', amountCents: 500000, dueDate: '2027-06-30' }).replace(/\s/g, ' '), 'Saldo € 5.000 voor juni 2027');
  assert.equal(describeTarget({ type: 'balance', amountCents: 25050 }).replace(/\s/g, ' '), 'Saldo € 250,50');
  assert.equal(describeTarget({ type: 'need', amountCents: 0 }), 'Vul een bedrag in');
});

test('targetError validates the target form', () => {
  assert.equal(targetError({ type: 'need', cadence: 'monthly', amountCents: 1000 }), null);
  assert.match(targetError({ type: 'need', cadence: 'monthly', amountCents: 0 }) ?? '', /bedrag/);
  assert.match(targetError({ type: 'need', cadence: 'yearly', amountCents: 1000 }) ?? '', /datum/);
  assert.match(targetError({ type: 'need', cadence: 'yearly', amountCents: 1000, dueDate: '2027-02-30' }) ?? '', /geldige datum/);
  assert.equal(targetError({ type: 'need', cadence: 'yearly', amountCents: 1000, dueDate: '2027-02-28' }), null);
  assert.match(targetError({ type: 'need', cadence: 'custom', everyN: 0, amountCents: 1000, dueDate: '2027-02-28' }) ?? '', /hoe vaak/);
  assert.equal(targetError({ type: 'need', cadence: 'custom', everyN: 6, amountCents: 1000, dueDate: '2027-02-28' }), null);
  assert.match(targetError({ type: 'need', cadence: 'weekly', amountCents: 1000, day: null }) ?? '', /dag van de week/);
  assert.equal(targetError({ type: 'need', cadence: 'weekly', amountCents: 1000, day: 0 }), null);
  assert.match(targetError({ type: 'need', cadence: 'monthly', amountCents: 1000, day: 32 }) ?? '', /1 tot 31/);
  assert.equal(targetError({ type: 'balance', amountCents: 1000 }), null);
  assert.match(targetError({ type: 'balance', amountCents: 1000, dueDate: 'morgen' }) ?? '', /geldige datum/);
});

// ---------- months + history ----------

test('startMonthOptions and neighbourMonth', () => {
  const opts = startMonthOptions('2026-12-02', 3);
  assert.deepEqual(opts, ['2027-01', '2026-12', '2026-11', '2026-10', '2026-09']);
  const months = ['2026-11', '2026-12', '2027-01'];
  assert.equal(neighbourMonth(months, '2026-12', -1), '2026-11');
  assert.equal(neighbourMonth(months, '2026-12', 1), '2027-01');
  assert.equal(neighbourMonth(months, '2026-11', -1), null);
  assert.equal(neighbourMonth(months, '2027-01', 1), null);
  assert.equal(neighbourMonth([], '2026-12', 1), '2027-01');
});

test('moveKindLabel and moveIsAssign', () => {
  assert.equal(moveKindLabel('assign'), 'Toegewezen');
  assert.equal(moveKindLabel('move'), 'Verplaatst');
  assert.equal(moveKindLabel('auto:underfunded'), 'Automatisch: Nog nodig');
  assert.equal(moveKindLabel('auto:whatever'), 'Automatisch: whatever');
  assert.equal(moveKindLabel('import'), 'Geïmporteerd');
  assert.equal(moveKindLabel('iets'), 'iets');
  assert.equal(moveIsAssign('move'), false);
  assert.equal(moveIsAssign('assign'), true);
});

// ---------- review fixes ----------

test('evalAssignInput: committing the untouched prefill never changes Assigned (negative amounts did double)', () => {
  for (const c of [-1, -3000, -12550, 0, 3000, 12550, -100]) assert.equal(evalAssignInput(centsToEdit(c), c), c, String(c));
  assert.equal(evalAssignInput(' -30 ', -3000), -3000, 'whitespace around the prefill');
  assert.equal(evalAssignInput('', -3000), 0, 'empty clears');
  assert.equal(evalAssignInput('+25', -3000), -500, 'a leading + still adds (YNAB)');
  assert.equal(evalAssignInput('-50', -3000), -8000, 'a typed leading - still subtracts (the preview shows it)');
  assert.equal(evalAssignInput('0-50', -3000), -5000, '0-50 sets a negative amount');
  assert.equal(evalAssignInput('abc', -3000), null);
});

test('amountPreview: a subtraction from the current amount is always shown; the prefill shows nothing', () => {
  assert.deepEqual(amountPreview('-30', -3000), { cents: -3000, invalid: false, showResult: false }, 'untouched prefill');
  assert.deepEqual(amountPreview('-50', -3000), { cents: -8000, invalid: false, showResult: true }, 'relative minus shows = € -80');
  assert.deepEqual(amountPreview('-50', 1000), { cents: -4000, invalid: false, showResult: true });
  assert.deepEqual(amountPreview('-50', null), { cents: -5000, invalid: false, showResult: false }, 'no current amount: an absolute negative');
  assert.deepEqual(amountPreview('+25', 1000), { cents: 3500, invalid: false, showResult: true });
  assert.deepEqual(amountPreview('300+25', null), { cents: 32500, invalid: false, showResult: true });
  assert.deepEqual(amountPreview('-300+25', null), { cents: -27500, invalid: false, showResult: true });
  assert.deepEqual(amountPreview('250', 1000), { cents: 25000, invalid: false, showResult: false });
  assert.deepEqual(amountPreview('  ', 1000), { cents: null, invalid: false, showResult: false });
  assert.deepEqual(amountPreview('12a', 1000), { cents: null, invalid: true, showResult: false });
});

test('undoBody: a toast names its own group; toolbar undo does not', () => {
  assert.deepEqual(undoBody('2026-12', 'g-1'), { month: '2026-12', groupId: 'g-1' });
  assert.deepEqual(undoBody('2026-12'), { month: '2026-12' });
  assert.deepEqual(undoBody(null, null), { month: null });
});

test('DESK_MEDIA_QUERY: the table + inspector layout only starts where both fit', () => {
  assert.ok(DESK_MIN_WIDTH >= 1275, 'sidebar + padding + table + gap + inspector need ~1275px');
  assert.equal(DESK_MEDIA_QUERY, `(min-width: ${DESK_MIN_WIDTH}px)`);
});

test('isBeforeStart and landingMonth: a budget that starts next month opens on its start month', () => {
  assert.equal(isBeforeStart({ month: '2026-12', startMonth: '2027-01' }), true);
  assert.equal(isBeforeStart({ month: '2027-01', startMonth: '2027-01' }), false);
  assert.equal(isBeforeStart({ month: '2027-02', startMonth: '2027-01' }), false);
  assert.equal(isBeforeStart({ month: '2026-12', startMonth: '2027-01', beforeStart: false }), false, 'the server flag wins');
  assert.equal(landingMonth({}, { month: '2026-12', startMonth: '2027-01' }), '2027-01');
  assert.equal(landingMonth({ view: 'underfunded' }, { month: '2026-12', startMonth: '2027-01' }), '2027-01');
  assert.equal(landingMonth({ month: '2026-12' }, { month: '2026-12', startMonth: '2027-01' }), null, 'an explicit month stays');
  assert.equal(landingMonth({ month: 'garbage' }, { month: '2026-12', startMonth: '2027-01' }), '2027-01');
  assert.equal(landingMonth({}, { month: '2026-12', startMonth: '2026-11' }), null);
  assert.equal(landingMonth({}, { month: '2026-12', startMonth: '2026-12' }), null);
});

test('strategyAllowed: reset_available is refused in future months only (same rule as the server)', () => {
  const at = (mo: string) => ({ month: mo, currentMonth: '2026-12' });
  assert.equal(strategyAllowed('reset_available', at('2027-01')), false, 'future: the server answers 400');
  assert.equal(strategyAllowed('reset_available', at('2026-12')), true);
  assert.equal(strategyAllowed('reset_available', at('2026-11')), true, 'an unlocked past month allows it');
  for (const s of STRATEGIES.filter((x) => x !== 'reset_available')) assert.equal(strategyAllowed(s, at('2027-01')), true, s);
});

test('rtaBreakdownRows: Saldocorrecties only when non-zero, lines add up, and no negative zero', () => {
  const base = month([], { readyToAssignCents: 0, rta: { leftoverCents: 0, incomeCents: 0, startingBalanceCents: 0, cashOverspentPrevCents: 0, assignedCents: 0, assignedInFutureCents: 0 } });
  const rows = rtaBreakdownRows(base);
  assert.equal(rows.find((r) => r.key === 'adjustment'), undefined);
  for (const r of rows) assert.ok(!Object.is(r.cents, -0), `${r.label} is -0`);
  assert.equal(rows.find((r) => r.key === 'assigned')?.label, 'Toegewezen in dec');

  const m = month([], {
    readyToAssignCents: 112000,
    rta: { leftoverCents: 50000, incomeCents: 250000, startingBalanceCents: 0, adjustmentCents: -8000, cashOverspentPrevCents: 2000, assignedCents: 150000, assignedInFutureCents: 28000 },
  });
  const lines = rtaBreakdownRows(m);
  const adj = lines.find((r) => r.key === 'adjustment');
  assert.ok(adj);
  assert.equal(adj.label, 'Saldocorrecties');
  assert.equal(adj.cents, -8000);
  assert.equal(lines.findIndex((r) => r.key === 'adjustment'), lines.findIndex((r) => r.key === 'income') + 1, 'right after Inkomsten');
  assert.equal(lines.reduce((s, r) => s + r.cents, 0), m.readyToAssignCents, 'the lines add up to Klaar om toe te wijzen');
  const noAdj = rtaBreakdownRows(month([], { rta: { ...m.rta, adjustmentCents: 0 } }));
  assert.equal(noAdj.find((r) => r.key === 'adjustment'), undefined);
});

test('rtaBreakdownRows: income without a category is named under Inkomsten but not counted', () => {
  const rta = { leftoverCents: 0, incomeCents: 0, startingBalanceCents: 0, cashOverspentPrevCents: 0, assignedCents: 0, assignedInFutureCents: 0 };
  const plain = rtaBreakdownRows(month([], { rta }));
  assert.equal(plain.find((r) => r.key === 'income')?.sub, undefined);
  const uncat = rtaBreakdownRows(month([], { rta: { ...rta, uncategorizedIncomeCents: 312_000 } }));
  const income = uncat.find((r) => r.key === 'income');
  assert.equal(income?.cents, 0, 'still not part of Inkomsten');
  assert.match(income?.sub ?? '', /^nog €\s3\.120,00 zonder categorie, telt mee na indelen$/);
  const both = rtaBreakdownRows(month([], { rta: { ...rta, incomeCents: 5000, startingBalanceCents: 5000, uncategorizedIncomeCents: 1200 } }));
  assert.match(both.find((r) => r.key === 'income')?.sub ?? '', /^waarvan startsaldo €\s50,00 · nog €\s12,00 zonder categorie/);
});

// ---------- Klaar om toe te wijzen after a change (§4 with money assigned ahead) ----------

/** Reference §4 chain without income or overspending after month m: X(k) = X(k-1) - A(k). */
function oracle(x0: number, ahead: number[]): { rta: number[]; inFuture: number } {
  const xs = [x0];
  for (const a of ahead) xs.push(xs[xs.length - 1] - a);
  const d = (i: number) => {
    let run = 0;
    let best = 0;
    for (let j = i; j < ahead.length; j++) { run += ahead[j]; best = Math.max(best, run); }
    return best;
  };
  const rta = xs.map((x, i) => x - Math.min(d(i), Math.max(0, x)));
  return { rta, inFuture: Math.min(d(0), Math.max(0, x0)) };
}

/** A month whose numbers come from the oracle, with one category (plenty available) to change. */
function chainMonth(x0: number, ahead: number[], assigned = 10000): BudgetMonthResponse {
  const o = oracle(x0, ahead);
  const cat = row({ id: 1, carryCents: 1_000_000, assignedCents: assigned });
  return month([group(10, [cat])], {
    readyToAssignCents: o.rta[0],
    rta: { leftoverCents: x0 + assigned, incomeCents: 0, startingBalanceCents: 0, cashOverspentPrevCents: 0, assignedCents: assigned, assignedInFutureCents: o.inFuture },
    future: ahead.map((a, i) => ({ month: addMonths('2026-12', i + 1), assignedCents: a, readyToAssignCents: o.rta[i + 1] })),
  });
}

test('outcomeOfChanges: money assigned ahead keeps this month at 0 and moves the shortfall to the later month', () => {
  // Finding 15: RTA € 0 in December because January (€ 950) and February (€ 12.000) are assigned ahead.
  const m = chainMonth(1076545, [95000, 1200000]);
  assert.equal(m.readyToAssignCents, 0);
  assert.equal(m.future[1].readyToAssignCents, -218455);
  const out = outcomeOfChanges(m, [{ categoryId: 1, toCents: 10000 + 14450 }]);
  assert.equal(out.readyToAssignCents, 0, 'not € -144,50: December stays at € 0');
  assert.deepEqual(out.futureShortfall, { month: '2027-02', readyToAssignCents: -232905, beforeCents: -218455 });
  assert.equal(out.future[1].readyToAssignCents, -232905);
  assert.equal(m.readyToAssignCents - 14450, -14450, 'the old formula (RTA − total) would have said this');

  // Finding 11: X € 200, € 300 assigned in January → RTA € 0, January € 100 short.
  const m2 = chainMonth(20000, [30000]);
  assert.deepEqual([m2.readyToAssignCents, m2.future[0].readyToAssignCents], [0, -10000]);
  const back = outcomeOfChanges(m2, [{ categoryId: 1, toCents: 5000 }]); // 'Te veel terug' returns € 50
  assert.equal(back.readyToAssignCents, 0, 'not € 50: the € 50 only shrinks January’s shortfall');
  assert.equal(back.future[0].readyToAssignCents, -5000);
  assert.equal(back.futureShortfall, null, 'January gets better, not worse');
  const more = outcomeOfChanges(m2, [{ categoryId: 1, toCents: 15000 }]); // 'Nog nodig' takes € 50
  assert.equal(more.readyToAssignCents, 0, 'no "Klaar om toe te wijzen negatief" for this month');
  assert.deepEqual(more.futureShortfall, { month: '2027-01', readyToAssignCents: -15000, beforeCents: -10000 });
});

test('outcomeOfChanges matches the §4 formulas for random chains', () => {
  let seed = 7; // mulberry32: deterministic and well mixed
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
  const seen = { zeroBetween: 0, shortfall: 0, cheaper: 0 };
  for (let k = 0; k < 600; k++) {
    const ahead = Array.from({ length: rnd(5) }, () => (rnd(4) === 0 ? -1 : 1) * rnd(60000));
    const x0 = rnd(200000) - 50000;
    const delta = rnd(160000) - 80000;
    const m = chainMonth(x0, ahead, 50000);
    const out = outcomeOfChanges(m, [{ categoryId: 1, toCents: 50000 + delta }]);
    const want = oracle(x0 - delta, ahead);
    const ctx = JSON.stringify({ x0, ahead, delta });
    assert.equal(out.readyToAssignCents, want.rta[0] === 0 ? 0 : want.rta[0], ctx);
    assert.equal(out.assignedInFutureCents, want.inFuture, ctx);
    assert.deepEqual(out.future.map((f) => f.readyToAssignCents), want.rta.slice(1).map((v) => (v === 0 ? 0 : v)), ctx);
    const first = out.future.findIndex((f, i) => f.readyToAssignCents < 0 && f.readyToAssignCents < m.future[i].readyToAssignCents);
    assert.equal(out.futureShortfall?.month ?? null, first < 0 ? null : m.future[first].month, ctx);
    if (m.future.slice(0, -1).some((f) => f.readyToAssignCents === 0)) seen.zeroBetween++;
    if (out.futureShortfall) seen.shortfall++;
    if (delta < 0) seen.cheaper++;
  }
  // The interesting paths were all exercised: X walked back through an RTA of 0, new shortfalls, money back.
  assert.ok(seen.zeroBetween > 20 && seen.shortfall > 20 && seen.cheaper > 100, JSON.stringify(seen));
});

test('outcomeOfChanges: covering this month’s overspending leaves later months alone', () => {
  // Current month: Boodschappen € 60 overspent, RTA € 0 because € 300 is assigned in January.
  const bood = row({ id: 2, assignedCents: 40000, activityCents: -46000, state: 'overspent' });
  const m = month([group(10, [bood])], {
    readyToAssignCents: 0,
    rta: { leftoverCents: 0, incomeCents: 60000, startingBalanceCents: 0, cashOverspentPrevCents: 0, assignedCents: 40000, assignedInFutureCents: 20000 },
    future: [{ month: '2027-01', assignedCents: 30000, readyToAssignCents: -16000 }], // X(jan) = 20000 − 6000 (overspent) − 30000
  });
  const out = outcomeOfChanges(m, [{ categoryId: 2, toCents: 46000 }]);
  assert.equal(out.readyToAssignCents, 0);
  assert.equal(out.future[0].readyToAssignCents, -16000, 'the overspending was deducted in January anyway');
  assert.equal(out.futureShortfall, null);
});

test('applyAssignedLocally uses the §4 formula when money is assigned ahead', () => {
  const m = chainMonth(1076545, [95000, 1200000]);
  const next = applyAssignedLocally(m, 1, 10000 + 14450);
  assert.equal(next.readyToAssignCents, 0, 'the banner must not flip to "te veel toegewezen"');
  assert.equal(next.rta.assignedInFutureCents, 1076545 - 14450);
  assert.equal(next.rta.assignedCents, m.rta.assignedCents + 14450);
  assert.equal(next.future[1].readyToAssignCents, -232905);
  // Without money assigned ahead it is still RTA − delta.
  const plain = sample();
  assert.equal(applyAssignedLocally(plain, 2, 46000).readyToAssignCents, plain.readyToAssignCents - 6000);
});
