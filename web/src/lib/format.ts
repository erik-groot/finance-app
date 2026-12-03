// Dutch date/number formatting for the UI. Pure (no DOM), so it can be unit tested in Node.
// Dates are plain 'YYYY-MM-DD' strings; we never go through the local time zone for them.

export const WEEKDAYS_SHORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
export const WEEKDAYS_LONG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
export const MONTHS_SHORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
export const MONTHS_LONG = [
  'januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december',
];

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return [y, m, d];
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 'ma 1 dec' (adds the year when it differs from `today`'s year). */
export function fmtDay(date: string, today?: string): string {
  if (!date) return '';
  const [y, m, d] = parts(date);
  const base = `${WEEKDAYS_SHORT[weekdayOf(date)]} ${d} ${MONTHS_SHORT[m - 1]}`;
  if (today && Number(today.slice(0, 4)) !== y) return `${base} ${y}`;
  return base;
}

/** 'Vandaag', 'Gisteren' or 'ma 1 dec'. */
export function fmtDayRelative(date: string, today: string): string {
  if (date === today) return 'Vandaag';
  const [y, m, d] = parts(today);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  if (date === yesterday) return 'Gisteren';
  return fmtDay(date, today);
}

/** 'maandag 1 december 2026' */
export function fmtDateLong(date: string): string {
  if (!date) return '';
  const [y, m, d] = parts(date);
  return `${WEEKDAYS_LONG[weekdayOf(date)]} ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

/** '1 dec 2026' */
export function fmtDateMedium(date: string | null | undefined): string {
  if (!date) return '–';
  const [y, m, d] = parts(date);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

/** 'december 2026' for 'YYYY-MM' (or a full date). */
export function fmtMonth(month: string): string {
  const [y, m] = parts(`${month.slice(0, 7)}-01`);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}

/** 'dec' or "dec '26" */
export function fmtMonthShort(month: string, withYear = false): string {
  const [y, m] = parts(`${month.slice(0, 7)}-01`);
  return withYear ? `${MONTHS_SHORT[m - 1]} '${String(y).slice(2)}` : MONTHS_SHORT[m - 1];
}

/** Ratio (0.234) -> '23%' / '23,4%' in Dutch notation. */
export function fmtPct(ratio: number | null | undefined, digits = 0, sign = false): string {
  if (ratio == null || !Number.isFinite(ratio)) return '–';
  const s = (ratio * 100).toLocaleString('nl-NL', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  return `${sign && ratio > 0 ? '+' : ''}${s}%`;
}

/** Percent value that is already ×100 (e.g. priceChangePct = 5.2). */
export function fmtPctValue(pct: number | null | undefined, digits = 0, sign = false): string {
  if (pct == null || !Number.isFinite(pct)) return '–';
  return fmtPct(pct / 100, digits, sign);
}

export function fmtNumber(n: number, maxDigits = 2): string {
  return n.toLocaleString('nl-NL', { maximumFractionDigits: maxDigits });
}

/** Relative time for ISO timestamps: 'zojuist', '5 min geleden', '3 uur geleden', 'gisteren', '4 dagen geleden', '1 dec 2026'. */
export function fmtRelativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'nooit';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const sec = Math.round((now.getTime() - t) / 1000);
  if (sec < 0) {
    // Future timestamps (e.g. next scheduled sync)
    const ahead = -sec;
    if (ahead < 60) return 'zo meteen';
    if (ahead < 3600) return `over ${Math.round(ahead / 60)} min`;
    if (ahead < 86_400) return `over ${Math.round(ahead / 3600)} uur`;
    return `over ${Math.round(ahead / 86_400)} dagen`;
  }
  if (sec < 45) return 'zojuist';
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} min geleden`;
  if (sec < 86_400) return `${Math.round(sec / 3600)} uur geleden`;
  const days = Math.floor(sec / 86_400);
  if (days === 1) return 'gisteren';
  if (days < 30) return `${days} dagen geleden`;
  return fmtDateMedium(new Date(t).toISOString().slice(0, 10));
}

/** Clock time 'HH:MM' in the browser's zone for an ISO timestamp. */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 'NL91ABNA0417164300' -> 'NL91 ABNA 0417 1643 00' */
export function fmtIban(iban: string | null | undefined): string {
  if (!iban) return '';
  return iban.replace(/\s+/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}

/** '1 transactie' / '3 transacties' */
export function plural(n: number, singular: string, pluralForm: string): string {
  return `${n.toLocaleString('nl-NL')} ${n === 1 ? singular : pluralForm}`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${fmtNumber(n / 1024, 0)} kB`;
  return `${fmtNumber(n / (1024 * 1024), 1)} MB`;
}

/** 'x dagen oud' label for stale data; null when fresh enough to not mention. */
export function staleLabel(days: number | null | undefined, threshold = 3): string | null {
  if (days == null || days < threshold) return null;
  if (days === 1) return '1 dag oud';
  return `${days} dagen oud`;
}

/** Parse a Dutch or English decimal ("1.234,5678", "12.5", "-3") into a number; null when invalid. */
export function parseDecimalInput(input: string): number | null {
  let s = input.trim().replace(/[€\s]/g, '');
  if (!s) return null;
  const neg = s.startsWith('-');
  s = s.replace(/^[+-]/, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // "1.234" with thousand separators
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Cents as an editable Dutch string without currency sign: 123456 -> '1234,56'. */
export function centsToInput(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}
