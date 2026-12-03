import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalDecimal, parseCents, parseDecimalNumber, parseDecimalParts } from '../../server/import/numbers.ts';

test('parseCents: Dutch bank amounts become exact integer cents', () => {
  const cases: Array<[string, number]> = [
    ['+0,01', 1],
    ['-1.000.000,00', -100_000_000],
    ['1234,5', 123_450],
    ['+1.234,56', 123_456],
    ['-5,00', -500],
    ['12,5', 1250],
    ['0,29', 29], // 0.29 * 100 = 28.999999999999996 with floats
    ['1,10', 110],
    ['1234.56', 123_456], // decimal point with a ',' hint and no grouping pattern
    ['1,234.56', 123_456],
    ['12.345.678', 1_234_567_800],
    ['€ 1.234,56', 123_456],
    ['EUR 10,00', 1000],
    ['5,00-', -500], // trailing sign
    ['(7,50)', -750], // accounting negative
    ['−3,50', -350], // unicode minus
    ['1 234,00', 123_400], // non-breaking space as thousands separator
    ['0', 0],
    [',5', 50],
  ];
  for (const [input, expected] of cases) assert.equal(parseCents(input), expected, input);
});

test('parseCents: blank and malformed input give null', () => {
  for (const input of ['', '   ', 'abc', '1,2,3,4x', '+-5', '1e5', '1.23.4', '12,34,56', '--1', '9007199254740993,00']) {
    assert.equal(parseCents(input), null, JSON.stringify(input));
  }
});

test('parseCents: rounds a third decimal half away from zero', () => {
  assert.equal(parseCents('1,005'), 101);
  assert.equal(parseCents('-1,005'), -101);
  assert.equal(parseCents('1,004'), 100);
  assert.equal(parseCents('0,995'), 100);
});

test('parseCents: negative zero is plain zero', () => {
  assert.ok(Object.is(parseCents('-0,00'), 0));
});

test('parseCents: a lone separator follows the hint only for thousands-like groups', () => {
  assert.equal(parseCents('1.234', ','), 123_400); // Dutch: 1.234 = one thousand two hundred thirty-four
  assert.equal(parseCents('1.234', '.'), 123); // 1.234 -> 1.23
  assert.equal(parseCents('1,234', '.'), 123_400);
  assert.equal(parseCents('12.5', ','), 1250); // not a thousands pattern, so a decimal point
  assert.equal(parseCents('64.25', '.'), 6425);
});

test('parseDecimalNumber: exchange rates, prices and quantities', () => {
  assert.equal(parseDecimalNumber('1,0897'), 1.0897);
  assert.equal(parseDecimalNumber('1,175238'), 1.175238);
  assert.equal(parseDecimalNumber('-64,25'), -64.25);
  assert.equal(parseDecimalNumber('1.000,00'), 1000);
  assert.equal(parseDecimalNumber('101,50'), 101.5);
  assert.equal(parseDecimalNumber('1.0897', '.'), 1.0897);
  assert.equal(parseDecimalNumber(''), null);
  assert.equal(parseDecimalNumber('n.v.t.'), null);
});

test('canonicalDecimal: stable keys regardless of formatting', () => {
  const key = (s: string) => canonicalDecimal(parseDecimalParts(s, ',')!);
  assert.equal(key('10,50'), '10.5');
  assert.equal(key('010,500'), '10.5');
  assert.equal(key('1.000,00'), '1000');
  assert.equal(key('-5'), '-5');
  assert.equal(key('-0,0'), '0');
});
