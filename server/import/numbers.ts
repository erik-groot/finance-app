// Locale-tolerant number parsing for bank exports. Amounts become integer cents using string
// arithmetic only, so "0,29" is exactly 29 cents (no float rounding error).

/** Which character is the decimal separator when a single separator is ambiguous ("1.234" / "1,234"). */
export type DecimalHint = ',' | '.' | 'auto';

export interface DecimalParts {
  negative: boolean;
  /** Integer digits without leading zeros ('0' when the integer part is zero/empty). */
  int: string;
  /** Fraction digits as written (may be empty). */
  frac: string;
}

/** True for empty / whitespace-only cells. */
export function isBlank(s: string | null | undefined): boolean {
  return s == null || s.trim() === '';
}

/**
 * Splits a decimal string like "+1.234,56", "-5,00", "12,5", "1234.56", "€ 1.000", "5,00-" into parts.
 * Returns null for empty or malformed input.
 *
 * Separator rules:
 * - both '.' and ',' present: the last one is the decimal separator, the other groups thousands;
 * - the same separator more than once: thousands grouping (groups after the first must have 3 digits);
 * - a single separator: decimal, except when the hint names the OTHER character as decimal and the
 *   number looks like thousands grouping (1-3 digits, separator, exactly 3 digits). So with hint ','
 *   "1.234" is 1234 while "1234.56" is still 1234.56.
 */
export function parseDecimalParts(input: string, hint: DecimalHint = 'auto'): DecimalParts | null {
  if (input == null) return null;
  let s = String(input)
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(/€/g, '')
    .replace(/^EUR|EUR$/gi, '')
    .replace(/\u2212/g, '-'); // unicode minus
  if (!s) return null;

  let negative = false;
  let signs = 0;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    signs++;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-') || s.startsWith('+')) {
    if (s[0] === '-') negative = true;
    signs++;
    s = s.slice(1);
  }
  if (s.endsWith('-') || s.endsWith('+')) {
    if (s.endsWith('-')) negative = true;
    signs++;
    s = s.slice(0, -1);
  }
  if (signs > 1) return null;
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let decimalSep: '.' | ',' | null = null;
  let groupSep: '.' | ',' | null = null;

  if (lastDot >= 0 && lastComma >= 0) {
    decimalSep = lastDot > lastComma ? '.' : ',';
    groupSep = decimalSep === '.' ? ',' : '.';
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep: '.' | ',' = lastDot >= 0 ? '.' : ',';
    const count = s.split(sep).length - 1;
    if (count > 1) {
      groupSep = sep;
    } else {
      const [a, b] = s.split(sep);
      const looksGrouped = /^[1-9]\d{0,2}$/.test(a) && /^\d{3}$/.test(b);
      const otherIsDecimal = hint !== 'auto' && hint !== sep;
      if (looksGrouped && otherIsDecimal) groupSep = sep;
      else decimalSep = sep;
    }
  }

  let intPart = s;
  let frac = '';
  if (decimalSep) {
    const idx = s.lastIndexOf(decimalSep);
    intPart = s.slice(0, idx);
    frac = s.slice(idx + 1);
    if (!/^\d*$/.test(frac)) return null;
  }
  if (groupSep) {
    if (intPart.includes(groupSep)) {
      const groups = intPart.split(groupSep);
      if (!/^\d{1,3}$/.test(groups[0])) return null;
      for (let i = 1; i < groups.length; i++) if (!/^\d{3}$/.test(groups[i])) return null;
      intPart = groups.join('');
    }
  }
  if (!/^\d*$/.test(intPart)) return null;
  if (intPart === '' && frac === '') return null;
  const int = intPart.replace(/^0+(?=\d)/, '') || '0';
  return { negative, int, frac };
}

/**
 * Parses an amount into integer cents. Extra fraction digits are rounded half away from zero.
 * Returns null for blank or malformed input (callers check isBlank() to tell the two apart).
 */
export function parseCents(input: string, hint: DecimalHint = ','): number | null {
  const p = parseDecimalParts(input, hint);
  if (!p) return null;
  return partsToCents(p);
}

export function partsToCents(p: DecimalParts): number | null {
  const frac2 = (p.frac + '00').slice(0, 2);
  const roundUp = p.frac.length > 2 && p.frac.charCodeAt(2) >= 53 /* '5' */ ? 1 : 0;
  const cents = Number(p.int) * 100 + Number(frac2) + roundUp;
  if (!Number.isSafeInteger(cents)) return null;
  return p.negative && cents !== 0 ? -cents : cents;
}

/** Parses a decimal (exchange rate, quantity, price) into a JS number. Null for blank/malformed input. */
export function parseDecimalNumber(input: string, hint: DecimalHint = ','): number | null {
  const p = parseDecimalParts(input, hint);
  if (!p) return null;
  const n = Number(`${p.int}.${p.frac || '0'}`);
  if (!Number.isFinite(n)) return null;
  return p.negative && n !== 0 ? -n : n;
}

/** Canonical string form ("-1234.5"), stable across formatting differences. Used in dedup keys. */
export function canonicalDecimal(p: DecimalParts): string {
  const frac = p.frac.replace(/0+$/, '');
  const body = frac ? `${p.int}.${frac}` : p.int;
  return p.negative && body !== '0' ? `-${body}` : body;
}
