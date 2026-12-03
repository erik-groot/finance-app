// shared/money.ts formatting (UI). Synthetic amounts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents, formatCentsShort, parseEuroInput } from '../../shared/money.ts';

const nb = (s: string) => s.replace(/\s/g, ' '); // Intl uses a no-break space after €

test('formatCents never shows a negative zero (was "Toegewezen in dec € -0,00")', () => {
  assert.equal(nb(formatCents(-0)), '€ 0,00');
  assert.equal(formatCents(-0), formatCents(0));
  assert.equal(nb(formatCents(-0, { compact: true })), '€ 0');
  assert.equal(nb(formatCents(-40, { compact: true })), '€ 0', 'rounds to zero: no sign');
  assert.equal(nb(formatCents(-0, { sign: true })), '€ 0,00', 'no + or - on zero');
  const assigned = 0;
  assert.equal(nb(formatCents(-assigned)), '€ 0,00', 'the breakdown passes -assignedCents');
});

test('formatCents keeps signs, rounding and the + option', () => {
  assert.equal(nb(formatCents(-12345)), '€ -123,45');
  assert.equal(nb(formatCents(12345, { sign: true })), '+€ 123,45');
  assert.equal(nb(formatCents(-1)), '€ -0,01');
  assert.equal(nb(formatCents(-50, { compact: true })), '€ -1', 'half away from zero, like Intl');
  assert.equal(nb(formatCents(150, { compact: true })), '€ 2');
  assert.equal(nb(formatCents(-250, { compact: true })), '€ -3');
  assert.equal(nb(formatCents(40, { compact: true, sign: true })), '€ 0', 'rounds to zero: no +');
  assert.equal(nb(formatCents(123456789)), '€ 1.234.567,89');
});

test('formatCentsShort and parseEuroInput: no negative zero either', () => {
  assert.equal(formatCentsShort(-40), '€0');
  assert.equal(formatCentsShort(-0), '€0');
  assert.equal(formatCentsShort(-35000), '-€350');
  assert.equal(formatCentsShort(120000), '€1,2k');
  assert.ok(Object.is(parseEuroInput('-0'), 0));
  assert.equal(parseEuroInput('-12,5'), -1250);
});
