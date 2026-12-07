// Pure logic for Overzicht (views/Dashboard.tsx): verdict sentences, the net-worth range series and its axis
// labels, chart ticks, the pace comparison, Binnenkort, attention reasons and account display parts.
// No DOM, unit tested in test/web/overview.test.ts.
import type { AccountSummary, Alert, RecurringItem, Transaction } from '../../../shared/types.ts';
import { addDays, daysBetween } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { ACCOUNT_TYPE_LABELS } from './labels.ts';
import { MONTHS_LONG, MONTHS_SHORT, WEEKDAYS_LONG, weekdayOf } from './format.ts';
import { niceStep } from './scale.ts';

// ---------- dates ----------

const dayOf = (date: string) => Number(date.slice(8, 10));
const monthIndex = (date: string) => Number(date.slice(5, 7)) - 1;

/** 'Woensdag 18 november' (adds the year when it is not the year of `today`). */
export function longDate(date: string, today: string = date): string {
  const w = WEEKDAYS_LONG[weekdayOf(date)];
  const base = `${w.charAt(0).toUpperCase()}${w.slice(1)} ${dayOf(date)} ${MONTHS_LONG[monthIndex(date)]}`;
  return date.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${date.slice(0, 4)}`;
}

/** '18 nov' (adds the year when it is not the year of `today`). */
export function shortDate(date: string, today: string = date): string {
  const base = `${dayOf(date)} ${MONTHS_SHORT[monthIndex(date)]}`;
  return date.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${date.slice(0, 4)}`;
}

/** Day section header: 'Vandaag', 'Gisteren', otherwise 'Dinsdag 1 december'. */
export function dayHeading(date: string, today: string): string {
  if (date === today) return 'Vandaag';
  if (date === addDays(today, -1)) return 'Gisteren';
  return longDate(date, today);
}

/** 'vandaag', 'morgen', 'over 6 dagen', 'over 4 weken', 'over 3 maanden', 'gisteren', '3 dagen geleden'. */
export function relativeDays(today: string, date: string): string {
  const n = daysBetween(today, date);
  if (n === 0) return 'vandaag';
  if (n === 1) return 'morgen';
  if (n === -1) return 'gisteren';
  if (n < 0) return `${-n} dagen geleden`;
  if (n < 14) return `over ${n} dagen`;
  if (n <= 84) return `over ${Math.round(n / 7)} weken`;
  return `over ${Math.round(n / 30.4)} maanden`;
}

// ---------- money ----------

/** Hero number parts: '€', '22.028', ',31' (the € and cents render small). */
export function heroParts(cents: number): { cur: string; main: string; cents: string } {
  const s = formatCents(cents).replace(/ /g, ' ');
  const m = /^(€)\s*(.*?)(,\d{2})$/.exec(s);
  if (!m) return { cur: '', main: s, cents: '' };
  return { cur: m[1], main: m[2], cents: m[3] };
}

/** A verdict sentence as text with amounts (rendered bold with class "amt"). */
export type VerdictPart = string | { cents: number; sign?: boolean };

/**
 * Net-worth verdict: 'Gegroeid met +€ 860,23 in 30 dagen en +€ 7.135,34 sinds januari.' Each clause only when the
 * history reaches back far enough; in January the year-to-date clause would repeat the 30-day one and is left out.
 * `firstDataDate` null = no data at all. Undefined = not known: a dashboard response from before the field
 * existed (the service worker's offline copy right after an update); both changes are then shown as they are,
 * instead of claiming there are no balances under a non-zero net worth.
 */
export function netWorthVerdict(nw: { change30dCents: number; changeYtdCents: number; firstDataDate?: string | null }, asOf: string): VerdictPart[] {
  const first = nw.firstDataDate;
  if (first === null) return ['Nog geen saldi om te volgen.'];
  const has30 = first === undefined || first <= addDays(asOf, -30);
  const lastYearEnd = `${Number(asOf.slice(0, 4)) - 1}-12-31`;
  const hasYtd = (first === undefined || first <= lastYearEnd) && asOf.slice(5, 7) !== '01';
  const c = nw.change30dCents;
  const y = nw.changeYtdCents;
  const out: VerdictPart[] = [];
  if (has30) {
    if (c > 0) out.push('Gegroeid met ', { cents: c, sign: true }, ' in 30 dagen');
    else if (c < 0) out.push('Gedaald met ', { cents: -c }, ' in 30 dagen');
    else out.push('Gelijk gebleven in 30 dagen');
  }
  if (hasYtd) {
    if (has30) out.push(c === 0 ? ', ' : Math.sign(c) === Math.sign(y) || y === 0 ? ' en ' : ', maar ');
    out.push({ cents: y, sign: true }, ' sinds januari');
  }
  if (out.length === 0) return first ? [`Bijgehouden sinds ${longDate(first, asOf).replace(/^\S+ /, '')}.`] : [];
  out.push('.');
  return out;
}

// ---------- net-worth range ----------

export type NwRange = '1M' | '3M' | '6M' | '1J' | 'Alles';
export const NW_RANGES: NwRange[] = ['1M', '3M', '6M', '1J', 'Alles'];
export const NW_RANGE_LABELS: Record<NwRange, string> = { '1M': '1 maand', '3M': '3 maanden', '6M': '6 maanden', '1J': '1 jaar', Alles: 'Alles' };
const RANGE_DAYS: Record<Exclude<NwRange, 'Alles'>, number> = { '1M': 30, '3M': 91, '6M': 182, '1J': 365 };

/** The persisted fin.dashRange value, validated (old installs stored '3M' | '6M' | '1J' | 'Alles'). */
export function parseRange(v: unknown): NwRange {
  return typeof v === 'string' && (NW_RANGES as string[]).includes(v) ? (v as NwRange) : '1J';
}

export type Step = 'day' | 'week' | 'month';

/** Indices of month-end (step 'month') or Sunday (step 'week') closes, plus the last point. */
export function closeIndices(dates: string[], step: Exclude<Step, 'day'>): number[] {
  const out: number[] = [];
  const n = dates.length;
  for (let i = 0; i < n - 1; i++) {
    const isClose = step === 'month' ? dates[i + 1].slice(0, 7) !== dates[i].slice(0, 7) : weekdayOf(dates[i]) === 0;
    if (isClose) out.push(i);
  }
  if (n > 0) out.push(n - 1);
  return out;
}

/**
 * Points shown for a range of the daily series (DESIGN §6): 1M/3M daily, 6M weekly closes, 1J month-end closes,
 * always ending at today. When a short history gives fewer than 4 closes, it falls back to a finer step.
 */
export function rangeSeries(series: Array<{ date: string; totalCents: number }>, range: NwRange): { dates: string[]; values: number[]; step: Step } {
  const days = range === 'Alles' ? series.length : RANGE_DAYS[range] + 1;
  const slice = series.slice(Math.max(0, series.length - days));
  const want: Step = range === '1M' || range === '3M' ? 'day' : range === '6M' ? 'week' : 'month';
  const order: Step[] = want === 'month' ? ['month', 'week', 'day'] : want === 'week' ? ['week', 'day'] : ['day'];
  for (const step of order) {
    const idx = step === 'day' ? slice.map((_, i) => i) : closeIndices(slice.map((p) => p.date), step);
    if (idx.length >= 4 || step === 'day') {
      return { dates: idx.map((i) => slice[i].date), values: idx.map((i) => slice[i].totalCents), step };
    }
  }
  return { dates: [], values: [], step: 'day' };
}

/** Leading points before the first data (all zero) are dropped, so 'Alles' starts where the history starts. */
export function trimLeadingZeros<T extends { totalCents: number; assetsCents?: number; liabilitiesCents?: number }>(points: T[]): T[] {
  const first = points.findIndex((p) => p.totalCents !== 0 || (p.assetsCents ?? 0) !== 0 || (p.liabilitiesCents ?? 0) !== 0);
  return first <= 0 ? points : points.slice(first);
}

export interface XTick { i: number; label: string; strong?: boolean }

/**
 * X-axis labels for the net-worth chart at `plotWidth` pixels: month names for weekly/monthly closes (years for
 * long histories), day labels for daily ranges, and 'nu' at the last point. Labels never sit closer than the
 * minimum gap, and none crowds 'nu'.
 */
export function xTicks(dates: string[], step: Step, plotWidth: number): XTick[] {
  const n = dates.length;
  if (n < 2) return [];
  const px = (i: number) => (i / (n - 1)) * plotWidth;
  let candidates: XTick[];
  let gap = 40;
  if (step === 'day' && n <= 40) {
    gap = 52;
    // Like the month closes, the first point (left edge) stays unlabelled: a label there would be start-anchored
    // and crowd its neighbour.
    candidates = dates.flatMap((d, i) => (i > 0 ? [{ i, label: shortDate(d) }] : []));
  } else if (step === 'month' && n > 25) {
    candidates = dates.flatMap((d, i) => (d.slice(5, 7) === '12' && i < n - 1 ? [{ i, label: String(Number(d.slice(0, 4)) + 1) }] : []));
    gap = 44;
  } else if (step === 'month') {
    // Month names fit every ~40px on a wide chart; a phone-width chart shows every third or so. The first close
    // sits on the plot's left edge and stays unlabelled (as in the mockups), so no label is pushed off-centre.
    candidates = dates.slice(0, -1).flatMap((d, i) => (i > 0 ? [{ i, label: MONTHS_SHORT[monthIndex(d)] }] : []));
    gap = plotWidth < 400 ? 52 : 40;
  } else {
    // daily (long) or weekly: the first point of each month
    candidates = dates.flatMap((d, i) => (i > 0 && d.slice(0, 7) !== dates[i - 1].slice(0, 7) ? [{ i, label: MONTHS_SHORT[monthIndex(d)] }] : []));
  }
  const last: XTick = { i: n - 1, label: 'nu' };
  // Thin out: keep every k-th candidate so neighbours are at least `gap` apart, and none within gap of 'nu'.
  const out: XTick[] = [];
  if (candidates.length > 0) {
    const avg = candidates.length > 1 ? (px(candidates[candidates.length - 1].i) - px(candidates[0].i)) / (candidates.length - 1) : gap;
    const k = Math.max(1, Math.ceil(gap / Math.max(1, avg)));
    for (let j = 0; j < candidates.length; j += k) {
      const c = candidates[j];
      if (px(last.i) - px(c.i) < gap * 0.75) break; // 'nu' is short, so a label may sit a little closer to it
      if (out.length > 0 && px(c.i) - px(out[out.length - 1].i) < gap * 0.8) continue;
      out.push(c);
    }
  }
  out.push(last);
  return out;
}

/**
 * Up to `max` ticks strictly inside a padded data range, on a nice step (dashed gridlines with labels on the
 * trailing edge, DESIGN §6). Takes the finest nice step that gives at most `max` ticks (the desktop slab shows
 * € 15.000 · € 17.500 · € 20.000, the phone € 15.000 · € 20.000); when only a single tick fits a coarse step,
 * every other tick of the next finer step is used instead, so a chart shows two labels whenever it can.
 * The range is padded 10% below and 5% above (the line ends near the top, its dot overflows the plot).
 */
export function chartDomain(values: number[], maxTicks: number): { min: number; max: number; ticks: number[] } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === Infinity) { lo = 0; hi = 1; }
  if (hi - lo < 1) {
    const pad = Math.max(Math.abs(hi) * 0.1, 1000);
    lo -= pad;
    hi += pad;
  }
  const span = hi - lo;
  const min = lo - span * 0.1;
  const max = hi + span * 0.05;
  const inside = (step: number) => {
    const out: number[] = [];
    for (let v = Math.ceil(min / step) * step; v < max && out.length <= 50; v += step) {
      if (v > min + span * 0.02 && v < max - span * 0.02) out.push(Math.round(v));
    }
    return out;
  };
  // Nice steps (10, 5, 2.5, 2, 1 × 10^e) from about the span down to a fiftieth of it, largest first.
  const steps: number[] = [];
  const top = Math.floor(Math.log10(niceStep(span)));
  for (let e = top; e >= top - 2; e--) for (const f of [10, 5, 2.5, 2, 1]) steps.push(f * 10 ** e);
  let best: number[] = [];
  for (const step of steps) {
    const t = inside(step);
    if (t.length > Math.max(1, maxTicks)) {
      if (best.length < 2 && maxTicks >= 2) {
        const k = Math.ceil(t.length / maxTicks);
        const thin = t.filter((_, i) => i % k === 0);
        if (thin.length >= 2) best = thin;
      }
      break;
    }
    if (t.length > best.length) best = t;
  }
  return { min, max, ticks: best };
}

// ---------- pace ----------

/**
 * Y domain of the pace chart. Cumulative spending is never negative, so no gridline sits below 0: a month without
 * spending (all zeros) would otherwise get a '€ -10' label from the padding around a flat series.
 */
export function paceDomain(values: number[], maxTicks: number): { min: number; max: number; ticks: number[] } {
  const d = chartDomain(values, maxTicks);
  return { ...d, ticks: d.ticks.filter((t) => t >= 0) };
}

/**
 * The previous month's cumulative spending on the day axis of the current month (`days` long). A shorter previous
 * month is held at its total after its last day: on 30 March the comparison is February's total, the same figure
 * paceCompare gives ('op 28 februari'). A longer one runs day by day, and its last point is its whole total: on
 * 28 February the comparison is all of January ('op 31 januari'), so the days after the 28th are not lost.
 */
export function paceReference(previous: number[] | null, days: number): number[] {
  if (!previous || previous.length === 0) return [];
  const out = previous.slice(0, days);
  while (out.length < days) out.push(previous[previous.length - 1]);
  if (previous.length > days && days > 0) out[days - 1] = previous[previous.length - 1];
  return out;
}

/**
 * Month-to-date spending compared with the previous month on the same day (clamped to its length). On the last
 * day of the current month (`daysInMonth`) a longer previous month is compared in full, as paceReference draws it.
 */
export function paceCompare(current: number[], previous: number[] | null, day: number, daysInMonth?: number): { cur: number; prev: number; prevDay: number; diff: number } | null {
  if (current.length === 0) return null;
  const d = Math.max(1, Math.min(day, current.length));
  const cur = current[d - 1];
  if (!previous || previous.length === 0) return null;
  const prevDay = d === daysInMonth ? previous.length : Math.min(d, previous.length);
  const prev = previous[prevDay - 1];
  return { cur, prev, prevDay, diff: cur - prev };
}

// ---------- attention ----------

/** Short reason for the attention row ('Creditcardsaldo geschat · 10 zonder categorie'). */
export function attentionReason(a: Alert): string {
  const id = a.id;
  if (id === 'uncategorized') {
    const n = /^(\d+)/.exec(a.title)?.[1];
    return n ? `${n} zonder categorie` : 'Zonder categorie';
  }
  if (id.startsWith('card-balance-unknown-')) return 'Creditcardsaldo geschat';
  if (id.startsWith('estimated-')) return 'Saldo geschat';
  if (id.startsWith('stale-card-')) return 'Creditcard niet bijgewerkt';
  if (id.startsWith('stale-investment-')) return 'Beleggingen verouderd';
  if (id === 'sync-error') return 'Synchronisatie mislukt';
  if (id === 'consent-expired') return 'Bankkoppeling verlopen';
  if (id === 'consent-expiring') return 'Bankkoppeling verloopt';
  return a.title;
}

export function attentionTitle(n: number): string {
  return n === 1 ? '1 punt vraagt aandacht' : `${n} punten vragen aandacht`;
}

// ---------- accounts ----------

/** Last four characters of the card number, IBAN or portfolio number (the masked number token), or null. */
export function accountDigits(a: Pick<AccountSummary, 'iban' | 'cardLast4' | 'portfolioNumber'>): string | null {
  const src = (a.cardLast4 || a.iban || a.portfolioNumber || '').replace(/\s+/g, '');
  if (!src) return null;
  return src.slice(-4);
}

/**
 * Display parts of an account row: the name, the masked number as its own muted token ('··6789') and a meta label.
 * An imported name that already ends in the same masked number ('Rabobank ...6789') shows without that suffix,
 * so the number appears once, as the token; any other name is shown exactly as stored.
 */
export function accountParts(a: Pick<AccountSummary, 'name' | 'type' | 'institution' | 'iban' | 'cardLast4' | 'portfolioNumber'>): { name: string; meta: string; mask: string | null } {
  const digits = accountDigits(a);
  let name = a.name;
  if (digits) {
    const esc = digits.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = a.name.replace(new RegExp(`\\s*(?:[.·•*xX]{2,}|[-–])\\s*${esc}\\s*$`), '').trim();
    if (stripped && stripped !== a.name) name = stripped;
  }
  const typeLabel = ACCOUNT_TYPE_LABELS[a.type] ?? '';
  const meta = typeLabel && name.toLowerCase().includes(typeLabel.toLowerCase()) ? (a.institution || typeLabel) : typeLabel;
  return { name, meta, mask: digits ? `··${digits}` : null };
}

// ---------- recent ----------

export interface RecentDay { date: string; items: Transaction[]; totalCents: number }

/** The newest `max` rows per day; day totals leave out own-account transfers and include pending rows (DESIGN §6). */
export function recentDays(txs: Transaction[], max = 5): RecentDay[] {
  const out: RecentDay[] = [];
  for (const t of txs.slice(0, max)) {
    let day = out[out.length - 1];
    if (!day || day.date !== t.bookingDate) {
      day = { date: t.bookingDate, items: [], totalCents: 0 };
      out.push(day);
    }
    day.items.push(t);
    if (!t.isTransfer) day.totalCents += t.amountCents;
  }
  return out;
}

// ---------- Binnenkort ----------

export interface SoonNeed { id: number; name: string; color: string | null; dueDate: string | null; needCents: number; label: string | null }
export interface SoonRow {
  key: string;
  kind: 'need' | 'bill';
  title: string;                 // category name as stored (need) or payee (bill)
  tileName: string | null;       // stored category name for the tile
  tileColor: string | null;
  date: string | null;
  cents: number;                 // still needed (need) or the expected amount (bill), positive
  ready: boolean;                // bill: its category has enough available
  meta: string;
  categoryId?: number;
}

/**
 * Binnenkort: categories that still need money first (soonest due date first), then expected recurring bills in
 * the coming month (a few days overdue still counts: the payment may be on its way). At most `max` rows.
 */
export function soonRows(
  needs: SoonNeed[],
  bills: RecurringItem[],
  today: string,
  lookup: (categoryName: string | null) => { color: string | null; availableCents: number | null },
  max = 3,
): SoonRow[] {
  const out: SoonRow[] = [];
  const sortedNeeds = needs
    .filter((n) => n.needCents > 0)
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || b.needCents - a.needCents);
  for (const n of sortedNeeds) {
    out.push({
      key: `need-${n.id}`, kind: 'need', title: n.name, tileName: n.name, tileColor: n.color, date: n.dueDate,
      cents: n.needCents, ready: false, categoryId: n.id,
      meta: n.dueDate ? `Vóór ${shortDate(n.dueDate, today)} · ${relativeDays(today, n.dueDate)}` : (n.label ?? 'Nog nodig deze maand'),
    });
  }
  const from = addDays(today, -3);
  const to = addDays(today, 31);
  const upcoming = bills
    .filter((b) => b.averageCents < 0 && b.nextExpectedDate >= from && b.nextExpectedDate <= to)
    .sort((a, b) => a.nextExpectedDate.localeCompare(b.nextExpectedDate) || a.averageCents - b.averageCents);
  for (const b of upcoming) {
    const cat = lookup(b.categoryName);
    // The charge to expect (the new price after a change), the same figure Rapporten > Vaste lasten shows.
    const cents = -b.currentCents;
    const overdue = b.nextExpectedDate < today;
    out.push({
      key: `bill-${b.key}`, kind: 'bill', title: b.payee, tileName: b.categoryName, tileColor: cat.color, date: b.nextExpectedDate,
      cents, ready: cat.availableCents !== null && cat.availableCents >= cents,
      meta: overdue ? `Verwacht sinds ${shortDate(b.nextExpectedDate, today)}` : `${shortDate(b.nextExpectedDate, today)} · ${relativeDays(today, b.nextExpectedDate)}`,
    });
  }
  return out.slice(0, max);
}

/** Share label for ranked bars: '55%', '<1%'. */
export function shareLabel(part: number, total: number): string {
  if (total <= 0 || part <= 0) return '0%';
  const pct = (part / total) * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}
