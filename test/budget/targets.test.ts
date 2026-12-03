import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryNeed, envelopeHint, envelopeState, evaluateTarget, formatEuro, targetLabel, targetMet, targetPeriod, weekdayDates,
  type TargetContext,
} from '../../server/budget/targets.ts';
import { monthRange } from '../../shared/dates.ts';
import type { Target } from '../../shared/types.ts';

function target(p: Partial<Target> & { amountCents: number }): Target {
  return {
    categoryId: 1, type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', day: null, dueDate: null, repeat: true,
    createdMonth: '2026-12', ...p,
  };
}

/** Context for month m with optional per-month history of assigned amounts and carries. */
function ctx(o: {
  month: string; currentMonth?: string; carry?: number; assigned?: number; activity?: number; snoozed?: boolean;
  history?: Record<string, { assigned?: number; carry?: number }>;
}): TargetContext {
  const carry = o.carry ?? 0;
  const assigned = o.assigned ?? 0;
  const activity = o.activity ?? 0;
  const h = o.history ?? {};
  return {
    month: o.month,
    currentMonth: o.currentMonth ?? '2026-12',
    carry, assigned, activity,
    available: carry + assigned + activity,
    snoozed: o.snoozed,
    assignedBetween: (from, to) => (from > to ? 0 : monthRange(from, to).reduce((s, m) => s + (h[m]?.assigned ?? 0), 0)),
    carryIn: (m) => h[m]?.carry ?? 0,
  };
}

// ---------- formatting and labels ----------

test('formatEuro: nl-NL, no decimals for whole euros', () => {
  assert.equal(formatEuro(6_200), '€ 62');
  assert.equal(formatEuro(500_000), '€ 5.000');
  assert.equal(formatEuro(25_715), '€ 257,15');
  assert.equal(formatEuro(5), '€ 0,05');
  assert.equal(formatEuro(0), '€ 0');
  assert.equal(formatEuro(-4_000), '€ -40');
  assert.equal(formatEuro(-25_715), '€ -257,15');
  assert.equal(formatEuro(123_456_789), '€ 1.234.567,89');
});

test('targetLabel: Dutch summaries for every target kind', () => {
  assert.equal(targetLabel(target({ amountCents: 6_200, day: 27 })), '€ 62 per maand op de 27e');
  assert.equal(targetLabel(target({ amountCents: 6_200 })), '€ 62 per maand');
  assert.equal(targetLabel(target({ amountCents: 15_000, behavior: 'refill' })), 'Aanvullen tot € 150 per maand');
  assert.equal(targetLabel(target({ amountCents: 12_500, cadence: 'weekly', day: 6 })), '€ 125 per week op zaterdag');
  assert.equal(targetLabel(target({ amountCents: 12_500, cadence: 'weekly', day: 0, behavior: 'refill' })), 'Aanvullen tot € 125 per week op zondag');
  assert.equal(targetLabel(target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2026-12-31' })), '€ 600 per jaar, uiterlijk december');
  assert.equal(targetLabel(target({ amountCents: 30_000, cadence: 'custom', everyN: 6, dueDate: '2027-06-30' })), '€ 300 elke 6 maanden, uiterlijk juni');
  assert.equal(targetLabel(target({ amountCents: 30_000, cadence: 'custom', everyN: 24, dueDate: '2028-03-01' })), '€ 300 elke 2 jaar, uiterlijk maart');
  assert.equal(targetLabel(target({ amountCents: 4_500, cadence: 'custom', everyN: 1, dueDate: '2027-01-15' })), '€ 45 per maand, uiterlijk de 15e');
  assert.equal(targetLabel(target({ amountCents: 180_000, cadence: 'custom', dueDate: '2027-06-30', repeat: false })), '€ 1.800 uiterlijk juni 2027');
  assert.equal(targetLabel(target({ type: 'balance', cadence: null, behavior: null, amountCents: 500_000 })), 'Saldo € 5.000');
  assert.equal(targetLabel(target({ type: 'balance', cadence: null, behavior: null, amountCents: 500_000, dueDate: '2027-06-01' })), 'Saldo € 5.000 voor juni 2027');
  // The progress carries the same label.
  assert.equal(evaluateTarget(target({ amountCents: 6_200, day: 27 }), ctx({ month: '2026-12' })).label, '€ 62 per maand op de 27e');
});

// ---------- monthly ----------

test('monthly refill: carry counts now, not in a future month; spending does not change the target', () => {
  const t = target({ amountCents: 40_000, behavior: 'refill' });
  let p = evaluateTarget(t, ctx({ month: '2026-12', carry: 6_000 }));
  assert.equal(p.requiredCents, 40_000);
  assert.equal(p.underfundedCents, 34_000);
  assert.equal(p.overallLeftCents, null);
  assert.equal(p.dueDate, '2026-12-31');
  p = evaluateTarget(t, ctx({ month: '2026-12', carry: 6_000, assigned: 34_000 }));
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.pct, 1);
  // Spending 450: target still met, but the category needs 50 to cover the overspending.
  p = evaluateTarget(t, ctx({ month: '2026-12', carry: 6_000, assigned: 34_000, activity: -45_000 }));
  assert.equal(p.underfundedCents, 0);
  assert.equal(categoryNeed(p, -5_000), 5_000);
  assert.equal(envelopeState(-5_000, p), 'overspent');
  // January viewed from December ignores the 30 carry; in January itself it counts.
  assert.equal(evaluateTarget(t, ctx({ month: '2027-01', carry: 3_000 })).underfundedCents, 40_000);
  assert.equal(evaluateTarget(t, ctx({ month: '2027-01', currentMonth: '2027-01', carry: 3_000 })).underfundedCents, 37_000);
  // Overfunded: refill with carry 150 and 400 assigned is 150 too much.
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', carry: 15_000, assigned: 40_000 })).overfundedCents, 15_000);
});

test('monthly set aside: always asks the full amount; carry is ignored', () => {
  const t = target({ amountCents: 10_000 });
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', carry: 25_000 })).underfundedCents, 10_000);
  const p = evaluateTarget(t, ctx({ month: '2026-12', carry: 25_000, assigned: 10_000 }));
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.overfundedCents, 0);
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', assigned: 16_000 })).overfundedCents, 6_000);
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', assigned: 2_500 })).pct, 0.25);
});

test('monthly due day: clamped to the month length; no day = end of month', () => {
  const t = target({ amountCents: 1_000, day: 31 });
  assert.equal(evaluateTarget(t, ctx({ month: '2027-02' })).dueDate, '2027-02-28');
  assert.equal(evaluateTarget(t, ctx({ month: '2028-02' })).dueDate, '2028-02-29');
  assert.equal(evaluateTarget(target({ amountCents: 1_000, day: 27 }), ctx({ month: '2026-12' })).dueDate, '2026-12-27');
  assert.equal(evaluateTarget(target({ amountCents: 1_000 }), ctx({ month: '2026-11' })).dueDate, '2026-11-30');
});

// ---------- weekly ----------

test('weekly: amount × number of weekdays in the month, refill and set aside', () => {
  assert.deepEqual(weekdayDates('2026-12', 5), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
  assert.equal(weekdayDates('2027-01', 5).length, 5);
  assert.deepEqual(weekdayDates('2026-12', 6), ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26']);
  assert.deepEqual(weekdayDates('2026-11', 0), ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']);

  const refill = target({ amountCents: 10_000, cadence: 'weekly', day: 5, behavior: 'refill' });
  let p = evaluateTarget(refill, ctx({ month: '2026-12', assigned: 25_000 }));
  assert.equal(p.requiredCents, 40_000);
  assert.equal(p.underfundedCents, 15_000);
  assert.equal(p.dueDate, '2026-12-18');                                       // the first week not yet funded
  assert.equal(evaluateTarget(refill, ctx({ month: '2027-01', currentMonth: '2027-01' })).requiredCents, 50_000);
  p = evaluateTarget(refill, ctx({ month: '2026-12', carry: 8_000 }));
  assert.equal(p.underfundedCents, 32_000);                                    // refill counts the carry

  const setAside = target({ amountCents: 10_000, cadence: 'weekly', day: 5 });
  assert.equal(evaluateTarget(setAside, ctx({ month: '2026-12', carry: 8_000 })).underfundedCents, 40_000);
  assert.equal(evaluateTarget(setAside, ctx({ month: '2026-12', carry: 8_000, assigned: 12_000 })).underfundedCents, 28_000);
  assert.equal(evaluateTarget(setAside, ctx({ month: '2026-12', assigned: 40_000 })).dueDate, '2026-12-04');
});

// ---------- yearly / custom ----------

test('yearly set aside: $600 → 50 a month; later months spread what is left over the remaining months', () => {
  const t = target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2027-11-30', createdMonth: '2026-12' });
  let p = evaluateTarget(t, ctx({ month: '2026-12' }));
  assert.equal(p.requiredCents, 5_000);
  assert.equal(p.underfundedCents, 5_000);
  assert.equal(p.overallLeftCents, 60_000);
  assert.equal(p.dueDate, '2027-11-30');
  assert.deepEqual(targetPeriod(t, '2027-03'), { start: '2026-12', dueMonth: '2027-11', dueDate: '2027-11-30' });
  const history = { '2026-12': { assigned: 5_000 }, '2027-01': { assigned: 5_000 }, '2027-02': { assigned: 0 } };
  p = evaluateTarget(t, ctx({ month: '2027-03', currentMonth: '2027-03', history }));
  assert.equal(p.requiredCents, 5_556);                                        // ceil(500 / 9)
  assert.equal(p.overallLeftCents, 50_000);
  // Spending in the period does not reduce progress.
  const spent = evaluateTarget(t, ctx({ month: '2027-03', currentMonth: '2027-03', history, activity: -30_000 }));
  assert.equal(spent.requiredCents, 5_556);
  p = evaluateTarget(t, ctx({ month: '2027-03', currentMonth: '2027-03', history, assigned: 5_556 }));
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.overallLeftCents, 50_000 - 5_556);
  assert.equal(p.pct, (10_000 + 5_556) / 60_000);
  // The next period starts after November 2027.
  assert.deepEqual(targetPeriod(t, '2027-12'), { start: '2027-12', dueMonth: '2028-11', dueDate: '2028-11-30' });
  assert.equal(evaluateTarget(t, ctx({ month: '2027-12', currentMonth: '2027-12', history })).requiredCents, 5_000);
});

test('yearly overfunding: this month\'s assignment above this month\'s need (refill: or the period total above the target)', () => {
  const t = target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2027-11-30', createdMonth: '2026-12' });
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', assigned: 5_000 })).overfundedCents, 0);
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', assigned: 10_000 })).overfundedCents, 5_000);
  const all = evaluateTarget(t, ctx({ month: '2026-12', assigned: 60_000 }));
  assert.deepEqual([all.underfundedCents, all.overfundedCents, all.overallLeftCents, all.pct], [0, 55_000, 0, 1]);
  // The next month asks nothing: the period is fully funded.
  const jan = evaluateTarget(t, ctx({ month: '2027-01', currentMonth: '2027-01', history: { '2026-12': { assigned: 60_000 } } }));
  assert.deepEqual([jan.requiredCents, jan.underfundedCents, jan.overfundedCents, jan.pct], [0, 0, 0, 1]);
  const refill = target({ amountCents: 60_000, cadence: 'yearly', behavior: 'refill', dueDate: '2027-11-30', createdMonth: '2026-12' });
  assert.equal(evaluateTarget(refill, ctx({ month: '2026-12', carry: 12_000, assigned: 4_000 })).overfundedCents, 0);   // need 40
  assert.equal(evaluateTarget(refill, ctx({ month: '2026-12', carry: 12_000, assigned: 7_000 })).overfundedCents, 3_000);
  assert.equal(evaluateTarget(refill, ctx({ month: '2026-12', carry: 70_000, assigned: 1_000 })).overfundedCents, 11_000);
});

test('rounding up every month lets the last month absorb the remainder', () => {
  const t = target({ amountCents: 10_000, cadence: 'yearly', dueDate: '2027-03-31', createdMonth: '2027-01' });
  const history: Record<string, { assigned: number }> = {};
  const asked: number[] = [];
  for (const m of ['2027-01', '2027-02', '2027-03']) {
    const p = evaluateTarget(t, ctx({ month: m, currentMonth: m, history }));
    asked.push(p.requiredCents);
    history[m] = { assigned: p.requiredCents };
  }
  assert.deepEqual(asked, [3_334, 3_333, 3_333]);
  assert.equal(asked.reduce((a, b) => a + b, 0), 10_000);
});

test('yearly refill counts the available amount at the start of the period', () => {
  const t = target({ amountCents: 120_000, cadence: 'yearly', behavior: 'refill', dueDate: '2027-11-30', createdMonth: '2026-12' });
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', carry: 30_000 })).requiredCents, 7_500);
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12' })).requiredCents, 10_000);
  const history = { '2026-12': { assigned: 7_500, carry: 30_000 }, '2027-01': { assigned: 7_500, carry: 37_500 } };
  const p = evaluateTarget(t, ctx({ month: '2027-02', currentMonth: '2027-02', carry: 45_000, history }));
  assert.equal(p.requiredCents, 7_500);                                        // (1200 - 300 - 150) / 10
  // A period starting in the future ignores the (projected) carry.
  const next = evaluateTarget(t, ctx({ month: '2027-12', currentMonth: '2027-02', carry: 50_000 }));
  assert.equal(next.requiredCents, 10_000);
  // Carry above the target is overfunding (refill leftovers can be returned).
  assert.equal(evaluateTarget(t, ctx({ month: '2026-12', carry: 150_000 })).overfundedCents, 30_000);
});

test('custom every 6 months: 300 → 50 a month, a new period after the due month', () => {
  const t = target({ amountCents: 30_000, cadence: 'custom', everyN: 6, dueDate: '2027-06-30', createdMonth: '2027-01' });
  assert.equal(evaluateTarget(t, ctx({ month: '2027-01', currentMonth: '2027-01' })).requiredCents, 5_000);
  assert.deepEqual(targetPeriod(t, '2027-07'), { start: '2027-07', dueMonth: '2027-12', dueDate: '2027-12-30' });
  const history = Object.fromEntries(monthRange('2027-01', '2027-06').map((m) => [m, { assigned: 5_000 }]));
  const p = evaluateTarget(t, ctx({ month: '2027-07', currentMonth: '2027-07', history }));
  assert.equal(p.requiredCents, 5_000);                                        // earlier period does not count
  assert.equal(p.dueDate, '2027-12-30');
  assert.equal(p.overallLeftCents, 30_000);
});

test('one-off custom target: 1.800 by June 2027 → 257,15 from December; nothing after June', () => {
  const t = target({ amountCents: 180_000, cadence: 'custom', everyN: 1, dueDate: '2027-06-30', repeat: false, createdMonth: '2026-12' });
  const dec = evaluateTarget(t, ctx({ month: '2026-12' }));
  assert.equal(dec.requiredCents, 25_715);
  assert.equal(dec.overallLeftCents, 180_000);
  const jan = evaluateTarget(t, ctx({ month: '2027-01', currentMonth: '2027-01', history: { '2026-12': { assigned: 25_715 } } }));
  assert.equal(jan.requiredCents, 25_715);                                     // ceil(1542,85 / 6)
  assert.equal(jan.overallLeftCents, 180_000 - 25_715);
  const jul = evaluateTarget(t, ctx({ month: '2027-07', currentMonth: '2027-07', assigned: 1_000 }));
  // Nothing is asked any more, so the 10 assigned in July is more than needed. Never funded: pct 0, expired.
  assert.deepEqual([jul.requiredCents, jul.underfundedCents, jul.overfundedCents, jul.overallLeftCents, jul.pct], [0, 0, 1_000, 0, 0]);
  assert.equal(jul.expired, true);
  assert.equal(dec.expired, false);
  assert.equal(targetPeriod(t, '2027-07'), null);
  // Fully funded Dec..Jun: pct 1, but still expired (not "met") after June.
  const funded = Object.fromEntries(monthRange('2026-12', '2027-06').map((m, i) => [m, { assigned: i < 6 ? 25_715 : 180_000 - 6 * 25_715 }]));
  const julFunded = evaluateTarget(t, ctx({ month: '2027-07', currentMonth: '2027-07', history: funded }));
  assert.deepEqual([julFunded.requiredCents, julFunded.pct, julFunded.expired, targetMet(julFunded)], [0, 1, true, false]);
});

test('one-off target after its due month: never "Doel gehaald" or green when nothing is left, pct = what was reached', () => {
  const t = target({ amountCents: 120_000, cadence: 'custom', everyN: 1, dueDate: '2026-11-30', repeat: false, createdMonth: '2026-06' });
  // Never funded, viewed in December: grey, no shortfall, no "Doel gehaald".
  const unfunded = evaluateTarget(t, ctx({ month: '2026-12' }));
  assert.deepEqual([unfunded.requiredCents, unfunded.underfundedCents, unfunded.pct, unfunded.expired], [0, 0, 0, true]);
  assert.equal(targetMet(unfunded), false);
  assert.equal(categoryNeed(unfunded, 0), 0);
  assert.equal(envelopeState(0, unfunded), 'zero');
  const hint = envelopeHint({ available: 0, assigned: 0, activity: 0, month: '2026-12', target: t, progress: unfunded });
  assert.equal(hint, 'Einddatum 30 nov verstreken');
  // Half funded: pct 0,5. Money still there: green because of the money, not because of the target.
  const half = evaluateTarget(t, ctx({ month: '2026-12', carry: 60_000, history: { '2026-09': { assigned: 30_000 }, '2026-11': { assigned: 30_000 } } }));
  assert.equal(half.pct, 0.5);
  assert.equal(envelopeState(60_000, half), 'funded');
  assert.equal(envelopeHint({ available: 60_000, assigned: 0, activity: 0, month: '2026-12', target: t, progress: half }), 'Einddatum 30 nov verstreken');
  // Overspent still shows the overspending first.
  assert.equal(envelopeState(-1_000, unfunded), 'overspent');
  assert.equal(envelopeHint({ available: -1_000, assigned: 0, activity: -1_000, month: '2026-12', target: t, progress: unfunded }), '€ 10 te veel uitgegeven');
  // Refill counts the carry at the start of the final period (not in the future).
  const refill = target({ ...t, behavior: 'refill' });
  const r = evaluateTarget(refill, ctx({ month: '2026-12', history: { '2026-06': { carry: 90_000, assigned: 30_000 } } }));
  assert.equal(r.pct, 1);
  assert.equal(r.expired, true);
  // A repeating target is never expired.
  const yearly = target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2026-11-30', createdMonth: '2025-12' });
  assert.equal(evaluateTarget(yearly, ctx({ month: '2026-12' })).expired, false);
});

test('periods: an edited old target starts its period at the natural start; a far first due date starts at creation', () => {
  // Editing the schedule sets createdMonth to the edit month (store.upsertTarget), here the natural start.
  const old = target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2027-11-30', createdMonth: '2026-12' });
  assert.equal(targetPeriod(old, '2026-12')?.start, '2026-12');
  assert.equal(targetPeriod(old, '2027-06')?.start, '2026-12');
  const far = target({ amountCents: 190_000, cadence: 'custom', everyN: 6, dueDate: '2028-06-30', createdMonth: '2026-12' });
  assert.equal(targetPeriod(far, '2026-12')?.start, '2026-12');
  assert.equal(evaluateTarget(far, ctx({ month: '2026-12' })).requiredCents, 10_000);                 // 19 months
  const jan = evaluateTarget(far, ctx({ month: '2027-01', currentMonth: '2027-01', history: { '2026-12': { assigned: 10_000 } } }));
  assert.equal(jan.requiredCents, 10_000);
  // The start does not depend on the month evaluated: it stays at creation past the natural start (2028-01) ...
  for (const m of ['2027-12', '2028-01', '2028-03', '2028-06']) {
    assert.deepEqual(targetPeriod(far, m), { start: '2026-12', dueMonth: '2028-06', dueDate: '2028-06-30' }, m);
  }
  // ... and the next period is a normal one of N months.
  assert.deepEqual(targetPeriod(far, '2028-07'), { start: '2028-07', dueMonth: '2028-12', dueDate: '2028-12-30' });
  // A month before creation starts its own period.
  assert.equal(targetPeriod(far, '2026-10')?.start, '2026-10');
});

/** Walk month by month from creation to the first due date, assigning exactly what each month asks. */
function walkFirstPeriod(t: Target, from: string, to: string): { asked: number[]; pcts: number[] } {
  const history: Record<string, { assigned?: number; carry?: number }> = {};
  const asked: number[] = [];
  const pcts: number[] = [];
  let carry = 0;
  for (const m of monthRange(from, to)) {
    const before = evaluateTarget(t, ctx({ month: m, currentMonth: m, carry, history }));
    asked.push(before.requiredCents);
    history[m] = { assigned: before.requiredCents, carry };
    const after = evaluateTarget(t, ctx({ month: m, currentMonth: m, carry, assigned: before.requiredCents, history }));
    assert.equal(after.underfundedCents, 0, `${m} still underfunded after assigning what it asked`);
    assert.equal(envelopeState(carry + before.requiredCents, after), 'funded', m);
    pcts.push(after.pct);
    carry += before.requiredCents;                                             // nothing is spent before the due date
  }
  return { asked, pcts };
}

test('far first due date: assigning what is asked every month adds up to the target once, and progress never drops', () => {
  const cases: Array<[Target, string, string]> = [
    [target({ amountCents: 190_000, cadence: 'custom', everyN: 6, dueDate: '2028-06-30', createdMonth: '2026-12' }), '2026-12', '2028-06'],
    [target({ amountCents: 120_000, cadence: 'yearly', dueDate: '2028-03-31', createdMonth: '2026-12' }), '2026-12', '2028-03'],
    [target({ amountCents: 120_000, cadence: 'yearly', behavior: 'refill', dueDate: '2028-03-31', createdMonth: '2026-12' }), '2026-12', '2028-03'],
    [target({ amountCents: 85_000, cadence: 'yearly', dueDate: '2027-05-22', createdMonth: '2026-01' }), '2026-01', '2027-05'],
  ];
  for (const [t, from, to] of cases) {
    const { asked, pcts } = walkFirstPeriod(t, from, to);
    assert.equal(asked.reduce((a, b) => a + b, 0), t.amountCents, `${targetLabel(t)}: Σ asked`);
    for (let i = 1; i < pcts.length; i++) assert.ok(pcts[i] >= pcts[i - 1], `${targetLabel(t)}: pct dropped in month ${i}`);
    assert.equal(pcts[pcts.length - 1], 1);
    // No month asks more than an even spread over the whole first period (rounded up).
    const spread = Math.ceil(t.amountCents / asked.length);
    for (const a of asked) assert.ok(a <= spread, `${targetLabel(t)}: asked ${a} > ${spread}`);
  }
});

// ---------- balance ----------

test('balance without a date: progress only, never underfunded, green when there is money', () => {
  const t = target({ type: 'balance', cadence: null, behavior: null, amountCents: 1_000_000 });
  const p = evaluateTarget(t, ctx({ month: '2026-12', carry: 400_000 }));
  assert.equal(p.pct, 0.4);
  assert.equal(p.overallLeftCents, 600_000);
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.requiredCents, 0);
  assert.equal(p.dueDate, null);
  assert.equal(envelopeState(400_000, p), 'funded');
  assert.equal(envelopeHint({ available: 400_000, assigned: 0, activity: 0, month: '2026-12', target: t, progress: p }), 'Nog € 6.000 tot doel');
  const zero = evaluateTarget(t, ctx({ month: '2026-12' }));
  assert.equal(envelopeState(0, zero), 'zero');
  const full = evaluateTarget(t, ctx({ month: '2026-12', carry: 1_100_000 }));
  assert.equal(full.overfundedCents, 100_000);
  assert.equal(envelopeHint({ available: 1_100_000, assigned: 0, activity: 0, month: '2026-12', target: t, progress: full }), 'Doel gehaald');
});

test('balance with a date: the remainder spread over the months left; spending raises the need', () => {
  const t = target({ type: 'balance', cadence: null, behavior: null, amountCents: 1_000_000, dueDate: '2027-06-30' });
  let p = evaluateTarget(t, ctx({ month: '2026-12', carry: 400_000 }));
  assert.equal(p.requiredCents, 85_715);                                       // 6000 / 7
  assert.equal(p.underfundedCents, 85_715);
  assert.equal(p.dueDate, '2027-06-30');
  p = evaluateTarget(t, ctx({ month: '2026-12', carry: 400_000, activity: -50_000 }));
  assert.equal(p.requiredCents, 92_858);                                       // 6500 / 7
  p = evaluateTarget(t, ctx({ month: '2026-12', carry: 400_000, assigned: 85_715 }));
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.overallLeftCents, 1_000_000 - 485_715);
  // After the due month the whole remainder is asked at once.
  p = evaluateTarget(t, ctx({ month: '2027-08', currentMonth: '2027-08', carry: 900_000 }));
  assert.equal(p.requiredCents, 100_000);
});

// ---------- snooze, need, state, hint ----------

test('snooze: no shortfall this month, still part of the month cost; overspending still needs cover', () => {
  const t = target({ amountCents: 30_000, behavior: 'refill' });
  const p = evaluateTarget(t, ctx({ month: '2026-12', carry: 18_000, snoozed: true }));
  assert.equal(p.snoozed, true);
  assert.equal(p.underfundedCents, 0);
  assert.equal(p.requiredCents, 30_000);
  assert.equal(categoryNeed(p, 18_000), 0);
  assert.equal(envelopeState(18_000, p), 'funded');
  assert.equal(envelopeState(0, evaluateTarget(t, ctx({ month: '2026-12', snoozed: true }))), 'zero');
  assert.equal(envelopeHint({ available: 18_000, assigned: 0, activity: 0, month: '2026-12', target: t, progress: p }), 'Deze maand overgeslagen');
  const os = evaluateTarget(t, ctx({ month: '2026-12', activity: -4_000, snoozed: true }));
  assert.equal(categoryNeed(os, -4_000), 4_000);
  // An overspent category needs its overspending covered AND its target funded.
  const set = target({ amountCents: 10_000 });
  assert.equal(categoryNeed(evaluateTarget(set, ctx({ month: '2026-12', activity: -3_000 })), -3_000), 13_000);
});

test('pill state order and hints', () => {
  const monthly = target({ amountCents: 15_000, behavior: 'refill', day: 27 });
  const under = evaluateTarget(monthly, ctx({ month: '2026-12', carry: 6_000 }));
  assert.equal(envelopeState(6_000, under), 'underfunded');
  assert.equal(envelopeHint({ available: 6_000, assigned: 0, activity: 0, month: '2026-12', target: monthly, progress: under }), '€ 90 nodig voor 27 dec');
  const met = evaluateTarget(monthly, ctx({ month: '2026-12', carry: 6_000, assigned: 9_000, activity: -15_000 }));
  assert.equal(envelopeState(0, met), 'funded');                              // target met, all spent
  assert.equal(envelopeHint({ available: 0, assigned: 9_000, activity: -15_000, month: '2026-12', target: monthly, progress: met }), 'Doel gehaald');
  assert.equal(envelopeHint({ available: -4_000, assigned: 0, activity: -4_000, month: '2026-12', target: monthly, progress: under }), '€ 40 te veel uitgegeven');
  const yearly = target({ amountCents: 60_000, cadence: 'yearly', dueDate: '2027-11-30' });
  const yp = evaluateTarget(yearly, ctx({ month: '2026-12' }));
  assert.equal(envelopeHint({ available: 0, assigned: 0, activity: 0, month: '2026-12', target: yearly, progress: yp }), '€ 50 nodig voor 30 nov 2027');
  // No target.
  assert.equal(envelopeState(0, null), 'zero');
  assert.equal(envelopeState(1, null), 'funded');
  assert.equal(envelopeState(-1, null), 'overspent');
  assert.equal(envelopeHint({ available: 4_000, assigned: 20_000, activity: -16_000, month: '2026-12', target: null, progress: null }), 'Toegewezen € 200 · besteed € 160');
  assert.equal(envelopeHint({ available: 2_000, assigned: 0, activity: 2_000, month: '2026-12', target: null, progress: null }), 'Toegewezen € 0 · ontvangen € 20');
  assert.equal(envelopeHint({ available: 3_000, assigned: 0, activity: 0, month: '2026-12', target: null, progress: null }), null);
});
