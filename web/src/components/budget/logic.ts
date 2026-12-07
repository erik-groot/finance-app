// Pure helpers for the budget screen (no DOM, no signals), so they are unit testable in Node.
// Rules live in docs/BUDGET.md; the server computes the numbers, this file only shapes them for the UI.
import type {
  AutoAssignStrategy, BudgetCategoryRow, BudgetGroupRow, BudgetMonthResponse, EnvelopeState, Target, TargetInput,
} from '../../../../shared/types.ts';
import { addMonths, isValidDate, isValidMonth, lastDayOfMonth, monthOf } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { fmtMonth, fmtMonthShort, MONTHS_LONG, MONTHS_SHORT, WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../../lib/format.ts';
import { splitEmoji } from '../../lib/colors.ts';
import { buildHash, intQuery } from '../../lib/route.ts';

// ---------- route ----------

export type BudgetView = 'all' | 'underfunded' | 'overspent' | 'available' | 'overfunded' | 'snoozed';
export const BUDGET_VIEWS: BudgetView[] = ['all', 'underfunded', 'overspent', 'available', 'overfunded', 'snoozed'];
export const VIEW_LABELS: Record<BudgetView, string> = {
  all: 'Alles',
  underfunded: 'Nog nodig',
  overspent: 'Overbesteed',
  available: 'Beschikbaar',
  overfunded: 'Te veel',
  snoozed: 'Overgeslagen',
};

export interface BudgetRoute { month: string; cat: number | null; view: BudgetView }

/** '#/budget?month=2026-12&cat=4&view=underfunded' -> parts; the month defaults to today's month. */
export function parseBudgetQuery(query: Record<string, string>, today: string): BudgetRoute {
  const month = isValidMonth(query.month) ? query.month : monthOf(today);
  const cat = intQuery(query, 'cat');
  const view = (BUDGET_VIEWS as string[]).includes(query.view ?? '') ? (query.view as BudgetView) : 'all';
  return { month, cat: cat !== undefined && cat > 0 ? cat : null, view };
}

export function budgetHash(r: { month?: string | null; cat?: number | null; view?: BudgetView | null }): string {
  return buildHash('/budget', { month: r.month ?? null, cat: r.cat ?? null, view: r.view && r.view !== 'all' ? r.view : null });
}

/**
 * Viewport from which the month shows as table + inspector side by side. Sidebar 248 + page padding 64 +
 * table (category column + three number columns) + gap 20 + inspector 340 need about 1275px; below this
 * the phone list with the category sheet is used (it works at any width).
 */
export const DESK_MIN_WIDTH = 1280;
export const DESK_MEDIA_QUERY = `(min-width: ${DESK_MIN_WIDTH}px)`;

/**
 * The month to land on instead of the loaded one, or null. Without an explicit month in the route the view
 * opens on today's month; when the budget only starts later, that month has nothing to show, so it moves on
 * to the start month.
 */
export function landingMonth(query: Record<string, string>, m: Pick<BudgetMonthResponse, 'month' | 'startMonth'>): string | null {
  if (isValidMonth(query.month)) return null;
  return m.startMonth > m.month ? m.startMonth : null;
}

/** A month before the first budget month: nothing counts there and every write is refused (docs/BUDGET.md §1). */
export function isBeforeStart(m: Pick<BudgetMonthResponse, 'month' | 'startMonth' | 'beforeStart'>): boolean {
  return m.beforeStart ?? m.month < m.startMonth;
}

// ---------- money expressions ----------

/** One number in Dutch ("1.234,56", "12,5") or English ("1234.56") notation, in euros. */
function parseNumberToken(s: string): number | null {
  if (!s) return null;
  let t = s;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Evaluates what the user typed in an amount field and returns cents (or null when invalid).
 * Supports Dutch decimals, '+', '-', '*', 'x', '×', '/', ':' and '÷' with the usual precedence.
 * A leading operator works on `currentCents` ("+25" adds € 25 to the current amount, like YNAB).
 * To type a negative amount, start with "0-" or use a leading minus without a current value.
 */
export function evalAmountExpression(input: string, currentCents: number | null = null): number | null {
  let s = input.replace(/[€\s]/g, '').replace(/[×xX]/g, '*').replace(/[÷:]/g, '/').replace(/[−–]/g, '-');
  if (!s) return null;
  if (/^[+*/]/.test(s) || (s.startsWith('-') && currentCents !== null)) {
    if (currentCents === null) return null;
    s = `${toPlain(currentCents)}${s}`;
  }
  const tokens = s.match(/(\d[\d.,]*|[.,]\d+|[+\-*/])/g);
  if (!tokens || tokens.join('') !== s) return null;
  // Shunting-free evaluation: terms separated by + and -, factors by * and /.
  let i = 0;
  const next = () => tokens[i];
  const factor = (): number | null => {
    let sign = 1;
    while (next() === '-' || next() === '+') {
      if (tokens[i] === '-') sign = -sign;
      i++;
    }
    const tok = tokens[i++];
    if (tok === undefined) return null;
    const n = parseNumberToken(tok);
    return n === null ? null : sign * n;
  };
  const term = (): number | null => {
    let v = factor();
    if (v === null) return null;
    while (next() === '*' || next() === '/') {
      const op = tokens[i++];
      const r = factor();
      if (r === null) return null;
      if (op === '*') v *= r;
      else {
        if (r === 0) return null;
        v /= r;
      }
    }
    return v;
  };
  let total = term();
  if (total === null) return null;
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op !== '+' && op !== '-') return null;
    const r = term();
    if (r === null) return null;
    total = op === '+' ? total + r : total - r;
  }
  if (!Number.isFinite(total)) return null;
  const cents = Math.round(total * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > 100_000_000_000) return null;
  return cents === 0 ? 0 : cents; // no -0
}

/** 12345 -> '123.45' (plain, for building expressions). */
function toPlain(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? '0-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Cents as an editable Dutch string: 30000 -> '300', 12550 -> '125,50', -500 -> '-5'. */
export function centsToEdit(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${neg ? '-' : ''}${euros}${rest ? `,${String(rest).padStart(2, '0')}` : ''}`;
}

/**
 * What an Assigned field (prefilled with centsToEdit(current)) means: empty = 0, the untouched prefill = no
 * change, anything else the expression ('+25' / '-25' work on the current amount, like YNAB). Without the
 * prefill rule a negative amount ('-30') would be read as "current minus 30" and double on a plain commit.
 */
export function evalAssignInput(raw: string, currentCents: number): number | null {
  const s = raw.trim();
  if (s === '') return 0;
  if (s === centsToEdit(currentCents)) return currentCents;
  return evalAmountExpression(s, currentCents);
}

/**
 * Live feedback for an amount field: the value, whether the input is invalid, and whether to show
 * '= € x' (for a sum, and for any input that works on the current amount, so a subtraction is never silent).
 */
export function amountPreview(input: string, currentCents: number | null): { cents: number | null; invalid: boolean; showResult: boolean } {
  const raw = input.trim();
  if (raw === '') return { cents: null, invalid: false, showResult: false };
  if (currentCents !== null && raw === centsToEdit(currentCents)) return { cents: currentCents, invalid: false, showResult: false };
  const cents = evalAmountExpression(raw, currentCents);
  if (cents === null) return { cents: null, invalid: true, showResult: false };
  const relative = /^[+*/x×÷:]/.test(raw) || (currentCents !== null && /^[-−–]/.test(raw));
  const sum = /\d\s*[-−–+*/x×÷:]/.test(raw.replace(/^[-−–]\s*(?=\d)/, ''));
  return { cents, invalid: false, showResult: relative || sum };
}

/** '€ 150' for whole euros, '€ 12,50' otherwise. */
export function eur(cents: number): string {
  return cents % 100 === 0 ? formatCents(cents, { compact: true }) : formatCents(cents);
}

// ---------- envelope state ----------

/** What a category still needs this month: its target shortfall plus any overspending (docs/BUDGET.md §6). */
export function categoryNeed(row: Pick<BudgetCategoryRow, 'availableCents' | 'progress'>): number {
  const under = row.progress && !row.progress.snoozed ? Math.max(0, row.progress.underfundedCents) : 0;
  return under + Math.max(0, -row.availableCents);
}

/** Half of the need, rounded up to a whole cent (YNAB's "Helft"). */
export function halfNeed(need: number): number {
  return need <= 0 ? 0 : Math.ceil(need / 2);
}

export type RtaState = 'positive' | 'zero' | 'negative';
export function rtaState(cents: number): RtaState {
  return cents > 0 ? 'positive' : cents < 0 ? 'negative' : 'zero';
}

/** Target met for this month (same rule as the server: snoozed and expired one-off targets are never "met"). */
export function targetMet(row: Pick<BudgetCategoryRow, 'progress'>): boolean {
  const p = row.progress;
  return !!p && !p.snoozed && !p.expired && p.underfundedCents <= 0 && (p.requiredCents > 0 || p.pct >= 1);
}

/**
 * Budget bar geometry (DESIGN.md §6, Grafiet & Papier): fractions of the bar that add up to 1.
 * - spent: light part (money of the month already spent), avail: dark part (matches the Beschikbaar number),
 * - over: brick end segment (spent beyond the money that was there),
 * - need: hatched amber segment for what an active target still misses this month,
 * - pace: position of the pace tick (0..1) or null.
 */
export interface ProgressParts { spent: number; avail: number; over: number; need: number; pace: number | null }

type BarRow = Pick<BudgetCategoryRow, 'carryCents' | 'assignedCents' | 'activityCents' | 'availableCents' | 'target' | 'progress'>;

/** The target counts this month (not snoozed, not an expired one-off). */
export function activeProgress(row: Pick<BudgetCategoryRow, 'target' | 'progress'>): BudgetCategoryRow['progress'] {
  const p = row.progress;
  return row.target && p && !p.snoozed && !p.expired ? p : null;
}

/** Spent this month (outflows only; a refund does not count as negative spending). */
export function spentCents(row: Pick<BudgetCategoryRow, 'activityCents'>): number {
  return Math.max(0, -row.activityCents);
}

/** "Betaald": everything that was there is spent and nothing is missing (paid fixed costs). No bar, a ✓ meta line. */
export function isPaid(row: BarRow): boolean {
  const p = activeProgress(row);
  return row.availableCents === 0 && spentCents(row) > 0 && !(p && p.underfundedCents > 0);
}

/**
 * Bar for a budget row, for every category (not only those with a target, as before):
 * the bar is as wide as the money of the month (spent + available) plus what a target still misses.
 * Overspent: the covered part light, the overrun brick (the bar then spans everything spent).
 * No bar (null) for paid rows (✓ betaald) and for rows with nothing assigned, nothing spent and nothing missing.
 * `dayFraction` (share of the month passed, null outside the current month) places the pace tick, only on
 * rows with spending and no active target; it sits at that share of the money of the month.
 */
export function progressParts(row: BarRow, dayFraction: number | null = null): ProgressParts | null {
  const S = spentCents(row);
  const A = row.availableCents;
  const p = activeProgress(row);
  const need = p ? Math.max(0, p.underfundedCents) : 0;
  const clamp = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);
  const paceAt = (money: number, total: number) =>
    dayFraction !== null && S > 0 && !p && money > 0 && total > 0 ? clamp((clamp(dayFraction) * money) / total) : null;

  if (A < 0) {
    const covered = Math.max(0, S + A);
    const total = covered - A;
    return { spent: clamp(covered / total), avail: 0, over: clamp(-A / total), need: 0, pace: paceAt(covered, total) };
  }
  if (isPaid(row)) return null;
  if (row.assignedCents === 0 && S === 0 && need === 0) return null;
  const total = S + A + need;
  if (total <= 0) return null;
  return { spent: clamp(S / total), avail: clamp(A / total), over: 0, need: clamp(need / total), pace: paceAt(S + A, total) };
}

/** Share of the month that has passed on `today` (1..days), or null when `month` is not today's month. */
export function monthDayFraction(month: string, today: string): number | null {
  if (monthOf(today) !== month) return null;
  const days = Number(lastDayOfMonth(month).slice(8, 10));
  return Math.max(0, Math.min(1, Number(today.slice(8, 10)) / days));
}

/** '31 jan' (with the year when it is more than half a year after `month`). */
export function shortDue(date: string, month: string): string {
  const s = `${Number(date.slice(8, 10))} ${MONTHS_SHORT[Number(date.slice(5, 7)) - 1] ?? ''}`;
  const diff = (Number(date.slice(0, 4)) - Number(month.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(month.slice(5, 7));
  return diff > 6 || diff < -6 ? `${s} ${date.slice(0, 4)}` : s;
}

/** Same rule as the server: a monthly target without a day is due "deze maand", not on a date. */
export function isDatedTarget(t: Target): boolean {
  if (t.type === 'balance') return t.dueDate !== null;
  return (t.cadence ?? 'monthly') !== 'monthly' || t.day !== null;
}

/** Due-date pill next to the category name: when a fixed cost or true expense is charged. */
export interface DuePill { text: string; label: string }

/**
 * From the category's "Nodig voor uitgaven" target: monthly on a day → '6e', weekly → 'ma', yearly / every N
 * months → this period's due date ('23 sep'). Null without a dated need target,
 * for a monthly target without a day (due "deze maand"), a balance target, or a one-off target past its date.
 */
export function duePill(row: Pick<BudgetCategoryRow, 'target' | 'progress'>, month: string): DuePill | null {
  const t = row.target;
  if (!t || t.type !== 'need' || row.progress?.expired) return null;
  const cadence = t.cadence ?? 'monthly';
  if (cadence === 'monthly') {
    return t.day === null ? null : { text: `${t.day}e`, label: `elke maand op de ${t.day}e` };
  }
  if (cadence === 'weekly') {
    return t.day === null ? null : { text: WEEKDAYS_SHORT[t.day] ?? '', label: `elke ${WEEKDAYS_LONG[t.day] ?? ''}` };
  }
  const due = row.progress?.dueDate ?? t.dueDate;
  if (!due) return null;
  // A yearly date is always within the coming 12 months, so '23 sep' is unambiguous; only a date a year or more
  // away (or in the past) carries its year.
  const ahead = (Number(due.slice(0, 4)) - Number(month.slice(0, 4))) * 12 + Number(due.slice(5, 7)) - Number(month.slice(5, 7));
  const year = ahead >= 12 || ahead < 0 ? ` ${due.slice(0, 4)}` : '';
  const day = Number(due.slice(8, 10));
  const m = Number(due.slice(5, 7)) - 1;
  return { text: `${day} ${MONTHS_SHORT[m] ?? ''}${year}`, label: `vervalt op ${day} ${MONTHS_LONG[m] ?? ''}${year}` };
}

// ---------- data-generated copy (meta lines, verdicts) ----------

/** A piece of a generated sentence: plain text or an amount (rendered as <span class="amt">, <b> when strong). */
export type Seg = string | { cents: number; sign?: boolean; strong?: boolean; compact?: boolean };

export type MetaKind = 'over' | 'need' | 'snoozed' | 'expired' | 'paid' | 'received' | 'spent' | 'reached' | 'ready' | 'ontrack' | 'target' | 'assigned' | 'carry';

export interface RowMeta {
  /** What the line says; the desktop table leaves out kinds its number columns already show (spent, assigned, …). */
  kind: MetaKind;
  tone: 'ok' | 'warn' | 'neg' | null;
  icon: 'check' | 'ring' | null;
  segs: Seg[];
  /** Overspent: end with a "Dekken" action (only when the month can be edited). */
  cover: boolean;
}

const monthWord = (month: string) => MONTHS_LONG[Number(month.slice(5, 7)) - 1] ?? '';

/**
 * The meta line under a budget row (DESIGN.md §6): "€ 312,35 van € 450,00 uitgegeven", "✓ betaald",
 * "€ 45 per maand · op schema", "✓ Doel bereikt", "+€ 200,00 toegewezen in november",
 * "Nog € 38,00 nodig vóór 31 jan", "€ 26,20 te veel uitgegeven · Dekken". Null for an empty row.
 */
export function rowMeta(row: BudgetCategoryRow, ctx: { month: string; editable: boolean }): RowMeta | null {
  const S = spentCents(row);
  const A = row.availableCents;
  const t = row.target;
  const p = activeProgress(row);
  const plain = (kind: MetaKind, segs: Seg[]): RowMeta => ({ kind, tone: null, icon: null, segs, cover: false });
  if (A < 0) return { kind: 'over', tone: 'neg', icon: null, segs: [{ cents: -A }, ' te veel uitgegeven'], cover: ctx.editable };
  if (t && p && p.underfundedCents > 0) {
    const when = p.dueDate && isDatedTarget(t) ? ` vóór ${shortDue(p.dueDate, ctx.month)}` : ' deze maand';
    return { kind: 'need', tone: 'warn', icon: null, segs: ['Nog ', { cents: p.underfundedCents }, ` nodig${when}`], cover: false };
  }
  if (row.progress?.snoozed) return plain('snoozed', ['Doel deze maand overgeslagen']);
  if (t && row.progress?.expired) return plain('expired', [row.progress.dueDate ? `Einddatum ${shortDue(row.progress.dueDate, ctx.month)} verstreken` : 'Einddatum verstreken']);
  if (isPaid(row)) return { kind: 'paid', tone: 'ok', icon: 'check', segs: ['betaald'], cover: false };
  if (row.activityCents > 0) return plain('received', [{ cents: row.activityCents, sign: true }, ' ontvangen']);
  if (S > 0) return plain('spent', [{ cents: S }, ' van ', { cents: S + A }, ' uitgegeven']);
  if (t && p) {
    const reached = t.type === 'balance' || ((t.cadence === 'yearly' || t.cadence === 'custom') && (p.overallLeftCents ?? 0) <= 0);
    if (targetMet(row) && reached && A > 0) return { kind: 'reached', tone: 'ok', icon: 'check', segs: ['Doel bereikt'], cover: false };
    if (targetMet(row) && t.type === 'need' && (t.cadence ?? 'monthly') === 'monthly' && t.day !== null && p.dueDate && A > 0) {
      return plain('ready', [`Klaar voor de afschrijving op ${shortDue(p.dueDate, ctx.month)}`]);
    }
    if (targetMet(row)) return plain('ontrack', [`${p.label || describeTarget(t)} · op schema`]);
    if (p.overallLeftCents !== null && p.overallLeftCents > 0) return plain('target', ['Nog ', { cents: p.overallLeftCents }, ' tot je doel']);
    return plain('target', [p.label || describeTarget(t)]);
  }
  if (row.assignedCents !== 0 && row.carryCents > 0) return plain('assigned', [{ cents: row.assignedCents, sign: true }, ` toegewezen in ${monthWord(ctx.month)}`]);
  if (row.assignedCents > 0) return plain('spent', [{ cents: 0 }, ' van ', { cents: A }, ' uitgegeven']);
  if (A > 0) return plain('carry', [{ cents: A }, ` over van ${monthWord(addMonths(ctx.month, -1))}`]);
  return null;
}

const AMOUNT_IN_TEXT = /[+−-]?€\s?-?\d[\d.]*(?:,\d\d)?/g;

/**
 * Splits text that may contain euro amounts ("€ 45 per maand", "Gemiddeld € 818,57 per maand") into plain and
 * amount pieces, so every amount can carry class "amt" (privacy blur). Concatenated, the pieces are the input.
 */
export function splitAmounts(text: string): Array<{ text: string; amt: boolean }> {
  const out: Array<{ text: string; amt: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(AMOUNT_IN_TEXT)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), amt: false });
    out.push({ text: m[0], amt: true });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), amt: false });
  return out;
}

/** Plain text of generated segments (aria labels, tests). */
export function segText(segs: Seg[]): string {
  return segs.map((s) => (typeof s === 'string' ? s : formatCents(s.cents, { sign: s.sign, compact: s.compact }))).join('');
}

/** "A", "A en B", "A, B en 3 andere categorieën" (names exactly as stored). */
export function nameList(names: string[], max = 2): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} en ${names[names.length - 1]}`;
  const rest = names.length - max;
  return `${names.slice(0, max).join(', ')} en ${rest} ${rest === 1 ? 'andere categorie' : 'andere categorieën'}`;
}

/**
 * A category name inside a sentence (slab verdict, banner): the stored name without its leading emoji, the way the
 * rows show it next to their tile (budget.html: "Kerst en Gemeentelijke belastingen missen nog …"). Otherwise untouched.
 */
export function nameLabel(name: string): string {
  return splitEmoji(name).label;
}

/** Visible categories that still need money (target shortfall or overspending), most needed first. */
export function needRows(groups: BudgetGroupRow[]): BudgetCategoryRow[] {
  return flatRows(groups).filter((r) => categoryNeed(r) > 0).sort((a, b) => categoryNeed(b) - categoryNeed(a));
}

/** What the "Nog nodig" auto-assign capsule assigns: the need, as far as Klaar om toe te wijzen reaches. */
export function autoNeedCents(m: Pick<BudgetMonthResponse, 'readyToAssignCents' | 'underfundedTotalCents'>): number {
  return m.readyToAssignCents > 0 ? Math.max(0, Math.min(m.readyToAssignCents, m.underfundedTotalCents)) : 0;
}

/**
 * What the visible categories still need, split the way the screen names it: "Nog nodig" is a target shortfall of a
 * category that is not overspent (the Nog nodig segment and its badge), "Overbesteed" is spending beyond what was
 * there (the Overbesteed segment and the banner). The engine's need (docs/BUDGET.md §6) and the "Nog nodig"
 * auto-assign cover both; `totalCents` is that sum.
 */
export interface NeedSplit {
  /** Not overspent and missing money for a target, most needed first. */
  shortRows: BudgetCategoryRow[];
  shortCents: number;
  /** Overspent, most overspent first. */
  overRows: BudgetCategoryRow[];
  /** Their overspending (what the banner says). */
  overCents: number;
  /** What the targets of those overspent categories miss on top of that (usually nothing). */
  overTargetCents: number;
  /** shortCents + overCents + overTargetCents = Σ need. */
  totalCents: number;
}

export function needSplit(groups: BudgetGroupRow[]): NeedSplit {
  const rows = flatRows(groups);
  const shortRows = rows.filter((r) => matchesView(r, 'underfunded')).sort((a, b) => categoryNeed(b) - categoryNeed(a));
  const overRows = rows.filter((r) => r.availableCents < 0).sort((a, b) => a.availableCents - b.availableCents);
  const shortCents = shortRows.reduce((s, r) => s + categoryNeed(r), 0);
  const overCents = overRows.reduce((s, r) => s - r.availableCents, 0);
  const overTargetCents = overRows.reduce((s, r) => s + categoryNeed(r), 0) - overCents;
  return { shortRows, shortCents, overRows, overCents, overTargetCents, totalCents: shortCents + overCents + overTargetCents };
}

/**
 * What the slab's auto-assign capsule is called. It always runs the "Nog nodig" strategy (targets and overspending);
 * with nothing but overspending to fill, it says what it then does: "Dekken".
 */
export function autoNeedKind(split: Pick<NeedSplit, 'shortCents' | 'overCents' | 'overTargetCents'>): 'need' | 'cover' {
  return split.overCents > 0 && split.shortCents === 0 && split.overTargetCents === 0 ? 'cover' : 'need';
}

export interface RtaVerdict { state: RtaState; label: string; segs: Seg[] }

/**
 * The slab's label and verdict sentence (DESIGN.md §8 Budget), from data:
 * "Kerst en Gemeentelijke belastingen missen nog € 88,00. Daarna blijft er € 224,40 vrij."
 * "missen nog" is only said of target shortfalls and names the categories the Nog nodig segment counts. Overspending
 * is called overspending, by its amount (the banner right under the slab names who): "Er is € 26,20 overbesteed. Na
 * het dekken blijft er € 286,20 vrij.", and next to a shortfall "…missen nog € 88,00, en er is € 26,20 overbesteed.
 * Daarna blijft er € 198,20 vrij.". What stays free is always Klaar om toe te wijzen minus everything the auto-assign
 * capsule would fill.
 */
export function rtaVerdict(m: Pick<BudgetMonthResponse, 'readyToAssignCents' | 'underfundedTotalCents' | 'groups'>): RtaVerdict {
  const rta = m.readyToAssignCents;
  const state = rtaState(rta);
  if (state === 'negative') {
    return { state, label: 'Te veel toegewezen', segs: ['Je hebt ', { cents: -rta, strong: true }, ' meer toegewezen dan je hebt. Haal het terug uit een categorie met ruimte.'] };
  }
  const label = state === 'zero' ? 'Alles toegewezen' : 'Klaar om toe te wijzen';
  const split = needSplit(m.groups);
  const total = split.totalCents;
  const nShort = split.shortRows.length;
  const nOver = split.overRows.length;
  if (nShort === 0 && nOver === 0) {
    return { state, label, segs: [state === 'zero' ? 'Elke euro heeft een taak.' : 'Elke categorie heeft wat ze nodig heeft. Geef dit geld een taak.'] };
  }
  // The overspent part: its overspending, or (when the targets of those categories miss money too) all they need.
  const pureOver = split.overTargetCents === 0;
  const overAmount: Seg = { cents: split.overCents + split.overTargetCents, strong: true };
  const segs: Seg[] = [];
  if (nShort > 0) {
    segs.push(nameList(split.shortRows.map((r) => nameLabel(r.name))), nShort === 1 ? ' mist nog ' : ' missen nog ', { cents: split.shortCents, strong: true });
    if (nOver > 0) segs.push(...(pureOver ? [', en er is ', overAmount, ' overbesteed'] : [', en wat overbesteed is heeft ', overAmount, ' nodig']));
  } else {
    segs.push(pureOver ? 'Er is ' : 'Wat overbesteed is heeft ', overAmount, pureOver ? ' overbesteed' : ' nodig');
  }
  const onlyCover = nShort === 0 && pureOver;
  if (state === 'zero') segs.push(onlyCover ? '. Dek het uit een categorie met ruimte.' : '. Verplaats geld uit een categorie met ruimte.');
  else if (rta >= total) segs.push(onlyCover ? '. Na het dekken blijft er ' : '. Daarna blijft er ', { cents: rta - total, strong: true }, ' vrij.');
  else segs.push('. Dat is ', { cents: total - rta, strong: true }, ' meer dan er klaarstaat.');
  return { state, label, segs };
}

/** "Nog 12 dagen" / "Laatste dag" / "Afgesloten maand" / "Vooruit plannen" (+ age of money). */
export function monthSubtitle(m: Pick<BudgetMonthResponse, 'month' | 'currentMonth' | 'ageOfMoneyDays'>, today: string): string {
  let when: string;
  if (m.month < m.currentMonth) when = 'Afgesloten maand';
  else if (m.month > m.currentMonth) when = 'Vooruit plannen';
  else {
    const left = Number(lastDayOfMonth(m.month).slice(8, 10)) - Number(today.slice(8, 10));
    when = left <= 0 ? 'Laatste dag' : left === 1 ? 'Nog 1 dag' : `Nog ${left} dagen`;
  }
  return m.ageOfMoneyDays !== null ? `${when} · Leeftijd van je geld ${m.ageOfMoneyDays} ${m.ageOfMoneyDays === 1 ? 'dag' : 'dagen'}` : when;
}

/** "December" (month name with a capital, as a large title). */
export function monthTitle(month: string): string {
  const w = monthWord(month);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** Short summary for a collapsed group header (desktop): "1 overbesteed", "2 nog nodig", "4 van 6 betaald". */
export function groupSummary(rows: BudgetCategoryRow[]): string | null {
  const over = rows.filter((r) => r.availableCents < 0).length;
  if (over > 0) return `${over} overbesteed`;
  const need = rows.filter((r) => categoryNeed(r) > 0).length;
  if (need > 0) return `${need} nog nodig`;
  const paid = rows.filter(isPaid).length;
  if (paid > 0) return `${paid} van ${rows.length} betaald`;
  return rows.length > 0 ? (rows.length === 1 ? '1 categorie' : `${rows.length} categorieën`) : null;
}

/**
 * Suggested sources to cover an overspent category (Dekken): the categories with the most room (Beschikbaar > 0),
 * most room first, with Beschikbaar after the move. The first is the preselected one ("Meeste ruimte over").
 */
export function coverSources(groups: BudgetGroupRow[], anchorId: number | null, amountCents: number, max = 2): Array<{ row: BudgetCategoryRow; afterCents: number }> {
  return flatRows(groups)
    .filter((r) => r.id !== anchorId && r.availableCents > 0)
    .sort((a, b) => b.availableCents - a.availableCents || a.id - b.id)
    .slice(0, max)
    .map((row) => ({ row, afterCents: row.availableCents - amountCents }));
}

// ---------- views ----------

export function matchesView(row: BudgetCategoryRow, view: BudgetView): boolean {
  switch (view) {
    case 'all': return true;
    // Target shortfalls only: overspent categories have their own segment (Alles · Nog nodig · Overbesteed).
    case 'underfunded': return row.availableCents >= 0 && categoryNeed(row) > 0;
    case 'overspent': return row.availableCents < 0;
    case 'available': return row.availableCents > 0;
    case 'overfunded': return (row.progress?.overfundedCents ?? 0) > 0;
    case 'snoozed': return !!row.progress?.snoozed;
  }
}

/** Counts per view over the visible (non-hidden) categories. */
export function viewCounts(groups: BudgetGroupRow[]): Record<BudgetView, number> {
  const out: Record<BudgetView, number> = { all: 0, underfunded: 0, overspent: 0, available: 0, overfunded: 0, snoozed: 0 };
  for (const g of groups) {
    for (const c of g.categories) {
      if (c.hidden) continue;
      for (const v of BUDGET_VIEWS) if (matchesView(c, v)) out[v]++;
    }
  }
  return out;
}

export interface VisibleGroup { group: BudgetGroupRow; rows: BudgetCategoryRow[] }

/** Groups with their visible rows for a view. Filtered views drop empty groups; hidden categories never show here. */
/**
 * Order key for sorting by due date (the date pill): monthly on a day first ('1e' on top), then weekly, then
 * yearly / every N months by this period's due date; categories without a dated need target last.
 */
function dueSortKey(row: BudgetCategoryRow): string {
  const t = row.target;
  if (!duePill(row, '0000-01') || !t) return '3';
  const cadence = t.cadence ?? 'monthly';
  if (cadence === 'monthly') return `0${String(t.day).padStart(2, '0')}`;
  if (cadence === 'weekly') return `1${t.day}`;
  return `2${row.progress?.dueDate ?? t.dueDate}`;
}

/** Rows of a group sorted by due date; ties (and rows without a date) keep the stored order. */
export function sortByDue(rows: BudgetCategoryRow[]): BudgetCategoryRow[] {
  return rows.map((r, i) => ({ r, i, k: dueSortKey(r) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))
    .map((x) => x.r);
}

export function visibleGroups(groups: BudgetGroupRow[], view: BudgetView): VisibleGroup[] {
  const out: VisibleGroup[] = [];
  for (const g of groups) {
    const rows = sortByDue(g.categories.filter((c) => !c.hidden && matchesView(c, view)));
    if (rows.length === 0 && (view !== 'all' || g.categories.every((c) => c.hidden))) continue;
    out.push({ group: g, rows });
  }
  return out;
}

export function hiddenRows(groups: BudgetGroupRow[]): BudgetCategoryRow[] {
  return groups.flatMap((g) => g.categories.filter((c) => c.hidden));
}

/** Σ need over the visible categories of a group (for "Groep vullen"). */
export function groupNeed(g: BudgetGroupRow): number {
  return g.categories.reduce((s, c) => (c.hidden ? s : s + categoryNeed(c)), 0);
}

/** All categories in display order (optionally including hidden ones). */
export function flatRows(groups: BudgetGroupRow[], includeHidden = false): BudgetCategoryRow[] {
  return groups.flatMap((g) => g.categories.filter((c) => includeHidden || !c.hidden));
}

export function findRow(m: BudgetMonthResponse | undefined, id: number | null): BudgetCategoryRow | null {
  if (!m || id === null) return null;
  for (const g of m.groups) for (const c of g.categories) if (c.id === id) return c;
  return null;
}

export function groupOf(m: BudgetMonthResponse | undefined, id: number): BudgetGroupRow | null {
  if (!m) return null;
  return m.groups.find((g) => g.categories.some((c) => c.id === id)) ?? null;
}

/** The next category after `currentId` (wrapping) that is overspent or underfunded; null when none. */
export function nextNeedId(rows: BudgetCategoryRow[], currentId: number | null): number | null {
  if (rows.length === 0) return null;
  const start = currentId === null ? -1 : rows.findIndex((r) => r.id === currentId);
  for (let k = 1; k <= rows.length; k++) {
    const r = rows[(start + k + rows.length) % rows.length];
    if (r.id !== currentId && categoryNeed(r) > 0) return r.id;
  }
  return null;
}

/** First future month whose Klaar om toe te wijzen is negative (the inspector's red alert). */
export function futureShortfall(m: Pick<BudgetMonthResponse, 'future'>): { month: string; readyToAssignCents: number } | null {
  return m.future.find((f) => f.readyToAssignCents < 0) ?? null;
}

// ---------- Klaar om toe te wijzen after a change (docs/BUDGET.md §4) ----------

type FutureMonth = BudgetMonthResponse['future'][number];

/** D: the prefix maximum of the Assigned totals of the given later months (what they take from this month). */
export function assignedAheadCents(future: Pick<FutureMonth, 'assignedCents'>[]): number {
  let run = 0;
  let d = 0;
  for (const f of future) {
    run += f.assignedCents;
    if (run > d) d = run;
  }
  return d;
}

export interface AssignOutcome {
  /** Klaar om toe te wijzen of this month after the change (exact: the change leaves D alone). */
  readyToAssignCents: number;
  assignedInFutureCents: number;
  /** The later months with their Klaar om toe te wijzen after the change. */
  future: FutureMonth[];
  /** First later month that goes negative or further negative because of the change; null when none. */
  futureShortfall: { month: string; readyToAssignCents: number; beforeCents: number } | null;
}

/**
 * What new Assigned values for some categories of month m do to Klaar om toe te wijzen, with the spec
 * formula RTA = X − min(D, max(0, X)) instead of "RTA − total" (which is wrong when money is assigned ahead).
 *
 * This month is exact: X(m) = RTA + vooruit toegewezen, and only A(m) changes. Later months move by the same
 * amount (minus any change in this month's cash overspending, which is deducted next month). Their X is
 * taken from the server's RTA where that is unambiguous (RTA ≠ 0, or the last month where D = 0) and walked
 * back from the next month otherwise, assuming no income or overspending in later months.
 */
export function outcomeOfChanges(m: BudgetMonthResponse, changes: Array<{ categoryId: number; toCents: number; fromCents?: number }>): AssignOutcome {
  const rows = new Map<number, BudgetCategoryRow>();
  for (const g of m.groups) for (const c of g.categories) rows.set(c.id, c);
  let delta = 0;
  let cashDelta = 0;
  for (const ch of changes) {
    const row = rows.get(ch.categoryId);
    const from = row?.assignedCents ?? ch.fromCents ?? 0;
    const d = ch.toCents - from;
    delta += d;
    if (row) cashDelta += Math.max(0, -(row.availableCents + d)) - Math.max(0, -row.availableCents);
  }
  const x = m.readyToAssignCents + m.rta.assignedInFutureCents - delta;
  const d = assignedAheadCents(m.future);
  const assignedInFutureCents = Math.min(d, Math.max(0, x));
  const readyToAssignCents = x - assignedInFutureCents;

  // Later months: reconstruct X(k), then shift it by what this month gives or takes from next month on.
  const n = m.future.length;
  const ahead: number[] = new Array(n).fill(0);
  for (let i = n - 2; i >= 0; i--) ahead[i] = assignedAheadCents(m.future.slice(i + 1));
  const xs: number[] = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    const f = m.future[i];
    if (i === n - 1 || f.readyToAssignCents < 0) xs[i] = f.readyToAssignCents;
    else if (f.readyToAssignCents > 0) xs[i] = f.readyToAssignCents + ahead[i];
    else xs[i] = Math.max(0, Math.min(ahead[i], xs[i + 1] + m.future[i + 1].assignedCents));
  }
  const shift = delta + cashDelta;
  const future = m.future.map((f, i) => {
    if (shift === 0) return f;
    const xi = xs[i] - shift;
    const rta = xi - Math.min(ahead[i], Math.max(0, xi));
    return rta === f.readyToAssignCents ? f : { ...f, readyToAssignCents: rta === 0 ? 0 : rta };
  });
  let shortfall: AssignOutcome['futureShortfall'] = null;
  for (let i = 0; i < n; i++) {
    const after = future[i].readyToAssignCents;
    if (after < 0 && after < m.future[i].readyToAssignCents) {
      shortfall = { month: future[i].month, readyToAssignCents: after, beforeCents: m.future[i].readyToAssignCents };
      break;
    }
  }
  return { readyToAssignCents: readyToAssignCents === 0 ? 0 : readyToAssignCents, assignedInFutureCents, future, futureShortfall: shortfall };
}

// ---------- optimistic updates ----------

function stateFor(row: BudgetCategoryRow): EnvelopeState {
  if (row.availableCents < 0) return 'overspent';
  if (categoryNeed(row) > 0) return 'underfunded';
  if (row.availableCents > 0 || targetMet(row)) return 'funded';
  return 'zero';
}

/** required − funded for the target's month (null when the target never asks for money this month). */
function shortfallRaw(row: BudgetCategoryRow, month: Pick<BudgetMonthResponse, 'month' | 'currentMonth'>): number | null {
  const t = row.target;
  const p = row.progress;
  if (!t || !p) return null;
  if (t.type === 'balance') return t.dueDate ? p.requiredCents - row.assignedCents : null;
  const cadence = t.cadence ?? 'monthly';
  if (cadence === 'monthly' || cadence === 'weekly') {
    const carry = t.behavior === 'refill' && month.month <= month.currentMonth ? row.carryCents : 0;
    return p.requiredCents - (carry + row.assignedCents);
  }
  return p.requiredCents - row.assignedCents;
}

/**
 * Applies a new Assigned value to a cached month without waiting for the server (optimistic update).
 * Exact for Available, totals, RTA (with money assigned ahead, §4) and the target shortfall of the month;
 * later months are estimated (outcomeOfChanges). The server response replaces it.
 */
export function applyAssignedLocally(m: BudgetMonthResponse, categoryId: number, assignedCents: number): BudgetMonthResponse {
  const outcome = outcomeOfChanges(m, [{ categoryId, toCents: assignedCents }]);
  let delta = 0;
  const groups = m.groups.map((g) => {
    if (!g.categories.some((c) => c.id === categoryId)) return g;
    const categories = g.categories.map((c) => {
      if (c.id !== categoryId) return c;
      delta = assignedCents - c.assignedCents;
      const availableCents = c.availableCents + delta;
      let progress = c.progress;
      const raw = shortfallRaw(c, m);
      if (progress && raw !== null) {
        const nextRaw = raw - delta;
        const required = progress.requiredCents;
        const monthly = c.target?.type === 'need' && (c.target.cadence ?? 'monthly') !== 'yearly' && c.target.cadence !== 'custom';
        progress = {
          ...progress,
          underfundedCents: progress.snoozed ? 0 : Math.max(0, nextRaw),
          overfundedCents: monthly ? Math.max(0, -nextRaw) : progress.overfundedCents,
          pct: monthly && required > 0 ? Math.max(0, Math.min(1, (required - nextRaw) / required)) : progress.pct,
        };
      } else if (progress && c.target?.type === 'balance' && c.target.amountCents > 0) {
        progress = { ...progress, pct: Math.max(0, Math.min(1, availableCents / c.target.amountCents)) };
      }
      const next: BudgetCategoryRow = { ...c, assignedCents, availableCents, cashOverspentCents: Math.max(0, -availableCents), progress };
      next.state = stateFor(next);
      return next;
    });
    return { ...g, categories, assignedCents: g.assignedCents + delta, availableCents: g.availableCents + delta };
  });
  if (delta === 0) return m;
  const underfundedTotalCents = groups.reduce((s, g) => s + groupNeed(g), 0);
  return {
    ...m,
    groups,
    readyToAssignCents: outcome.readyToAssignCents,
    rta: { ...m.rta, assignedCents: m.rta.assignedCents + delta, assignedInFutureCents: outcome.assignedInFutureCents },
    future: outcome.future,
    totals: { ...m.totals, assignedCents: m.totals.assignedCents + delta, availableCents: m.totals.availableCents + delta },
    underfundedTotalCents,
  };
}

// ---------- targets ----------

export const STRATEGY_LABELS: Record<AutoAssignStrategy, string> = {
  underfunded: 'Nog nodig',
  assigned_last_month: 'Zelfde als vorige maand',
  spent_last_month: 'Besteed vorige maand',
  average_assigned: 'Gemiddeld toegewezen',
  average_spent: 'Gemiddeld besteed',
  reduce_overfunding: 'Te veel terug',
  reset_available: 'Beschikbaar terug naar nul',
  reset_assigned: 'Toegewezen op nul',
};

export const STRATEGY_HINTS: Record<AutoAssignStrategy, string> = {
  underfunded: 'Vult doelen en overbesteding aan, in volgorde van vervaldatum',
  assigned_last_month: 'Hetzelfde bedrag als vorige maand toewijzen',
  spent_last_month: 'Toewijzen wat je vorige maand hebt uitgegeven',
  average_assigned: 'Gemiddelde van de afgelopen maanden (max. 12)',
  average_spent: 'Gemiddelde uitgaven van de afgelopen maanden (max. 12)',
  reduce_overfunding: 'Wat boven je doelen uitkomt terug naar Klaar om toe te wijzen',
  reset_available: 'Ongebruikt geld terug naar Klaar om toe te wijzen',
  reset_assigned: 'Alles wat deze maand is toegewezen terugzetten',
};

/** Strategies in the order the menus show them. */
export const STRATEGIES: AutoAssignStrategy[] = [
  'underfunded', 'assigned_last_month', 'spent_last_month', 'average_assigned', 'average_spent', 'reduce_overfunding', 'reset_available', 'reset_assigned',
];

/** Same rule as the server (autoassign.ts, docs/BUDGET.md §7): reset_available is refused in future months only. */
export function strategyAllowed(s: AutoAssignStrategy, m: Pick<BudgetMonthResponse, 'month' | 'currentMonth'>): boolean {
  return s !== 'reset_available' || m.month <= m.currentMonth;
}

// ---------- RTA breakdown ----------

export interface BreakdownRow { key: string; label: string; cents: number; sub?: string }

/**
 * Lines of "Hoe komt dit bedrag tot stand?" (docs/BUDGET.md §4), ending before the total. 'Saldocorrecties'
 * (rta.adjustmentCents, its own line and not part of incomeCents) only shows when non-zero.
 */
export function rtaBreakdownRows(m: Pick<BudgetMonthResponse, 'month' | 'startMonth' | 'rta'>): BreakdownRow[] {
  const b = m.rta;
  const adj = b.adjustmentCents ?? 0;
  const prev = addMonths(m.month, -1);
  const z = (c: number) => (c === 0 ? 0 : c); // no "€ -0,00"
  const rows: BreakdownRow[] = [];
  if (m.month !== m.startMonth || b.leftoverCents !== 0) rows.push({ key: 'leftover', label: `Over van ${fmtMonth(prev).split(' ')[0]}`, cents: z(b.leftoverCents) });
  // Income without a category does not count yet (Overzicht does show it): say so under the line, so "Inkomsten
  // € 0,00" next to a salary that is still uncategorised explains itself.
  const incomeSubs = [
    b.startingBalanceCents !== 0 ? `waarvan startsaldo ${formatCents(b.startingBalanceCents)}` : null,
    (b.uncategorizedIncomeCents ?? 0) > 0 ? `nog ${formatCents(b.uncategorizedIncomeCents!)} zonder categorie, telt mee na indelen` : null,
  ].filter((x): x is string => x !== null);
  rows.push({ key: 'income', label: 'Inkomsten', cents: z(b.incomeCents), sub: incomeSubs.length > 0 ? incomeSubs.join(' · ') : undefined });
  if (adj !== 0) rows.push({ key: 'adjustment', label: 'Saldocorrecties', cents: z(adj), sub: 'saldo aangepast zonder transactie' });
  if (b.cashOverspentPrevCents !== 0) rows.push({ key: 'overspent', label: `Overbesteed in ${fmtMonthShort(prev)}`, cents: z(-b.cashOverspentPrevCents) });
  rows.push({ key: 'assigned', label: `Toegewezen in ${fmtMonthShort(m.month)}`, cents: z(-b.assignedCents) });
  if (b.assignedInFutureCents !== 0) rows.push({ key: 'ahead', label: 'Vooruit toegewezen', cents: z(-b.assignedInFutureCents) });
  return rows;
}

/**
 * Dutch one-line summary of a target for the editor's live preview and suggestions. Same wording as the
 * server's label (server/budget/targets.ts targetLabel), e.g. '€ 62 per maand op de 27e',
 * 'Aanvullen tot € 150 per maand', '€ 600 per jaar, uiterlijk december', 'Saldo € 5.000 voor juni 2027'.
 */
export function describeTarget(t: TargetInput): string {
  if (!(t.amountCents > 0)) return 'Vul een bedrag in';
  const amount = eur(t.amountCents);
  const monthName = (d: string) => MONTHS_LONG[Number(d.slice(5, 7)) - 1] ?? '';
  if (t.type === 'balance') return t.dueDate ? `Saldo ${amount} voor ${monthName(t.dueDate)} ${t.dueDate.slice(0, 4)}` : `Saldo ${amount}`;
  const what = t.behavior === 'refill' ? `Aanvullen tot ${amount}` : amount;
  const cadence = t.cadence ?? 'monthly';
  if (cadence === 'weekly') return `${what} per week op ${WEEKDAYS_LONG[(((t.day ?? 0) % 7) + 7) % 7]}`;
  if (cadence === 'monthly') return t.day ? `${what} per maand op de ${t.day}e` : `${what} per maand`;
  const n = cadence === 'yearly' ? 12 : Math.max(1, Math.trunc(t.everyN ?? 1));
  const every = n === 12 ? 'per jaar' : n === 1 ? 'per maand' : n % 12 === 0 ? `elke ${n / 12} jaar` : `elke ${n} maanden`;
  if (!t.dueDate) return `${what} ${every}`;
  if (t.repeat === false) return `${what} uiterlijk ${monthName(t.dueDate)} ${t.dueDate.slice(0, 4)}`;
  if (n === 1) return `${what} per maand, uiterlijk de ${Number(t.dueDate.slice(8, 10))}e`;
  return `${what} ${every}, uiterlijk ${monthName(t.dueDate)}`;
}

/** Validation message for a target form (Dutch), or null when it can be saved. */
export function targetError(t: TargetInput): string | null {
  if (!(t.amountCents > 0)) return 'Vul een bedrag groter dan nul in';
  if (t.type === 'need') {
    if ((t.cadence === 'yearly' || t.cadence === 'custom') && !t.dueDate) return 'Kies een datum';
    if ((t.cadence === 'yearly' || t.cadence === 'custom') && !isValidDate(t.dueDate)) return 'Kies een geldige datum';
    if (t.cadence === 'custom' && !(Number.isInteger(t.everyN) && (t.everyN ?? 0) >= 1 && (t.everyN ?? 0) <= 120)) return 'Kies hoe vaak (1 tot 120 maanden)';
    if (t.cadence === 'weekly' && (t.day == null || t.day < 0 || t.day > 6)) return 'Kies een dag van de week';
    if (t.cadence === 'monthly' && t.day != null && !(Number.isInteger(t.day) && t.day >= 1 && t.day <= 31)) return 'Kies een dag van 1 tot 31';
  } else if (t.dueDate && !isValidDate(t.dueDate)) {
    return 'Kies een geldige datum';
  }
  return null;
}

// ---------- months ----------

/** Months to offer as start month: next month, the current month and `back` months before it (newest first). */
export function startMonthOptions(today: string, back = 24): string[] {
  const cur = monthOf(today);
  const out: string[] = [addMonths(cur, 1)];
  for (let k = 0; k <= back; k++) out.push(addMonths(cur, -k));
  return out;
}

/** Previous/next navigable month, or null at the edges of `months`. */
export function neighbourMonth(months: string[], month: string, dir: -1 | 1): string | null {
  if (months.length === 0) return addMonths(month, dir);
  const next = addMonths(month, dir);
  if (next < months[0] || next > months[months.length - 1]) return null;
  return next;
}

// ---------- desktop keyboard shortcuts (↑/↓, Enter, Esc, ⌘Z / ⌘⇧Z) ----------

/**
 * Layers that own the keyboard while they are open: modal sheets (<dialog>) and the portalled glass menus
 * (ToolbarMenu and the period menus are a div[role=menu], not a dialog, with their own ↑/↓/Esc/Enter).
 */
export const KEY_OVERLAY_SELECTOR = 'dialog[open], .glass-menu, [role="menu"]';

/** Controls that act on Enter themselves (buttons, links, menu items, options, …). */
export const KEY_CONTROL_SELECTOR = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="radio"], [role="tab"], [role="switch"]';

/**
 * Where the focus is for the shortcuts: in a text field ('typing'), on the name button of the selected table row
 * ('row': Enter edits its Toegewezen), on another control that acts on Enter itself ('control'), or nowhere special.
 */
export type KeyFocus = 'typing' | 'row' | 'control' | 'free';

/** The part of an Element the shortcuts look at (structural, so it can be tested without a DOM). */
export interface KeyTarget { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown }

export function keyFocus(t: KeyTarget | null | undefined, selectedId: number | null): KeyFocus {
  if (!t) return 'free';
  const tag = (t.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) return 'typing';
  if (typeof t.closest !== 'function') return 'free';
  if (selectedId !== null && t.closest(`#bt-${selectedId} .trw-name`)) return 'row';
  return t.closest(KEY_CONTROL_SELECTOR) ? 'control' : 'free';
}

export type BudgetKeyAction = 'undo' | 'redo' | 'next' | 'prev' | 'edit' | 'close';

/**
 * What a keydown does on the desktop budget, or null to leave the key alone (the handler sits on window, so every
 * key of the page passes here last). It steps aside when another handler took the key (defaultPrevented), while a
 * sheet or a glass menu is open, while typing, and for Enter on a focused control: that key activates the control.
 */
export function budgetKeyAction(
  e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; defaultPrevented?: boolean },
  ctx: { overlay: boolean; focus: KeyFocus; selected: boolean; editable: boolean; rows: number },
): BudgetKeyAction | null {
  if (e.defaultPrevented || ctx.overlay) return null;
  const typing = ctx.focus === 'typing';
  const mod = !!(e.metaKey || e.ctrlKey);
  if (mod && (e.key === 'z' || e.key === 'Z' || e.key === 'y')) {
    if (typing || !ctx.editable) return null;
    return e.key === 'y' || e.shiftKey ? 'redo' : 'undo';
  }
  if (typing || mod || e.altKey) return null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return ctx.rows > 0 ? (e.key === 'ArrowDown' ? 'next' : 'prev') : null;
  if (e.key === 'Enter') return ctx.selected && ctx.editable && ctx.focus !== 'control' ? 'edit' : null;
  if (e.key === 'Escape') return ctx.selected ? 'close' : null;
  return null;
}

// ---------- undo ----------

/**
 * Body of POST /api/budget/undo: the month on screen (the response shows it) and, when the undo comes from a
 * toast, the group that toast names, so the server can refuse when something newer is active.
 */
export function undoBody(month: string | null, groupId?: string | null): { month: string | null; groupId?: string } {
  return groupId ? { month, groupId } : { month };
}

// ---------- moves history ----------

export function moveKindLabel(kind: string): string {
  if (kind.startsWith('auto:')) {
    const s = kind.slice(5) as AutoAssignStrategy;
    return `Automatisch: ${STRATEGY_LABELS[s] ?? s}`;
  }
  switch (kind) {
    case 'assign': return 'Toegewezen';
    case 'move': return 'Verplaatst';
    case 'import': return 'Geïmporteerd';
    case 'undo': return 'Ongedaan gemaakt';
    case 'redo': return 'Opnieuw gedaan';
    case 'reset': return 'Teruggezet';
    case 'delete': return 'Categorie verwijderd';
    default: return kind;
  }
}

/** 'assign'-like moves (from or to Klaar om toe te wijzen) vs moves between categories. */
export function moveIsAssign(kind: string): boolean {
  return kind !== 'move';
}
