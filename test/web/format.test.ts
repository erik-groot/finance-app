import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fmtDateLong, fmtDay, fmtDayRelative, fmtIban, fmtMonth, fmtMonthShort, fmtPct, fmtRelativeTime, plural, staleLabel,
} from '../../web/src/lib/format.ts';
import { matchPeriod, periodRange } from '../../web/src/lib/periods.ts';

test('Dutch day labels', () => {
  assert.equal(fmtDay('2026-12-01'), 'di 1 dec');
  assert.equal(fmtDay('2026-11-30'), 'ma 30 nov');
  assert.equal(fmtDay('2025-03-09', '2026-12-01'), 'zo 9 mrt 2025');
  assert.equal(fmtDayRelative('2026-12-01', '2026-12-01'), 'Vandaag');
  assert.equal(fmtDayRelative('2026-11-30', '2026-12-01'), 'Gisteren');
  assert.equal(fmtDayRelative('2026-02-28', '2026-03-01'), 'Gisteren');
  assert.equal(fmtDayRelative('2026-11-29', '2026-12-01'), 'zo 29 nov');
  assert.equal(fmtDateLong('2026-12-01'), 'dinsdag 1 december 2026');
});

test('month labels', () => {
  assert.equal(fmtMonth('2026-12'), 'december 2026');
  assert.equal(fmtMonth('2026-03-15'), 'maart 2026');
  assert.equal(fmtMonthShort('2026-05'), 'mei');
  assert.equal(fmtMonthShort('2026-05', true), "mei '26");
});

test('percent and plural formatting uses Dutch notation', () => {
  assert.equal(fmtPct(0.234), '23%');
  assert.equal(fmtPct(0.234, 1), '23,4%');
  assert.equal(fmtPct(0.05, 0, true), '+5%');
  assert.equal(fmtPct(null), '–');
  assert.equal(plural(1, 'transactie', 'transacties'), '1 transactie');
  assert.equal(plural(1200, 'transactie', 'transacties'), '1.200 transacties');
});

test('relative time', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  assert.equal(fmtRelativeTime('2026-12-01T11:59:50Z', now), 'zojuist');
  assert.equal(fmtRelativeTime('2026-12-01T11:50:00Z', now), '10 min geleden');
  assert.equal(fmtRelativeTime('2026-12-01T09:00:00Z', now), '3 uur geleden');
  assert.equal(fmtRelativeTime('2026-11-30T10:00:00Z', now), 'gisteren');
  assert.equal(fmtRelativeTime('2026-11-25T12:00:00Z', now), '6 dagen geleden');
  assert.equal(fmtRelativeTime('2026-12-01T14:00:00Z', now), 'over 2 uur');
  assert.equal(fmtRelativeTime(null, now), 'nooit');
});

test('IBAN grouping and stale labels', () => {
  assert.equal(fmtIban('NL91ABNA0417164300'), 'NL91 ABNA 0417 1643 00');
  assert.equal(fmtIban('nl02 rabo 0300065264'), 'NL02 RABO 0300 0652 64');
  assert.equal(staleLabel(1), null);
  assert.equal(staleLabel(5), '5 dagen oud');
  assert.equal(staleLabel(null), null);
});

test('period presets are whole months and round-trip through matchPeriod', () => {
  const today = '2026-12-01';
  assert.deepEqual(periodRange('this-month', today), { from: '2026-12-01', to: '2026-12-01' });
  assert.deepEqual(periodRange('last-month', today), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(periodRange('3m', today), { from: '2026-10-01', to: today });
  assert.deepEqual(periodRange('12m', today), { from: '2026-01-01', to: today });
  assert.deepEqual(periodRange('last-year', today), { from: '2025-01-01', to: '2025-12-31' });
  assert.deepEqual(periodRange('all', today), { from: null, to: null });
  assert.equal(matchPeriod('2026-11-01', '2026-11-30', today), 'last-month');
  assert.equal(matchPeriod(undefined, undefined, today), 'all');
  assert.equal(matchPeriod('2026-11-02', '2026-11-30', today), null);
});

test('learnedRuleText: the condition of the rule "Onthoud" would make', async () => {
  const { learnedRuleText } = await import('../../web/src/lib/labels.ts');
  assert.equal(learnedRuleText('counterparty_iban', 'equals', 'NL91ABNA0417164300', 'out'), 'IBAN tegenpartij is NL91 ABNA 0417 1643 00 · alleen afschrijvingen');
  assert.equal(learnedRuleText('merchant_key', 'contains', 'voorbeeld bakker', 'in'), 'Winkel (herkend) bevat voorbeeld bakker · alleen bijschrijvingen');
  assert.equal(learnedRuleText('creditor_id', null, 'NL00ZZZ000000000000', null), 'Incassant-ID is NL00ZZZ000000000000');
  assert.equal(learnedRuleText(null, null, null, null), null);
});
