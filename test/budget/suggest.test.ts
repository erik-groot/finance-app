// Target suggestions (docs/BUDGET.md §11). TODAY = 2026-12-02: the last 6 complete months are 2026-06..2026-11,
// the last 12 are 2025-12..2026-11.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueDayFromName, suggestTargets } from '../../server/budget/suggest.ts';
import { TODAY, account, assign, budgetDb, category, group, setTarget, tx } from './helpers.ts';

const LAST6 = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];

test('dueDayFromName reads a day of the month between brackets', () => {
  assert.equal(dueDayFromName('Netflix (27e)'), 27);
  assert.equal(dueDayFromName('📺Netflix (27e)'), 27);
  assert.equal(dueDayFromName('Huur (1ste)'), 1);
  assert.equal(dueDayFromName('Zorgverzekering ( 3 )'), 3);
  assert.equal(dueDayFromName('Spotify (8E)'), 8);
  assert.equal(dueDayFromName('Netflix'), null);
  assert.equal(dueDayFromName('Kleding (32e)'), null);
  assert.equal(dueDayFromName('Auto (2027)'), null);
});

function scenario() {
  const db = budgetDb();
  const checking = account(db, { name: 'Betaal' });
  const savings = account(db, { name: 'Spaar', type: 'savings' });
  const invest = account(db, { name: 'Beleggen', type: 'investment' });
  const inc = group(db, 'Inkomsten', 'income', 0);
  const subs = group(db, 'Abonnementen', 'expense', 1);
  const daily = group(db, 'Dagelijks', 'expense', 2);
  const yearly = group(db, '🎁 Jaarlijks', 'expense', 3);
  const pots = group(db, '🐷 Spaarpotjes', 'expense', 4);
  const ids = {
    salaris: category(db, inc, 'Salaris'),
    netflix: category(db, subs, '📺Netflix (27e)', { sortOrder: 0 }),
    spotify: category(db, subs, 'Spotify', { sortOrder: 1 }),
    sport: category(db, subs, 'Sportschool', { sortOrder: 2 }),
    boodschappen: category(db, daily, '🛒Boodschappen', { sortOrder: 0 }),
    kleding: category(db, daily, 'Kleding', { sortOrder: 1 }),
    oud: category(db, daily, 'Oud', { sortOrder: 2, hidden: true }),
    leeg: category(db, daily, 'Leeg', { sortOrder: 3 }),
    eenmalig: category(db, daily, 'Eenmalig', { sortOrder: 4 }),
    autoverz: category(db, yearly, 'Autoverzekering', { sortOrder: 0 }),
    cadeaus: category(db, yearly, 'Cadeaus', { sortOrder: 1 }),
    vakantie: category(db, pots, '✈️Vakantie'),
  };
  return { db, checking, savings, invest, ...ids };
}

test('monthly suggestions: median assigned (with a due day from the name), else average spent', () => {
  const s = scenario();
  const { db, checking, savings, invest } = s;
  for (const m of LAST6) assign(db, m, s.netflix, 1_299);
  assign(db, '2026-05', s.netflix, 99_999);                   // outside the 6-month window

  // Spotify: assigned in 4 of 6 months -> median of [0, 0, 1000, 1000, 1000, 1200] = 1000.
  assign(db, '2026-08', s.spotify, 1_000);
  assign(db, '2026-09', s.spotify, 1_000);
  assign(db, '2026-10', s.spotify, 1_000);
  assign(db, '2026-11', s.spotify, 1_200);

  // Sportschool: assigned once (median 0) -> falls back to the average spent since the first month with data.
  assign(db, '2026-10', s.sport, 3_000);
  tx(db, checking, '2026-10-05', -2_999, { categoryId: s.sport });
  tx(db, checking, '2026-11-05', -2_999, { categoryId: s.sport });

  // Boodschappen: spending only, from September; a refund nets out; noise that must not count.
  tx(db, checking, '2026-09-10', -40_000, { categoryId: s.boodschappen });
  tx(db, checking, '2026-10-10', -42_000, { categoryId: s.boodschappen });
  tx(db, checking, '2026-10-20', 2_000, { categoryId: s.boodschappen });
  tx(db, checking, '2026-11-10', -41_050, { categoryId: s.boodschappen });
  tx(db, checking, '2026-11-11', -9_999, { categoryId: s.boodschappen, status: 'pending' });
  tx(db, checking, '2026-12-01', -9_999, { categoryId: s.boodschappen });                     // current month
  tx(db, invest, '2026-11-12', -9_999, { categoryId: s.boodschappen });                       // tracking account
  tx(db, checking, '2026-11-13', -9_999, { categoryId: s.boodschappen, transferAccountId: savings }); // own transfer

  // Kleding: only a refund -> no suggestion.
  tx(db, checking, '2026-11-02', 3_000, { categoryId: s.kleding });
  // Hidden, and with a target: no suggestion either.
  for (const m of LAST6) assign(db, m, s.oud, 5_000);
  for (const m of LAST6) assign(db, m, s.eenmalig, 5_000);
  setTarget(db, s.eenmalig, { type: 'need', amountCents: 5_000 });
  // Income: never.
  tx(db, checking, '2026-11-25', 300_000, { categoryId: s.salaris });

  const out = suggestTargets(db, TODAY);
  const by = new Map(out.map((x) => [x.categoryId, x]));
  assert.deepEqual(out.map((x) => x.categoryName), ['📺Netflix (27e)', 'Spotify', 'Sportschool', '🛒Boodschappen'], 'display order');

  assert.deepEqual(by.get(s.netflix), {
    categoryId: s.netflix,
    categoryName: '📺Netflix (27e)',
    suggested: { type: 'need', cadence: 'monthly', behavior: 'set_aside', amountCents: 1_300, day: 27, everyN: 1, dueDate: null, repeat: true },
    reason: 'Mediaan € 12,99 per maand toegewezen (laatste 6 maanden); vervaldag 27e uit de naam',
  });
  assert.equal(by.get(s.spotify)!.suggested.amountCents, 1_000);
  assert.equal(by.get(s.spotify)!.suggested.day, null);
  assert.equal(by.get(s.sport)!.suggested.amountCents, 3_000);
  assert.match(by.get(s.sport)!.reason, /^Gemiddeld € 29,99 per maand uitgegeven \(laatste 2 maanden\)$/);
  // (40000 + 40000 + 41050) / 3 = 40350 -> € 404 (rounded up to whole euros).
  assert.equal(by.get(s.boodschappen)!.suggested.amountCents, 40_400);
  assert.match(by.get(s.boodschappen)!.reason, /laatste 3 maanden/);
});

test('yearly suggestions for a "Jaarlijks" group: total spent, due on the next date of the largest outflow', () => {
  const s = scenario();
  const { db, checking } = s;
  tx(db, checking, '2026-07-15', -60_000, { categoryId: s.autoverz });
  tx(db, checking, '2026-02-10', -5_000, { categoryId: s.autoverz });
  tx(db, checking, '2025-11-15', -99_999, { categoryId: s.autoverz });                        // older than 12 months
  // Cadeaus: nothing spent, only assigned; most in December 2025.
  assign(db, '2025-12', s.cadeaus, 20_000);
  for (const m of ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', ...LAST6]) assign(db, m, s.cadeaus, 5_000);
  // Spaarpotjes never get a suggestion.
  for (const m of LAST6) assign(db, m, s.vakantie, 10_000);

  const out = suggestTargets(db, TODAY);
  const by = new Map(out.map((x) => [x.categoryId, x]));
  assert.equal(by.has(s.vakantie), false);
  assert.deepEqual(by.get(s.autoverz)!.suggested, {
    type: 'need', cadence: 'yearly', behavior: 'set_aside', amountCents: 65_000, day: null, everyN: 12, dueDate: '2027-07-15', repeat: true,
  });
  assert.equal(by.get(s.autoverz)!.reason, '€ 650 uitgegeven in de laatste 12 maanden; de grootste uitgave was in juli');
  assert.deepEqual(by.get(s.cadeaus)!.suggested, {
    type: 'need', cadence: 'yearly', behavior: 'set_aside', amountCents: 75_000, day: null, everyN: 12, dueDate: '2026-12-31', repeat: true,
  });
  assert.match(by.get(s.cadeaus)!.reason, /toegewezen in de laatste 12 maanden; het meeste in december/);
});

test('yearly due date: today counts as the next occurrence; amounts round up to whole euros', () => {
  const s = scenario();
  tx(s.db, s.checking, '2025-12-02', -12_345, { categoryId: s.autoverz });
  const [sug] = suggestTargets(s.db, TODAY).filter((x) => x.categoryId === s.autoverz);
  assert.equal(sug.suggested.dueDate, '2026-12-02');
  assert.equal(sug.suggested.amountCents, 12_400);
});

test('no categories, or nothing to base a suggestion on, gives an empty list', () => {
  const s = scenario();
  assert.deepEqual(suggestTargets(s.db, TODAY), []);
  assert.deepEqual(suggestTargets(budgetDb(), TODAY), []);
});
