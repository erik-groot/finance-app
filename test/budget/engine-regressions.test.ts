// Engine regressions through the database (synthetic data only): months before a future start month are
// read-only (BudgetMonthResponse.beforeStart), the dashboard summary describes the start month, a far first due
// date keeps one first period while the user funds it, and an expired one-off target never claims success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetMonth, budgetSummary } from '../../server/budget/engine.ts';
import type { Db } from '../../server/db/db.ts';
import { monthRange } from '../../shared/dates.ts';
import type { BudgetMonthResponse, TargetInput } from '../../shared/types.ts';
import { TODAY, account, assign, budgetDb, category, group, setStart, setTarget, tx } from './helpers.ts';

function findRow(r: BudgetMonthResponse, id: number) {
  for (const g of r.groups) for (const c of g.categories) if (c.id === id) return c;
  throw new Error(`no row ${id}`);
}

function base() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const inc = group(db, 'Inkomsten', 'income', 0);
  const g = group(db, 'Dagelijks', 'expense', 1);
  const salaris = category(db, inc, 'Salaris');
  const boodschappen = category(db, g, 'Boodschappen');
  return { db, checking, salaris, boodschappen, g };
}

// ---------- start month in the future (findings 9 / 12) ----------

test('a budget that starts next month: the current month is read-only and beforeStart; the start month is editable', () => {
  const { db, checking, boodschappen } = base();
  tx(db, checking, '2026-11-15', 485_305);
  tx(db, checking, '2026-12-01', -9_550, { categoryId: boodschappen });
  setStart(db, '2027-01');

  const dec = budgetMonth(db, '2026-12', TODAY);
  assert.equal(dec.startMonth, '2027-01');
  assert.equal(dec.editable, false);                                           // every write there gets a 400
  assert.equal(dec.beforeStart, true);
  assert.equal(dec.readyToAssignCents, 0);
  assert.equal(findRow(dec, boodschappen).activityCents, 0);
  assert.ok(dec.months.includes('2027-01'));

  const jan = budgetMonth(db, '2027-01', TODAY);
  assert.equal(jan.editable, true);
  assert.equal(jan.beforeStart, false);
  assert.equal(jan.rta.startingBalanceCents, 485_305 - 9_550);                 // balance on 31 December
  assert.equal(jan.readyToAssignCents, 475_755);
  assert.equal(budgetMonth(db, '2027-02', TODAY).editable, true);
});

test('budgetSummary describes max(current month, start month)', () => {
  const { db, checking, boodschappen } = base();
  tx(db, checking, '2026-11-15', 485_305);
  tx(db, checking, '2026-12-01', -9_550, { categoryId: boodschappen });
  setStart(db, '2027-01');
  setTarget(db, boodschappen, { type: 'need', cadence: 'monthly', amountCents: 40_000 });
  assign(db, '2027-02', boodschappen, 10_000);
  const s = budgetSummary(db, TODAY);
  assert.equal(s.started, true);
  assert.equal(s.month, '2027-01');
  assert.equal(s.readyToAssignCents, 475_755 - 10_000);                        // February's assignment is ahead
  assert.equal(s.underfundedTotalCents, 40_000);
  assert.equal(s.nextMonthFundedPct, 10_000 / 40_000);                         // "next" = February

  // A start in the past or now: the summary stays on the current month.
  setStart(db, '2026-11');
  assert.equal(budgetSummary(db, TODAY).month, '2026-12');
  setStart(db, '2026-12');
  const now = budgetSummary(db, TODAY);
  assert.equal(now.month, '2026-12');
  assert.equal(budgetMonth(db, '2026-12', TODAY).editable, true);
  assert.equal(budgetMonth(db, '2026-11', TODAY).beforeStart, true);
});

// ---------- far first due date through the chain (finding 3) ----------

function fundEveryMonth(db: Db, categoryId: number, from: string, to: string): { asked: number[]; states: string[]; pcts: number[] } {
  const asked: number[] = [];
  const states: string[] = [];
  const pcts: number[] = [];
  for (const m of monthRange(from, to)) {
    const today = `${m}-02`;
    const required = findRow(budgetMonth(db, m, today), categoryId).progress!.requiredCents;
    assign(db, m, categoryId, required);
    const row = findRow(budgetMonth(db, m, today), categoryId);
    asked.push(required);
    states.push(row.state);
    pcts.push(row.progress!.pct);
  }
  return { asked, states, pcts };
}

test('far first due date: funding exactly what is asked stays on track through the natural start of the period', () => {
  const cases: Array<{ target: TargetInput; from: string; to: string }> = [
    { target: { type: 'need', cadence: 'custom', everyN: 6, behavior: 'set_aside', amountCents: 190_000, dueDate: '2028-06-30' }, from: '2026-12', to: '2028-06' },
    { target: { type: 'need', cadence: 'yearly', behavior: 'set_aside', amountCents: 120_000, dueDate: '2028-03-31' }, from: '2026-12', to: '2028-03' },
    { target: { type: 'need', cadence: 'yearly', behavior: 'refill', amountCents: 120_000, dueDate: '2028-03-31' }, from: '2026-12', to: '2028-03' },
  ];
  for (const { target, from, to } of cases) {
    const { db, checking, salaris } = base();
    const g = group(db, 'Sparen', 'expense', 2);
    const c = category(db, g, 'Verzekering');
    setStart(db, from);
    tx(db, checking, `${from}-01`, 10_000_000, { categoryId: salaris });
    setTarget(db, c, { ...target, createdMonth: from });
    const { asked, states, pcts } = fundEveryMonth(db, c, from, to);
    const label = `${target.cadence} ${target.behavior}`;
    assert.equal(asked.reduce((a, b) => a + b, 0), target.amountCents, `${label}: asked in total`);
    assert.ok(states.every((s) => s === 'funded'), `${label}: ${states.join(',')}`);
    for (let i = 1; i < pcts.length; i++) assert.ok(pcts[i] >= pcts[i - 1], `${label}: pct dropped at ${i}`);
    assert.equal(pcts[pcts.length - 1], 1);
  }
});

test('yearly target created in January with its first due date in May next year: one 17-month first period, then 12 months', () => {
  const { db, checking, salaris } = base();
  const g = group(db, 'Jaarlijks', 'expense', 2);
  const c = category(db, g, 'Wegenbelasting');
  setStart(db, '2026-01');
  tx(db, checking, '2026-01-01', 10_000_000, { categoryId: salaris });
  setTarget(db, c, { type: 'need', cadence: 'yearly', amountCents: 85_000, dueDate: '2027-05-22', createdMonth: '2026-01' });
  const { asked } = fundEveryMonth(db, c, '2026-01', '2026-11');
  assert.ok(asked.every((a) => a === 5_000), asked.join(','));                // € 850 / 17
  const dec = findRow(budgetMonth(db, '2026-12', TODAY), c).progress!;
  assert.equal(dec.requiredCents, 5_000);                                      // not reset at the natural start (June)
  assert.equal(dec.overallLeftCents, 85_000 - 11 * 5_000);
  assert.equal(dec.dueDate, '2027-05-22');
  const rest = fundEveryMonth(db, c, '2026-12', '2027-05');
  assert.equal([...asked, ...rest.asked].reduce((a, b) => a + b, 0), 85_000);
  // The next period is a normal one: June 2027 .. May 2028.
  const jun = findRow(budgetMonth(db, '2027-06', '2027-06-02'), c).progress!;
  assert.equal(jun.requiredCents, Math.ceil(85_000 / 12));
  assert.equal(jun.dueDate, '2028-05-22');
});

// ---------- one-off target after its due month (finding 10) ----------

test('an unfunded one-off target viewed after its due month is grey, not "Doel gehaald"', () => {
  const { db, checking, salaris } = base();
  const g = group(db, 'Sparen', 'expense', 2);
  const c = category(db, g, 'Laptop');
  setStart(db, '2026-11');
  tx(db, checking, '2026-11-01', 300_000, { categoryId: salaris });
  setTarget(db, c, { type: 'need', cadence: 'custom', everyN: 1, amountCents: 120_000, dueDate: '2026-11-30', repeat: false, createdMonth: '2026-11' });

  const nov = findRow(budgetMonth(db, '2026-11', TODAY), c);
  assert.equal(nov.state, 'underfunded');
  assert.equal(nov.hint, '€ 1.200 nodig voor 30 nov');

  const dec = findRow(budgetMonth(db, '2026-12', TODAY), c);
  assert.equal(dec.state, 'zero');
  assert.equal(dec.hint, 'Einddatum 30 nov verstreken');
  assert.equal(dec.progress!.expired, true);
  assert.equal(dec.progress!.pct, 0);
  assert.equal(dec.progress!.requiredCents, 0);
  assert.equal(budgetMonth(db, '2026-12', TODAY).counts.underfunded, 0);

  // Funded and spent in November: 100 % reached, still not green once nothing is left.
  assign(db, '2026-11', c, 120_000);
  tx(db, checking, '2026-11-25', -120_000, { categoryId: c });
  const spent = findRow(budgetMonth(db, '2026-12', TODAY), c);
  assert.equal(spent.progress!.pct, 1);
  assert.equal(spent.state, 'zero');
  assert.equal(spent.hint, 'Einddatum 30 nov verstreken');
});
