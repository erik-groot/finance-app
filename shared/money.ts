// Money formatting for the UI (nl-NL, EUR). Amounts are integer cents.

const eur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const eurCompact = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

/** Rounds half away from zero (like Intl's default) and turns -0 into 0, so nothing ever shows as "€ -0". */
function displayValue(cents: number, compact: boolean): number {
  const euros = cents / 100;
  const v = compact ? Math.sign(euros) * Math.round(Math.abs(euros)) : Math.round(cents) / 100;
  return v === 0 ? 0 : v;
}

export function formatCents(cents: number, opts: { compact?: boolean; sign?: boolean } = {}): string {
  const value = displayValue(cents, !!opts.compact);
  const s = opts.compact ? eurCompact.format(value) : eur.format(value);
  if (opts.sign && value > 0) return `+${s}`;
  return s;
}

/** Short axis label: €1,2k / €-350 / €2,4 mln */
export function formatCentsShort(cents: number): string {
  const v = cents / 100;
  const abs = Math.abs(v);
  const nf = (n: number, d: number) => n.toLocaleString('nl-NL', { maximumFractionDigits: d, minimumFractionDigits: 0 });
  const sign = v < 0 && Math.round(abs) > 0 ? '-' : ''; // no "-€0" for amounts that round to zero
  if (abs >= 1_000_000) return `${sign}€${nf(abs / 1_000_000, 1)} mln`;
  if (abs >= 10_000) return `${sign}€${nf(abs / 1000, 0)}k`;
  if (abs >= 1000) return `${sign}€${nf(abs / 1000, 1)}k`;
  return `${sign}€${nf(abs, 0)}`;
}

/** Parse user input like "1.234,56", "-12,5", "12.50" into cents. Returns null when invalid. */
export function parseEuroInput(input: string): number | null {
  let s = input.trim().replace(/[€\s]/g, '');
  if (!s) return null;
  const neg = s.startsWith('-');
  s = s.replace(/^[+-]/, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return neg && cents !== 0 ? -cents : cents;
}
