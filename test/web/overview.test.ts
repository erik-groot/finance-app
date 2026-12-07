// Overzicht logic (web/src/lib/overview.ts): verdicts, the net-worth range series, axis labels, ticks, the pace
// comparison, Binnenkort, attention reasons and account display parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountSummary, Alert, RecurringItem, Transaction } from '../../shared/types.ts';
import { addDays } from '../../shared/dates.ts';
import {
  accountParts, attentionReason, attentionTitle, chartDomain, closeIndices, dayHeading, heroParts, longDate, netWorthVerdict,
  paceCompare, paceDomain, paceReference, parseRange, rangeSeries, recentDays, relativeDays, shareLabel, soonRows, trimLeadingZeros, xTicks,
} from '../../web/src/lib/overview.ts';

const text = (parts: ReturnType<typeof netWorthVerdict>) =>
  parts.map((p) => (typeof p === 'string' ? p : `[${p.sign && p.cents > 0 ? '+' : ''}${p.cents}]`)).join('').replace(/ /g, ' ');

test('dates: long date, day headings, relative days', () => {
  assert.equal(longDate('2026-11-18'), 'Woensdag 18 november');
  assert.equal(longDate('2025-11-18', '2026-01-02'), 'Dinsdag 18 november 2025');
  assert.equal(dayHeading('2026-11-18', '2026-11-18'), 'Vandaag');
  assert.equal(dayHeading('2026-11-17', '2026-11-18'), 'Gisteren');
  assert.equal(dayHeading('2026-11-16', '2026-11-18'), 'Maandag 16 november');
  assert.equal(relativeDays('2026-11-18', '2026-11-18'), 'vandaag');
  assert.equal(relativeDays('2026-11-18', '2026-11-19'), 'morgen');
  assert.equal(relativeDays('2026-11-18', '2026-11-24'), 'over 6 dagen');
  assert.equal(relativeDays('2026-11-18', '2026-12-15'), 'over 4 weken');
  assert.equal(relativeDays('2026-11-18', '2027-05-01'), 'over 5 maanden');
  assert.equal(relativeDays('2026-11-18', '2026-11-17'), 'gisteren');
  assert.equal(relativeDays('2026-11-18', '2026-11-15'), '3 dagen geleden');
});

test('hero number parts: small euro sign and cents', () => {
  assert.deepEqual(heroParts(2_202_831), { cur: '€', main: '22.028', cents: ',31' });
  assert.deepEqual(heroParts(-13_765), { cur: '€', main: '-137', cents: ',65' });
  assert.deepEqual(heroParts(0), { cur: '€', main: '0', cents: ',00' });
});

test('net-worth verdict from data', () => {
  const nw = { change30dCents: 86_023, changeYtdCents: 713_534, firstDataDate: '2025-01-01' };
  assert.equal(text(netWorthVerdict(nw, '2026-11-18')), 'Gegroeid met [+86023] in 30 dagen en [+713534] sinds januari.');
  assert.equal(text(netWorthVerdict({ ...nw, change30dCents: -5_000 }, '2026-11-18')), 'Gedaald met [5000] in 30 dagen, maar [+713534] sinds januari.');
  assert.equal(text(netWorthVerdict({ ...nw, change30dCents: -5_000, changeYtdCents: -9_000 }, '2026-11-18')), 'Gedaald met [5000] in 30 dagen en [-9000] sinds januari.');
  assert.equal(text(netWorthVerdict({ ...nw, change30dCents: 0 }, '2026-11-18')), 'Gelijk gebleven in 30 dagen, [+713534] sinds januari.');
  // January: no separate year-to-date clause.
  assert.equal(text(netWorthVerdict(nw, '2026-01-20')), 'Gegroeid met [+86023] in 30 dagen.');
  // History starts this year: the year-to-date change is not meaningful.
  assert.equal(text(netWorthVerdict({ ...nw, firstDataDate: '2026-03-01' }, '2026-11-18')), 'Gegroeid met [+86023] in 30 dagen.');
  // Less than 30 days of history.
  assert.equal(text(netWorthVerdict({ ...nw, firstDataDate: '2026-11-10' }, '2026-11-18')), 'Bijgehouden sinds 10 november.');
  assert.equal(text(netWorthVerdict({ ...nw, firstDataDate: null }, '2026-11-18')), 'Nog geen saldi om te volgen.');
  // A response from before firstDataDate existed (offline copy right after an update): unknown, not "no data".
  const old = { change30dCents: 86_023, changeYtdCents: 713_534 };
  assert.equal(text(netWorthVerdict(old, '2026-11-18')), 'Gegroeid met [+86023] in 30 dagen en [+713534] sinds januari.');
  assert.equal(text(netWorthVerdict(old, '2026-01-20')), 'Gegroeid met [+86023] in 30 dagen.');
});

function daily(from: string, n: number, f: (i: number) => number = (i) => i * 100) {
  return Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), totalCents: f(i) }));
}

test('range series: daily, weekly closes, month-end closes; the stored range is validated', () => {
  const series = daily('2025-11-19', 365); // … 2026-11-18
  const y = rangeSeries(series, '1J');
  assert.equal(y.step, 'month');
  assert.deepEqual(y.dates.slice(0, 2), ['2025-11-30', '2025-12-31']);
  assert.equal(y.dates.at(-1), '2026-11-18');
  assert.equal(y.dates.length, 13);
  const h = rangeSeries(series, '6M');
  assert.equal(h.step, 'week');
  assert.ok(h.dates.slice(0, -1).every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0));
  assert.equal(h.dates.at(-1), '2026-11-18');
  const m = rangeSeries(series, '1M');
  assert.equal(m.step, 'day');
  assert.equal(m.dates.length, 31);
  assert.equal(rangeSeries(series, '3M').dates.length, 92);
  // A short history falls back to a finer step.
  const short = rangeSeries(daily('2026-10-20', 30), '1J');
  assert.equal(short.step, 'week');
  assert.equal(parseRange('1M'), '1M');
  assert.equal(parseRange('5J'), '1J');
  assert.equal(parseRange(null), '1J');
  assert.deepEqual(closeIndices(['2026-01-30', '2026-01-31', '2026-02-01'], 'month'), [1, 2]);
  assert.deepEqual(trimLeadingZeros([{ totalCents: 0 }, { totalCents: 0 }, { totalCents: 5 }, { totalCents: 0 }]), [{ totalCents: 5 }, { totalCents: 0 }]);
});

test('x labels: month names thinned to the width, always "nu" at the end', () => {
  const series = rangeSeries(daily('2025-11-19', 365), '1J');
  const phone = xTicks(series.dates, 'month', 258);
  // As in the mockup: the first close (end of November, on the left edge) has no label.
  assert.deepEqual(phone.map((t) => t.label), ['dec', 'mrt', 'jun', 'sep', 'nu']);
  // A 390px phone leaves ~247px of plot next to the tick labels: the last month label still fits before 'nu'.
  assert.deepEqual(xTicks(series.dates, 'month', 247).map((t) => t.label), ['dec', 'mrt', 'jun', 'sep', 'nu']);
  const desk = xTicks(series.dates, 'month', 488);
  assert.equal(desk.at(-1)!.label, 'nu');
  assert.ok(desk.length >= 10);
  assert.equal(desk[0].label, 'dec');
  // Labels never closer than the gap.
  for (const ticks of [phone, desk]) {
    for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i].i > ticks[i - 1].i);
  }
  const days = xTicks(daily('2026-10-19', 31).map((p) => p.date), 'day', 258);
  assert.equal(days.at(-1)!.label, 'nu');
  assert.match(days[0].label, /^\d+ okt$/);
  // Long histories: years at the turn of the year.
  const long = Array.from({ length: 40 }, (_, i) => `${2023 + Math.floor((i + 7) / 12)}-${String(((i + 7) % 12) + 1).padStart(2, '0')}-28`);
  assert.deepEqual(xTicks(long, 'month', 300).map((t) => t.label), ['2024', '2025', '2026', 'nu']);
});

test('chart ticks: 2…max nice ticks inside the data range', () => {
  assert.deepEqual(chartDomain([1_431_000, 2_202_831], 2).ticks, [1_500_000, 2_000_000]);
  assert.deepEqual(chartDomain([1_431_000, 2_202_831], 3).ticks, [1_500_000, 1_750_000, 2_000_000]);
  const pace = chartDomain([130_000, 270_000], 3);
  assert.deepEqual(pace.ticks, [150_000, 200_000, 250_000]);
  const flat = chartDomain([500, 500], 2);
  assert.ok(flat.min < 500 && flat.max > 500);
  assert.ok(chartDomain([0, 0], 2).ticks.length <= 2);
});

test('pace comparison on the same day of the previous month', () => {
  const cur = [100, 200, 300];
  const prev = Array.from({ length: 30 }, (_, i) => (i + 1) * 90);
  assert.deepEqual(paceCompare(cur, prev, 3), { cur: 300, prev: 270, prevDay: 3, diff: 30 });
  assert.deepEqual(paceCompare(cur, prev, 2), { cur: 200, prev: 180, prevDay: 2, diff: 20 });
  // The 31st compares with the last day of a 30-day month.
  const long = Array.from({ length: 31 }, () => 1000);
  assert.equal(paceCompare(long, prev, 31)!.prevDay, 30);
  assert.equal(paceCompare(cur, null, 3), null);
  assert.equal(paceCompare([], prev, 1), null);
});

test('pace chart: no gridline below zero, and the previous month on the current month\'s day axis', () => {
  // A month without spending (and no previous month): a flat zero series must not get a negative label.
  for (const max of [2, 3]) {
    const flat = paceDomain([0], max);
    assert.ok(flat.ticks.every((t) => t >= 0), `ticks ${flat.ticks.join(',')}`);
    assert.ok(flat.min < 0 && flat.max > 0); // the line itself keeps room around it
    assert.ok(paceDomain([0, 0, 0], max).ticks.every((t) => t >= 0));
  }
  assert.deepEqual(paceDomain([130_000, 270_000], 3).ticks, [150_000, 200_000, 250_000]);
  assert.deepEqual(paceDomain([0, 40_000, 90_000], 2).ticks, chartDomain([0, 40_000, 90_000], 2).ticks);

  // February (28 days) under March (31): held at its total, so day 30 compares with the figure paceCompare quotes.
  const feb = Array.from({ length: 28 }, (_, i) => (i + 1) * 100);
  const march = Array.from({ length: 30 }, (_, i) => (i + 1) * 110);
  const ref = paceReference(feb, 31);
  assert.equal(ref.length, 31);
  assert.equal(ref[27], 2_800);
  assert.equal(ref[29], paceCompare(march, feb, 30)!.prev);
  assert.equal(ref[30], 2_800);
  // January (31 days) under February: day by day, and the last day of February holds all of January.
  const jan = Array.from({ length: 31 }, (_, i) => (i + 1) * 100);
  const janRef = paceReference(jan, 28);
  assert.deepEqual(janRef.slice(0, 27), jan.slice(0, 27));
  assert.equal(janRef[27], 3_100);
  const feb28 = Array.from({ length: 28 }, (_, i) => (i + 1) * 90);
  assert.deepEqual(paceCompare(feb28, jan, 28, 28), { cur: 2_520, prev: 3_100, prevDay: 31, diff: -580 });
  assert.equal(janRef[27], paceCompare(feb28, jan, 28, 28)!.prev, 'the dot is the figure the text quotes');
  assert.equal(paceCompare(feb28, jan, 27, 28)!.prevDay, 27, 'other days stay same-day');
  assert.deepEqual(paceReference(null, 30), []);
  assert.deepEqual(paceReference([], 30), []);
});

test('attention: short reasons and a title', () => {
  const a = (id: string, title = ''): Alert => ({ id, level: 'warning', title, message: '' });
  assert.equal(attentionReason(a('card-balance-unknown-3', 'Creditcardsaldo Rabo GoldCard ...9876 geschat')), 'Creditcardsaldo geschat');
  assert.equal(attentionReason(a('uncategorized', '10 transacties zonder categorie')), '10 zonder categorie');
  assert.equal(attentionReason(a('something-new', 'Iets nieuws')), 'Iets nieuws');
  assert.equal(attentionTitle(1), '1 punt vraagt aandacht');
  assert.equal(attentionTitle(2), '2 punten vragen aandacht');
});

test('account parts: the masked number is its own token; other names stay as stored', () => {
  const acc = (o: Partial<AccountSummary>) => ({ name: 'X', type: 'checking' as const, institution: 'Rabobank', iban: null, cardLast4: null, portfolioNumber: null, ...o });
  assert.deepEqual(accountParts(acc({ name: 'Rabobank ...6789', iban: 'NL00RABO0123456789' })), { name: 'Rabobank', meta: 'Betaalrekening', mask: '··6789' });
  assert.deepEqual(accountParts(acc({ name: 'Rabo Spaarrekening ...5264', type: 'savings', iban: 'NL02RABO0300065264' })), { name: 'Rabo Spaarrekening', meta: 'Rabobank', mask: '··5264' });
  assert.deepEqual(accountParts(acc({ name: 'GoldCard', type: 'credit_card', cardLast4: '9876' })), { name: 'GoldCard', meta: 'Creditcard', mask: '··9876' });
  // A name that does not end in the number is never changed.
  assert.equal(accountParts(acc({ name: 'Huishouden 6789', iban: 'NL00RABO0123456789' })).name, 'Huishouden 6789');
  assert.equal(accountParts(acc({ name: 'Contant' , type: 'cash' })).mask, null);
});

test('recent: first five rows per day; totals without transfers, with pending rows', () => {
  const tx = (id: number, date: string, cents: number, o: Partial<Transaction> = {}) => ({ id, bookingDate: date, amountCents: cents, isTransfer: false, status: 'booked', ...o }) as Transaction;
  const days = recentDays([
    tx(1, '2026-11-18', 345_000), tx(2, '2026-11-18', -6_813), tx(3, '2026-11-18', -25_000, { isTransfer: true }),
    tx(4, '2026-11-17', -5_995, { status: 'pending' }), tx(5, '2026-11-17', -1_295), tx(6, '2026-11-16', -100),
  ]);
  assert.deepEqual(days.map((d) => [d.date, d.items.length, d.totalCents]), [['2026-11-18', 3, 338_187], ['2026-11-17', 2, -7_290]]);
});

test('Binnenkort: categories that need money first, then bills in the coming month', () => {
  const bill = (key: string, date: string, cents: number, categoryName: string | null = null): RecurringItem => ({
    key, payee: key, categoryName, cadence: 'monthly', averageCents: cents, currentCents: cents, lastDate: addDays(date, -30), nextExpectedDate: date,
    occurrences: 6, monthlyEquivalentCents: cents, priceChangePct: null,
  });
  const lookup = (name: string | null) => (name === '💧 Water' ? { color: '#06b6d4', availableCents: 2_400 } : { color: null, availableCents: null });
  const rows = soonRows(
    [
      { id: 7, name: '🧾 Gemeentelijke belastingen', color: '#78716c', dueDate: '2027-01-31', needCents: 3_800, label: null },
      { id: 8, name: '🎄 Kerst', color: '#10b981', dueDate: '2026-12-15', needCents: 5_000, label: null },
      { id: 9, name: 'Leeg', color: null, dueDate: null, needCents: 0, label: null },
    ],
    [bill('Water', '2026-11-24', -2_400, '💧 Water'), bill('Salaris', '2026-11-25', 300_000), bill('Oud', '2026-11-01', -500), bill('Ver weg', '2027-02-01', -500)],
    '2026-11-18',
    lookup,
    4,
  );
  assert.deepEqual(rows.map((r) => [r.kind, r.title, r.cents, r.ready]), [
    ['need', '🎄 Kerst', 5_000, false],
    ['need', '🧾 Gemeentelijke belastingen', 3_800, false],
    ['bill', 'Water', 2_400, true],
  ]);
  assert.equal(rows[0].meta, 'Vóór 15 dec · over 4 weken');
  assert.equal(rows[2].meta, '24 nov · over 6 dagen');
  assert.equal(soonRows([], [bill('Eneco', '2026-11-16', -15_367)], '2026-11-18', lookup)[0].meta, 'Verwacht sinds 16 nov');
  assert.equal(soonRows([], [], '2026-11-18', lookup).length, 0);
  // After a price change the expected amount (and the "ready" check) is the current charge, the figure Vaste lasten
  // shows too, not the mean of the old and the new price.
  const repriced = { ...bill('Water', '2026-11-24', -2_400, '💧 Water'), averageCents: -2_600 };
  assert.deepEqual(soonRows([], [repriced], '2026-11-18', lookup).map((r) => [r.cents, r.ready]), [[2_400, true]]);
});

test('share labels', () => {
  assert.equal(shareLabel(1_150_00, 2_081_09), '55%');
  assert.equal(shareLabel(1, 1000), '<1%');
  assert.equal(shareLabel(0, 1000), '0%');
});
