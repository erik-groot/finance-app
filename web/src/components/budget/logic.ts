// Pure helpers for the budget screen (no DOM, no signals), so they are unit testable in Node.
// Rules live in docs/BUDGET.md; the server computes the numbers, this file only shapes them for the UI.
import type {
  AutoAssignStrategy, BudgetCategoryRow, BudgetGroupRow, BudgetMonthResponse, EnvelopeState, TargetInput,
} from '../../../../shared/types.ts';
import { addMonths, isValidDate, isValidMonth, monthOf } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { fmtMonth, fmtMonthShort, MONTHS_LONG, WEEKDAYS_LONG } from '../../lib/format.ts';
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

export interface ProgressParts { spent: number; left: number; over: number; tone: 'pos' | 'warn' | 'neg' | 'none' }

/**
 * Progress bar geometry (fractions of the bar), after YNAB's progress bars: light = spent, dark = still
 * available, red = spent beyond the money that was there. With a monthly/weekly need the bar spans the
 * month's need (set aside: carry + need, like YNAB's two sections); yearly/custom and balance targets show
 * the funded share of the whole target. A snoozed target spans the money of the month.
 * Returns null when there is nothing to draw: like YNAB, only categories with a target get a bar (the pill
 * and the hint already tell the state of the others).
 */
export function progressParts(row: Pick<BudgetCategoryRow, 'carryCents' | 'assignedCents' | 'activityCents' | 'availableCents' | 'state' | 'target' | 'progress'>): ProgressParts | null {
  const t = row.target;
  const p = row.progress;
  if (!t || !p) return null;
  const S = Math.max(0, -row.activityCents);
  const F = Math.max(0, row.carryCents + row.assignedCents);
  const active = !p.snoozed;
  const tone: ProgressParts['tone'] = row.state === 'overspent' ? 'neg' : row.state === 'underfunded' ? 'warn' : row.state === 'funded' ? 'pos' : 'none';
  const clamp = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

  let scale = 0;
  if (active && t.type === 'need' && (t.cadence === 'monthly' || t.cadence === 'weekly' || t.cadence === null)) {
    const N = Math.max(0, p.requiredCents);
    scale = t.behavior === 'refill' ? N : Math.max(0, row.carryCents) + N;
  } else if (active) {
    // Yearly / custom / balance: the funded share of the whole target; spending does not reduce progress.
    if (row.availableCents < 0) {
      const total = Math.max(S, 1);
      return { spent: clamp(F / total), left: 0, over: clamp((S - F) / total), tone: 'neg' };
    }
    return { spent: 0, left: clamp(p.pct), over: 0, tone };
  }
  const total = Math.max(scale, F, S);
  if (total <= 0) return active ? { spent: 0, left: 0, over: 0, tone: 'none' } : null;
  return {
    spent: clamp(Math.min(S, F) / total),
    left: clamp(Math.max(0, F - S) / total),
    over: clamp(Math.max(0, S - F) / total),
    tone,
  };
}

// ---------- views ----------

export function matchesView(row: BudgetCategoryRow, view: BudgetView): boolean {
  switch (view) {
    case 'all': return true;
    case 'underfunded': return categoryNeed(row) > 0;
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
export function visibleGroups(groups: BudgetGroupRow[], view: BudgetView): VisibleGroup[] {
  const out: VisibleGroup[] = [];
  for (const g of groups) {
    const rows = g.categories.filter((c) => !c.hidden && matchesView(c, view));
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
  rows.push({ key: 'income', label: 'Inkomsten', cents: z(b.incomeCents), sub: b.startingBalanceCents !== 0 ? `waarvan startsaldo ${formatCents(b.startingBalanceCents)}` : undefined });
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
