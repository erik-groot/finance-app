// Targets (docs/BUDGET.md §6): what a category's target asks for in a month, its progress, the envelope
// state (pill colour) and the Dutch label and hint strings. Pure functions on integer cents.
//
// Need targets ("Nodig voor uitgaven"):
//   - monthly / weekly: the month asks for T (weekly: amount × number of that weekday in the month).
//     Set aside: funded = assigned. Refill: funded = carry + assigned, but a future month ignores the carry.
//   - yearly / custom (every N months): the period ends in the due month D. With `repeat`, due months are
//     D0 + k·N; the period of a later due month starts the month after the previous one. The first period
//     (ending at the stored due date D0) starts at createdMonth, the month the schedule was last defined
//     (server/budget/store.ts upsertTarget). When D0 lies further away than one period that first period is
//     simply longer than N months. The start never depends on the month being evaluated, so it cannot jump
//     mid-period (only a month before createdMonth starts at itself). A one-off target (repeat = false) runs
//     from createdMonth to D0 and asks nothing afterwards: it is then `expired`, never "met", and its pct
//     shows what the final period reached.
//     F_prior = Σ assigned over earlier months of the period (refill: + the carry at period start, unless the
//     period starts in the future). need = ceil((T - F_prior) / n), n = months from m to D inclusive.
//     overfunded = assigned - need (refill: or F_prior + assigned - T when larger).
// Balance targets ("Saldo bereiken van"): without a date never underfunded; with a date
//   need = ceil(max(0, T - (available - assigned)) / n), n = 1 after the due month.
// All divisions round up to whole cents and are recomputed every month, so the last month absorbs the rest.
import type { EnvelopeState, Target, TargetCadence, TargetProgress } from '../../shared/types.ts';
import { addMonths, lastDayOfMonth, monthOf } from '../../shared/dates.ts';

export interface TargetContext {
  /** Month being evaluated. */
  month: string;
  /** Month of today: later months are "future" (no activity, refill ignores the carry). */
  currentMonth: string;
  carry: number;
  assigned: number;
  activity: number;
  available: number;
  /** Snoozed in this month (target_snoozes). */
  snoozed?: boolean;
  /** Σ assigned to this category over the months from..to inclusive (0 when from > to). */
  assignedBetween?: (from: string, to: string) => number;
  /** Carry of this category at the start of an earlier month. */
  carryIn?: (month: string) => number;
}

export const MONTH_NAMES_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const MONTH_SHORT_NL = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
export const WEEKDAY_NAMES_NL = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

// ---------- formatting ----------

/** '€ 62', '€ 5.000', '€ 257,15', '€ -40' (nl-NL grouping and sign position, decimals only when not whole euros). */
export function formatEuro(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  const euros = Math.floor(abs / 100);
  const rest = abs % 100;
  const grouped = String(euros).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const sign = cents < 0 && abs > 0 ? '-' : '';
  return rest === 0 ? `€ ${sign}${grouped}` : `€ ${sign}${grouped},${String(rest).padStart(2, '0')}`;
}

/** '27 dec', with the year when it differs from the year of `relativeToMonth`. */
export function shortDateNl(date: string, relativeToMonth?: string): string {
  const y = date.slice(0, 4);
  const s = `${Number(date.slice(8, 10))} ${MONTH_SHORT_NL[Number(date.slice(5, 7)) - 1]}`;
  return relativeToMonth && relativeToMonth.slice(0, 4) !== y ? `${s} ${y}` : s;
}

function monthNameNl(dateOrMonth: string): string {
  return MONTH_NAMES_NL[Number(dateOrMonth.slice(5, 7)) - 1];
}

// ---------- calendar helpers ----------

/** b - a in whole months. */
export function monthsBetween(a: string, b: string): number {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
}

/** Date of day `day` in `month`, clamped to the month length. */
export function dayInMonth(month: string, day: number): string {
  const last = Number(lastDayOfMonth(month).slice(8, 10));
  const d = Math.min(Math.max(1, Math.trunc(day)), last);
  return `${month}-${String(d).padStart(2, '0')}`;
}

/** All dates in `month` that fall on `weekday` (0 = Sunday .. 6 = Saturday). */
export function weekdayDates(month: string, weekday: number): string[] {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const last = Number(lastDayOfMonth(month).slice(8, 10));
  const wd = ((Math.trunc(weekday) % 7) + 7) % 7;
  const out: string[] = [];
  for (let d = 1 + ((wd - first + 7) % 7); d <= last; d += 7) out.push(`${month}-${String(d).padStart(2, '0')}`);
  return out;
}

/** ceil(a / n) for integers a >= 0, n >= 1. */
function ceilDiv(a: number, n: number): number {
  return a <= 0 ? 0 : Math.floor((a + n - 1) / n);
}

function ratio(funded: number, required: number): number {
  if (required <= 0) return 1;
  return Math.min(1, Math.max(0, funded / required));
}

const cadenceOf = (t: Target): TargetCadence => t.cadence ?? 'monthly';

/** Period length in months of a yearly / custom target. */
export function periodMonths(t: Target): number {
  return cadenceOf(t) === 'yearly' ? 12 : Math.max(1, Math.trunc(t.everyN || 1));
}

/** The stored due date of a yearly / custom target; falls back to the end of its first period. */
function anchorDate(t: Target): string {
  return t.dueDate ?? lastDayOfMonth(addMonths(t.createdMonth, periodMonths(t) - 1));
}

/** True when the target's monthly need has a specific due date (drives the hint suffix and auto-assign tiers). */
export function isDatedTarget(t: Target): boolean {
  if (t.type === 'balance') return t.dueDate !== null;
  const c = cadenceOf(t);
  return c !== 'monthly' || t.day !== null;
}

/** Period of a yearly / custom need target for month m: null when a one-off target is past its due month. */
export function targetPeriod(t: Target, m: string): { start: string; dueMonth: string; dueDate: string } | null {
  const N = periodMonths(t);
  const anchor = anchorDate(t);
  const d0 = monthOf(anchor);
  const day = Number(anchor.slice(8, 10));
  let due: string;
  let start: string;
  if (m > d0) {
    if (!t.repeat) return null;
    const k = Math.ceil(monthsBetween(d0, m) / N);
    due = addMonths(d0, k * N);
    start = addMonths(due, -(N - 1));
  } else {
    // First period: createdMonth .. D0, also when D0 is more than N months away (natural start D0 - N + 1 after
    // createdMonth). Deciding this per month m made the start jump to the natural start mid-period, which
    // forgot the money already set aside and asked for it again (docs/BUDGET.md §6).
    due = d0;
    start = t.createdMonth <= m ? t.createdMonth : m;
  }
  return { start, dueMonth: due, dueDate: dayInMonth(due, day) };
}

// ---------- evaluation ----------

export function evaluateTarget(target: Target, ctx: TargetContext): TargetProgress {
  const T = target.amountCents;
  const m = ctx.month;
  const future = m > ctx.currentMonth;
  const asg = ctx.assigned;
  let required = 0;
  let under = 0;
  let over = 0;
  let overallLeft: number | null = null;
  let pct = 0;
  let dueDate: string | null = null;
  let expired = false;

  if (target.type === 'balance') {
    const avail = ctx.available;
    over = Math.max(0, avail - T);
    overallLeft = Math.max(0, T - avail);
    pct = ratio(avail, T);
    if (target.dueDate) {
      const dueMonth = monthOf(target.dueDate);
      const n = m <= dueMonth ? monthsBetween(m, dueMonth) + 1 : 1;
      required = ceilDiv(Math.max(0, T - (avail - asg)), n);
      under = Math.max(0, required - asg);
      dueDate = target.dueDate;
    }
  } else {
    const cadence = cadenceOf(target);
    const refill = target.behavior === 'refill';
    if (cadence === 'monthly' || cadence === 'weekly') {
      const funded = refill && !future ? ctx.carry + asg : asg;
      let instances: string[] = [];
      if (cadence === 'weekly') {
        instances = weekdayDates(m, target.day ?? 0);
        required = T * instances.length;
      } else {
        required = T;
        dueDate = target.day !== null ? dayInMonth(m, target.day) : lastDayOfMonth(m);
      }
      under = Math.max(0, required - funded);
      over = Math.max(0, funded - required);
      pct = ratio(funded, required);
      if (cadence === 'weekly') {
        // The first week that is not fully funded yet.
        const idx = under > 0 && T > 0 ? Math.min(instances.length - 1, Math.floor(Math.max(0, funded) / T)) : 0;
        dueDate = instances[idx] ?? null;
      }
    } else {
      const period = targetPeriod(target, m);
      if (period === null) {
        // One-off target past its due month: nothing more is asked, so anything assigned is more than needed.
        // It is expired, not "met": pct shows what its final period actually reached (0 when never funded).
        const due = anchorDate(target);
        const last = targetPeriod(target, monthOf(due))!;
        let reached = ctx.assignedBetween ? ctx.assignedBetween(last.start, last.dueMonth) : 0;
        if (refill && last.start <= ctx.currentMonth && ctx.carryIn) reached += ctx.carryIn(last.start);
        pct = ratio(reached, T);
        overallLeft = 0;
        over = Math.max(0, asg);
        dueDate = due;
        expired = true;
      } else {
        const n = monthsBetween(m, period.dueMonth) + 1;
        const priorAssigned = period.start < m && ctx.assignedBetween ? ctx.assignedBetween(period.start, addMonths(m, -1)) : 0;
        let priorCarry = 0;
        if (refill && period.start <= ctx.currentMonth) {
          priorCarry = period.start === m ? ctx.carry : (ctx.carryIn ? ctx.carryIn(period.start) : 0);
        }
        const fPrior = priorAssigned + priorCarry;
        required = ceilDiv(T - fPrior, n);
        under = Math.max(0, required - asg);
        overallLeft = Math.max(0, T - fPrior - asg);
        // overfunded = funded - required (§6): this month's assignment above this month's need. Refill also counts
        // what the period already holds above the target (e.g. a carry at period start larger than T).
        over = Math.max(0, asg - required, refill ? fPrior + asg - T : 0);
        pct = ratio(fPrior + asg, T);
        dueDate = period.dueDate;
      }
    }
  }

  const snoozed = ctx.snoozed === true;
  return {
    label: targetLabel(target),
    requiredCents: required,
    underfundedCents: snoozed ? 0 : under,
    overfundedCents: over,
    overallLeftCents: overallLeft,
    pct,
    snoozed,
    dueDate,
    expired,
  };
}

/** Category need (§6): the target's shortfall plus any overspending. Drives colour, "Nog nodig" and auto-assign. */
export function categoryNeed(progress: TargetProgress | null, available: number): number {
  return Math.max(0, progress?.underfundedCents ?? 0) + Math.max(0, -available);
}

/** Target met for this month (snoozed targets and expired one-off targets are never "met"). */
export function targetMet(p: TargetProgress): boolean {
  return !p.snoozed && !p.expired && p.underfundedCents === 0 && (p.requiredCents > 0 || p.pct >= 1);
}

/** Pill state, in order: overspent → underfunded → funded → zero. */
export function envelopeState(available: number, progress: TargetProgress | null): EnvelopeState {
  if (available < 0) return 'overspent';
  if (categoryNeed(progress, available) > 0) return 'underfunded';
  if (available > 0 || (progress !== null && targetMet(progress))) return 'funded';
  return 'zero';
}

/** Hint line under a category row (Dutch), or null. */
export function envelopeHint(e: {
  available: number;
  assigned: number;
  activity: number;
  month: string;
  target: Target | null;
  progress: TargetProgress | null;
}): string | null {
  if (e.available < 0) return `${formatEuro(-e.available)} te veel uitgegeven`;
  const p = e.progress;
  if (e.target && p) {
    if (p.underfundedCents > 0) {
      const when = isDatedTarget(e.target) && p.dueDate ? ` voor ${shortDateNl(p.dueDate, e.month)}` : '';
      return `${formatEuro(p.underfundedCents)} nodig${when}`;
    }
    if (p.expired) return p.dueDate ? `Einddatum ${shortDateNl(p.dueDate, e.month)} verstreken` : 'Einddatum verstreken';
    if (p.snoozed) return 'Deze maand overgeslagen';
    if (targetMet(p)) return 'Doel gehaald';
    if (p.overallLeftCents !== null && p.overallLeftCents > 0) return `Nog ${formatEuro(p.overallLeftCents)} tot doel`;
    return null;
  }
  if (e.assigned === 0 && e.activity === 0) return null;
  const flow = e.activity > 0 ? `ontvangen ${formatEuro(e.activity)}` : `besteed ${formatEuro(-e.activity)}`;
  return `Toegewezen ${formatEuro(e.assigned)} · ${flow}`;
}

// ---------- label ----------

/** Dutch one-line summary of a target, e.g. '€ 62 per maand op de 27e' or 'Saldo € 5.000 voor juni 2027'. */
export function targetLabel(t: Target): string {
  const amount = formatEuro(t.amountCents);
  if (t.type === 'balance') {
    return t.dueDate ? `Saldo ${amount} voor ${monthNameNl(t.dueDate)} ${t.dueDate.slice(0, 4)}` : `Saldo ${amount}`;
  }
  const what = t.behavior === 'refill' ? `Aanvullen tot ${amount}` : amount;
  const cadence = cadenceOf(t);
  if (cadence === 'weekly') return `${what} per week op ${WEEKDAY_NAMES_NL[(((t.day ?? 0) % 7) + 7) % 7]}`;
  if (cadence === 'monthly') return t.day !== null ? `${what} per maand op de ${t.day}e` : `${what} per maand`;
  const anchor = anchorDate(t);
  if (!t.repeat) return `${what} uiterlijk ${monthNameNl(anchor)} ${anchor.slice(0, 4)}`;
  const n = periodMonths(t);
  if (n === 1) return `${what} per maand, uiterlijk de ${Number(anchor.slice(8, 10))}e`;
  const every = n === 12 ? 'per jaar' : n % 12 === 0 ? `elke ${n / 12} jaar` : `elke ${n} maanden`;
  return `${what} ${every}, uiterlijk ${monthNameNl(anchor)}`;
}

// ---------- row mapping ----------

/** category_targets row -> Target. */
export function rowToTarget(r: Record<string, any>): Target {
  return {
    categoryId: Number(r.category_id),
    type: r.type,
    cadence: r.cadence ?? null,
    everyN: Number(r.every_n ?? 1),
    behavior: r.behavior ?? null,
    amountCents: Number(r.amount_cents),
    day: r.day === null || r.day === undefined ? null : Number(r.day),
    dueDate: r.due_date ?? null,
    repeat: Number(r.repeat ?? 1) === 1,
    createdMonth: r.created_month,
  };
}
