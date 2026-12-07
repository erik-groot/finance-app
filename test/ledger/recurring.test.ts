import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../server/db/db.ts';
import { currentAmount, detectRecurring, isStable, priceChangePct } from '../../server/ledger/recurring.ts';
import { addDays } from '../../shared/dates.ts';
import { addAccount, addCategory, addTx, testDb } from '../helpers.ts';

const TODAY = '2026-12-01';
const CHECKING_IBAN = 'NL00RABO0123456789';
const SAVINGS_IBAN = 'NL02RABO0300065264';

function setup() {
  const db = testDb();
  const acc = addAccount(db, { name: 'Betaal', iban: CHECKING_IBAN });
  return { db, acc };
}

/** 'YYYY-MM' list of n months ending with `last`. */
function monthsEnding(last: string, n: number): string[] {
  const [y, m] = last.split('-').map(Number);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const t = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

test('monthly subscription by SEPA creditor id: cadence, next date, monthly equivalent, category', () => {
  const { db, acc } = setup();
  const media = addCategory(db, 'Abonnementen');
  for (const m of monthsEnding('2026-11', 12)) {
    addTx(db, { accountId: acc, date: `${m}-15`, cents: -1_299, creditorId: 'NL98ZZZ123456780000', counterpartyName: 'Streaming BV', categoryId: media });
  }
  const items = detectRecurring(db, TODAY);
  assert.equal(items.length, 1);
  const [s] = items;
  assert.deepEqual(s, {
    key: 'NL98ZZZ123456780000',
    payee: 'Streaming BV',
    categoryName: 'Abonnementen',
    cadence: 'monthly',
    averageCents: -1_299,
    currentCents: -1_299,
    lastDate: '2026-11-15',
    nextExpectedDate: '2026-12-15',
    occurrences: 12,
    monthlyEquivalentCents: -1_299,
    priceChangePct: null,
  });
});

test('yearly insurance with only two payments, price increase included', () => {
  const { db, acc } = setup();
  addTx(db, { accountId: acc, date: '2024-12-10', cents: -45_000, creditorId: 'NL55ZZZ300000010000', counterpartyName: 'Verzekeraar NV' });
  addTx(db, { accountId: acc, date: '2025-12-10', cents: -47_000, creditorId: 'NL55ZZZ300000010000', counterpartyName: 'Verzekeraar NV' });
  const [y] = detectRecurring(db, TODAY);
  assert.equal(y.cadence, 'yearly');
  assert.equal(y.occurrences, 2);
  assert.equal(y.nextExpectedDate, '2026-12-10');
  assert.equal(y.monthlyEquivalentCents, Math.round(-47_000 / 12));
  assert.equal(y.priceChangePct, 4.4);
  assert.equal(y.averageCents, -46_000);
  // The charge to expect is the new price, not the mean of the old and the new one.
  assert.equal(y.currentCents, -47_000);
});

test('price increase on a monthly subscription stays visible and sets the monthly equivalent', () => {
  const { db, acc } = setup();
  const months = monthsEnding('2026-11', 11);
  months.forEach((m, i) => {
    addTx(db, { accountId: acc, date: `${m}-02`, cents: i < 8 ? -1_099 : -1_299, merchantKey: 'videodienst', description: 'Videodienst' });
  });
  const [s] = detectRecurring(db, TODAY);
  assert.equal(s.cadence, 'monthly');
  assert.equal(s.key, 'videodienst');
  assert.equal(s.monthlyEquivalentCents, -1_299);
  assert.equal(s.currentCents, -1_299); // a monthly item: the charge is the monthly equivalent
  assert.ok(s.averageCents > -1_299);   // the mean still lags behind the old price
  assert.equal(s.priceChangePct, 18.2);

  // A price change on the very last payment already counts as the new price.
  assert.equal(currentAmount([-1_099, -1_099, -1_099, -1_299]), -1_299);
  assert.equal(priceChangePct([-1_099, -1_099, -1_299]), 18.2);
  assert.equal(priceChangePct([-1_299, -1_099, -1_099]), -15.4); // cheaper
  assert.equal(priceChangePct([-500, -500, -500]), null);
});

test('cancelled subscriptions (no payment for more than two periods) are excluded', () => {
  const { db, acc } = setup();
  for (const m of monthsEnding('2026-08', 9)) {
    addTx(db, { accountId: acc, date: `${m}-20`, cents: -2_999, creditorId: 'NL77ZZZ555555550000', counterpartyName: 'Sportschool' });
  }
  // Still active: last payment within two periods.
  for (const m of monthsEnding('2026-10', 6)) {
    addTx(db, { accountId: acc, date: `${m}-20`, cents: -999, creditorId: 'NL66ZZZ444444440000', counterpartyName: 'Cloudopslag' });
  }
  assert.deepEqual(detectRecurring(db, TODAY).map((i) => i.payee), ['Cloudopslag']);
});

test('irregular grocery shopping is not detected; weekly shopping with varying amounts neither', () => {
  const { db, acc } = setup();
  // Irregular: gaps of 1-6 days, amounts between 8 and 95 euro.
  let d = '2026-06-01';
  for (let i = 0; i < 60; i++) {
    addTx(db, { accountId: acc, date: d, cents: -(800 + ((i * 3_779) % 8_700)), merchantKey: 'albert heijn', description: 'Albert Heijn 1234' });
    d = addDays(d, 1 + ((i * 5) % 6));
  }
  // Weekly market visit, but the amount swings a lot.
  const amounts = [2_500, 9_000, 1_200, 6_500, 3_000, 11_000, 1_800, 7_500, 2_200, 8_800];
  amounts.forEach((a, i) => {
    addTx(db, { accountId: acc, date: addDays('2026-09-05', i * 7), cents: -a, merchantKey: 'markt', description: 'Weekmarkt' });
  });
  assert.deepEqual(detectRecurring(db, TODAY), []);
  assert.equal(isStable(amounts.map((a) => -a)), false);
});

test('weekly and quarterly cadences, salary as income, sorted by monthly equivalent', () => {
  const { db, acc } = setup();
  for (let i = 0; i < 10; i++) {
    addTx(db, { accountId: acc, date: addDays('2026-09-25', i * 7), cents: -5_000, counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Schoonmaker' });
  }
  for (const date of ['2025-12-28', '2026-03-28', '2026-06-28', '2026-09-28']) {
    addTx(db, { accountId: acc, date, cents: -6_000, creditorId: 'NL33ZZZ222222220000', counterpartyName: 'Waterschap' });
  }
  for (const m of monthsEnding('2026-11', 6)) {
    addTx(db, { accountId: acc, date: `${m}-24`, cents: 310_000 + (m === '2026-11' ? 5_000 : 0), counterpartyIban: 'NL20INGB0001234567', counterpartyName: 'Werkgever BV' });
  }
  const items = detectRecurring(db, TODAY);
  assert.deepEqual(items.map((i) => [i.payee, i.cadence, i.monthlyEquivalentCents]), [
    ['Werkgever BV', 'monthly', 315_000],
    ['Schoonmaker', 'weekly', Math.round(-5_000 * 52 / 12)],
    ['Waterschap', 'quarterly', -2_000],
  ]);
  const weekly = items[1];
  assert.equal(weekly.lastDate, '2026-11-27');
  assert.equal(weekly.nextExpectedDate, '2026-12-04');
  assert.equal(items[2].nextExpectedDate, '2026-12-28');
  assert.equal(items[0].averageCents, Math.round((310_000 * 6 + 5_000) / 6));
  // Per charge, not per month: a weekly € 50 and a quarterly € 60.
  assert.deepEqual(items.map((i) => i.currentCents), [315_000, -5_000, -6_000]);
});

test('transfers, own accounts, pending rows and same-day splits are handled', () => {
  const db = testDb();
  const acc = addAccount(db, { iban: CHECKING_IBAN });
  addAccount(db, { type: 'savings', iban: SAVINGS_IBAN });
  for (const m of monthsEnding('2026-11', 6)) {
    // Flagged transfer, and an unflagged one to an own IBAN: neither is a recurring cost.
    addTx(db, { accountId: acc, date: `${m}-25`, cents: -50_000, counterpartyIban: SAVINGS_IBAN, isTransfer: true });
    addTx(db, { accountId: acc, date: `${m}-26`, cents: -10_000, counterpartyIban: SAVINGS_IBAN });
    // Pending rows never count.
    addTx(db, { accountId: acc, date: `${m}-10`, cents: -700, creditorId: 'NL44ZZZ111111110000', status: 'pending' });
    // A bill split in two debits on the same day is one occurrence.
    addTx(db, { accountId: acc, date: `${m}-05`, cents: -6_000, creditorId: 'NL12ZZZ987654320000', counterpartyName: 'Energie BV' });
    addTx(db, { accountId: acc, date: `${m}-05`, cents: -1_500, creditorId: 'NL12ZZZ987654320000', counterpartyName: 'Energie BV' });
  }
  const items = detectRecurring(db, TODAY);
  assert.equal(items.length, 1);
  assert.equal(items[0].payee, 'Energie BV');
  assert.equal(items[0].occurrences, 6);
  assert.equal(items[0].monthlyEquivalentCents, -7_500);

  // Transfer categories are excluded too.
  const own = addCategory(db, 'Overboeking eigen rekening', 'transfer', 'Overboekingen');
  run(db, 'UPDATE transactions SET category_id = ? WHERE creditor_id = ?', own, 'NL12ZZZ987654320000');
  assert.deepEqual(detectRecurring(db, TODAY), []);
});

test('isStable: low coefficient of variation or a dominant fixed amount', () => {
  assert.equal(isStable([-1_000, -1_050, -980, -1_020]), true);
  assert.equal(isStable([-1_000, -1_000, -1_000, -5_000]), true);   // 75% the same amount
  assert.equal(isStable([-1_000, -3_000, -500, -2_000]), false);
  assert.equal(isStable([100, -100]), false);                       // mean 0
});
