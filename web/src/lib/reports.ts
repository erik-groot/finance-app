// Rapporten: pure helpers for the period in the URL, the data-generated verdict sentences and the grouping of
// the ranked category list (DESIGN.md §8). No DOM; unit tested in test/web/reports.test.ts.
import type { MonthTotals, RecurringItem } from '../../../shared/types.ts';
import { addMonths, daysBetween, firstDayOfMonth, lastDayOfMonth, monthOf } from '../../../shared/dates.ts';
import { fmtDateMedium, fmtMonth, fmtPct, MONTHS_LONG, MONTHS_SHORT, WEEKDAYS_LONG, weekdayOf } from './format.ts';

// ---------- route: ?tab= (detail) and the shared period ----------

/** Report detail pages, addressed with the existing `?tab=` param so old links keep working. */
export const REPORT_TABS = ['categories', 'monthly', 'networth', 'recurring', 'payees'] as const;
export type ReportTab = typeof REPORT_TABS[number];

/** The detail page in the URL, or null for the overview (no or an unknown tab). */
export function reportTab(q: Record<string, string>): ReportTab | null {
  return (REPORT_TABS as readonly string[]).includes(q.tab) ? (q.tab as ReportTab) : null;
}

/** Period chip options (whole calendar months, ending with the current one). */
export const REPORT_MONTHS = [6, 12, 24, 36] as const;
export type ReportMonths = typeof REPORT_MONTHS[number];
export const DEFAULT_REPORT_MONTHS: ReportMonths = 12;

/** Period params of the previous report tabs (`period` on Categorieën/Top ontvangers, `range` on Vermogen). */
const LEGACY_MONTHS: Record<string, ReportMonths> = { '6m': 6, '12m': 12, '6M': 6, '1J': 12, '3J': 36 };

/** `?months=` (6/12/24/36), else a matching legacy `period`/`range` param, else 12. */
export function reportMonths(q: Record<string, string>): ReportMonths {
  const n = Number(q.months);
  if ((REPORT_MONTHS as readonly number[]).includes(n)) return n as ReportMonths;
  return LEGACY_MONTHS[q.period] ?? LEGACY_MONTHS[q.range] ?? DEFAULT_REPORT_MONTHS;
}

/** URL patch for a period change: keeps every other param, drops the legacy ones, omits the default. */
export function monthsPatch(n: ReportMonths): Record<string, string | undefined> {
  return { months: n === DEFAULT_REPORT_MONTHS ? undefined : String(n), period: undefined, range: undefined };
}

export function monthsLabel(n: number): string {
  return `Laatste ${n} maanden`;
}

export interface ReportPeriod {
  months: number;
  /** First day of the first month. */
  from: string;
  /** Today (the current month is still running). */
  to: string;
  firstMonth: string;
  currentMonth: string;
  /** Month end just before the period: the first point of the month-end net worth closes. */
  startClose: string;
}

export function reportPeriod(months: number, today: string): ReportPeriod {
  const currentMonth = monthOf(today);
  const firstMonth = addMonths(currentMonth, -(Math.max(1, months) - 1));
  return {
    months,
    from: firstDayOfMonth(firstMonth),
    to: today,
    firstMonth,
    currentMonth,
    startClose: lastDayOfMonth(addMonths(firstMonth, -1)),
  };
}

/** '1 dec 2025 – 18 nov 2026' */
export function rangeLabel(from: string, to: string): string {
  return `${fmtDateMedium(from)} – ${fmtDateMedium(to)}`;
}

// ---------- verdicts ----------

/** A share in words, or null below a fifth ("ruim een derde"). */
export function shareWords(share: number): string | null {
  if (!Number.isFinite(share)) return null;
  if (share >= 0.995) return 'vrijwel alles';
  if (share > 0.5) return 'meer dan de helft';
  if (share >= 0.45) return 'ongeveer de helft';
  if (share >= 1 / 3) return 'ruim een derde';
  if (share >= 0.3) return 'bijna een derde';
  if (share >= 0.25) return 'ruim een kwart';
  if (share >= 0.2) return 'ruim een vijfde';
  return null;
}

/**
 * Verdict for the largest category: 'Huur is ruim een derde van alles wat je uitgaf.'
 * `whole` is the rest of the sentence after "van" ('alles wat je uitgaf', or just 'alles').
 */
export function topShareVerdict(label: string, share: number, whole = 'alles wat je uitgaf'): string {
  const words = shareWords(share);
  if (words === 'vrijwel alles') return `${label} is vrijwel ${whole}.`;
  return words ? `${label} is ${words} van ${whole}.` : `${label} is de grootste post, met ${fmtPct(share)}.`;
}

/**
 * True when the money without a category has to lead the verdict: it is at least as large as the largest
 * category, or a fifth of everything. Naming an 8% category as "the largest" while 59% has no category misleads.
 */
export function uncategorisedLeads(uncatCents: number, topCents: number, totalCents: number): boolean {
  if (uncatCents <= 0 || totalCents <= 0) return false;
  return uncatCents >= topCents || uncatCents / totalCents >= 0.2;
}

/** '59% van je uitgaven heeft nog geen categorie.' */
export function uncategorisedVerdict(uncatCents: number, totalCents: number, noun: 'uitgaven' | 'inkomsten' = 'uitgaven'): string {
  return `${sharePct(uncatCents, totalCents)} van je ${noun} heeft nog geen categorie.`;
}

/** 'juli', or 'juli 2025' when the months span more than a year. */
function monthName(month: string, withYear: boolean): string {
  return withYear ? fmtMonth(month) : MONTHS_LONG[Number(month.slice(5, 7)) - 1];
}

const cap = (s: string): string => s.charAt(0).toLocaleUpperCase('nl-NL') + s.slice(1);

/**
 * 'In 11 van de 12 maanden hield je geld over. Alleen juli was negatief.' Counts completed months with data
 * only: the running month (salary may not be in yet) and months before the history starts are left out.
 */
export function monthsVerdict(months: MonthTotals[], currentMonth: string): string | null {
  const done = months.filter((m) => m.month < currentMonth && (m.incomeCents !== 0 || m.expenseCents !== 0));
  if (done.length === 0) return null;
  const withYear = done.length > 12;
  const neg = done.filter((m) => m.netCents < 0);
  const pos = done.length - neg.length;
  if (neg.length === 0) return done.length === 1 ? `Je hield in ${monthName(done[0].month, withYear)} geld over.` : 'Je hield elke maand geld over.';
  if (pos === 0) return done.length === 1 ? `In ${monthName(done[0].month, withYear)} gaf je meer uit dan er binnenkwam.` : 'Je gaf elke maand meer uit dan er binnenkwam.';
  const first = `In ${pos} van de ${done.length} maanden hield je geld over.`;
  if (neg.length === 1) return `${first} Alleen ${monthName(neg[0].month, withYear)} was negatief.`;
  if (neg.length === 2) return `${first} ${cap(monthName(neg[0].month, withYear))} en ${monthName(neg[1].month, withYear)} waren negatief.`;
  return first;
}

/**
 * A month's result as a share of its income: '18% over', or '40% tekort' when more went out than came in
 * (never a negative percentage "over"). Null without income.
 */
export function monthResultNote(netCents: number, incomeCents: number): string | null {
  if (incomeCents <= 0) return null;
  return netCents < 0 ? `${fmtPct(-netCents / incomeCents)} tekort` : `${fmtPct(netCents / incomeCents)} over`;
}

/**
 * Length of [first month with data … to] in months, the running month as the fraction that has passed:
 * 1 jan – 7 dec is 11,2 months, not 12. `monthHasData[i]` belongs to `months[i]` ('YYYY-MM', ascending).
 */
export function elapsedMonths(months: string[], monthHasData: boolean[], to: string): number {
  const first = monthHasData.findIndex(Boolean);
  if (first < 0) return 0;
  let n = 0;
  for (let i = first; i < months.length; i++) {
    const m = months[i];
    if (m > monthOf(to)) break;
    n += m === monthOf(to) ? Number(to.slice(8, 10)) / Number(lastDayOfMonth(m).slice(8, 10)) : 1;
  }
  return n;
}

/** Totals over a list of months (the summary card). */
export function sumMonths(months: MonthTotals[]): { incomeCents: number; expenseCents: number; netCents: number } {
  let incomeCents = 0;
  let expenseCents = 0;
  for (const m of months) { incomeCents += m.incomeCents; expenseCents += m.expenseCents; }
  return { incomeCents, expenseCents, netCents: incomeCents - expenseCents };
}

/** Months that have any data (before the history starts the report is zero-filled). */
export function monthsWithData(months: Array<{ month: string; incomeCents: number; expenseCents: number }>): number {
  return months.filter((m) => m.incomeCents !== 0 || m.expenseCents !== 0).length;
}

// ---------- recurring ----------

/** 'Elke 1e van de maand', 'Elke maandag', 'Elk kwartaal', 'Elk jaar in maart'. */
export function cadencePhrase(item: Pick<RecurringItem, 'cadence' | 'nextExpectedDate'>): string {
  const d = item.nextExpectedDate;
  switch (item.cadence) {
    case 'weekly': return `Elke ${WEEKDAYS_LONG[weekdayOf(d)]}`;
    case 'monthly': return `Elke ${Number(d.slice(8, 10))}e van de maand`;
    case 'quarterly': return 'Elk kwartaal';
    case 'yearly': return `Elk jaar in ${MONTHS_LONG[Number(d.slice(5, 7)) - 1]}`;
  }
}

/**
 * When the next charge is due, for a row's meta line: 'volgende 27 dec'; a date that has just passed is not
 * "next" any more ('verwacht sinds 6 dec'); after more than `graceDays` the payment has probably stopped or
 * moved, so the last one is named instead ('laatst 6 nov').
 */
export function expectedPhrase(item: Pick<RecurringItem, 'nextExpectedDate' | 'lastDate'>, today: string, graceDays = 5): { text: string; state: 'upcoming' | 'late' | 'missed' } {
  const late = daysBetween(item.nextExpectedDate, today);
  if (late > graceDays) return { text: `laatst ${nearDate(item.lastDate, today)}`, state: 'missed' };
  if (late > 0) return { text: `verwacht sinds ${nearDate(item.nextExpectedDate, today)}`, state: 'late' };
  return { text: `volgende ${nearDate(item.nextExpectedDate, today)}`, state: 'upcoming' };
}

/**
 * What a normal month brings in: the median income of the completed months with data. One exceptional month
 * (a house sale, a bonus) does not move it, unlike the average. Null with fewer than three such months.
 */
export function typicalMonthlyIncome(months: MonthTotals[], currentMonth: string): number | null {
  const done = months
    .filter((m) => m.month < currentMonth && (m.incomeCents !== 0 || m.expenseCents !== 0))
    .map((m) => m.incomeCents)
    .sort((a, b) => a - b);
  if (done.length < 3) return null;
  const mid = done.length >> 1;
  const median = done.length % 2 ? done[mid] : Math.round((done[mid - 1] + done[mid]) / 2);
  return median > 0 ? median : null;
}

export interface FixedCostShare {
  ratio: number;
  /** What the ratio is a share of: the detected recurring income, or a normal month's income. */
  of: 'recurring' | 'typical';
}

/**
 * The share of income that goes to fixed costs (Vaste lasten verdict), or null when no honest figure exists.
 * The detected recurring income is only a fair base when it looks complete: a salary with varying amounts is
 * often not recognised as recurring, and "235% van je vaste inkomsten" then says nothing about the costs. So it
 * is used only when it is at least half of a normal month's income (`typicalIncomeCents`, see
 * typicalMonthlyIncome) and covers the costs; otherwise the costs are compared with the normal month itself.
 * A share above 100% is never returned.
 */
export function fixedCostShare(expenseCents: number, recurringIncomeCents: number, typicalIncomeCents: number | null | undefined): FixedCostShare | null {
  if (expenseCents <= 0 || !typicalIncomeCents || typicalIncomeCents <= 0) return null;
  if (recurringIncomeCents >= typicalIncomeCents * 0.5 && expenseCents <= recurringIncomeCents) {
    return { ratio: expenseCents / recurringIncomeCents, of: 'recurring' };
  }
  if (expenseCents <= typicalIncomeCents) return { ratio: expenseCents / typicalIncomeCents, of: 'typical' };
  return null;
}

/** ', 44% van je vaste inkomsten' / ', ongeveer 38% van wat er in een gewone maand binnenkomt' (no trailing full stop). */
export function fixedCostClause(share: FixedCostShare | null): string {
  if (!share) return '';
  return share.of === 'recurring'
    ? `, ${fmtPct(share.ratio)} van je vaste inkomsten`
    : `, ongeveer ${fmtPct(share.ratio)} van wat er in een gewone maand binnenkomt`;
}

/** '3 dec' for a date within ~10 months of today (no ambiguity), else '1 jan 2028'. Row meta lines stay short. */
export function nearDate(date: string, today: string): string {
  if (Math.abs(daysBetween(today, date)) > 300) return fmtDateMedium(date);
  return `${Number(date.slice(8, 10))} ${MONTHS_SHORT[Number(date.slice(5, 7)) - 1]}`;
}

// ---------- ranked list grouped by group ----------

export interface RankRow { categoryId: number | null; groupName: string | null; cents: number }
export interface RankGroup<R> { name: string; cents: number; rows: R[] }

/**
 * Category rows grouped by their group in stored order (`groupOrder`: group names by sort order), ranked by
 * amount inside each group. Groups the order does not know follow, largest first. The uncategorised row
 * (categoryId null) is returned separately. Rows with nothing in them are dropped.
 */
export function groupRanked<R extends RankRow>(rows: R[], groupOrder: string[]): { groups: Array<RankGroup<R>>; uncategorised: R | null } {
  let uncategorised: R | null = null;
  const byGroup = new Map<string, R[]>();
  for (const r of rows) {
    if (r.cents <= 0) continue;
    if (r.categoryId === null) { uncategorised = r; continue; }
    const g = r.groupName ?? '';
    const list = byGroup.get(g);
    if (list) list.push(r); else byGroup.set(g, [r]);
  }
  const rank = new Map(groupOrder.map((name, i) => [name, i]));
  const groups = [...byGroup.entries()].map(([name, list]) => ({
    name,
    cents: list.reduce((s, r) => s + r.cents, 0),
    rows: [...list].sort((a, b) => b.cents - a.cents),
  }));
  groups.sort((a, b) => {
    const ra = rank.get(a.name);
    const rb = rank.get(b.name);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return b.cents - a.cents;
  });
  return { groups, uncategorised };
}

/** Share as a whole percentage, with '<1%' for small non-zero shares (ranked lists). */
export function sharePct(cents: number, total: number): string {
  if (total <= 0 || cents <= 0) return '0%';
  const r = cents / total;
  return r < 0.005 ? '<1%' : fmtPct(r);
}
