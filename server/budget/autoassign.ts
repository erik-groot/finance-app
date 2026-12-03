// Auto-assign (Automatisch toewijzen, docs/BUDGET.md §7). Pure: plans new Assigned values for one month from a
// computed budget; the store applies them as one undoable budget_moves group.
//
// Scope: the given categoryIds (hidden ones included), otherwise every non-hidden expense category.
// `underfunded` adds each category's need (overspending + target shortfall) in tiers until RTA(m) runs out;
// the category where it runs out gets a partial amount. With explicit categoryIds every selected category is
// funded in full, even when RTA goes negative. Tiers:
//   1. overspent categories (cover and fund the target), display order;
//   2. needs due on a specific date this month (weekly per week, monthly with a day, yearly/custom due this
//      month, dated balance targets due this month or earlier), by due date;
//   3. end-of-month monthly targets, display order;
//   4. later-due yearly/custom and dated balance targets, by due date.
// Ties follow display order. All other strategies SET Assigned to a value; categories that would not change
// are left out of the plan.
import type { AutoAssignStrategy, Target } from '../../shared/types.ts';
import { addMonths, isValidMonth, monthOf } from '../../shared/dates.ts';
import { computeBudget } from './engine.ts';
import { weekdayDates } from './targets.ts';
import type { BudgetComputation, CategoryMonth, MonthComputation } from './types.ts';

export interface AutoAssignChange {
  categoryId: number;
  fromCents: number;
  toCents: number;
}

export interface AutoAssignOptions {
  /** Explicit selection; null/undefined/empty = all non-hidden expense categories. */
  categoryIds?: number[] | null;
}

export const AUTO_ASSIGN_STRATEGIES: readonly AutoAssignStrategy[] = [
  'underfunded', 'assigned_last_month', 'spent_last_month', 'average_assigned', 'average_spent',
  'reduce_overfunding', 'reset_available', 'reset_assigned',
];

function refused(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Round half away from zero (cents). */
function roundCents(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

export function planAutoAssign(
  computed: BudgetComputation,
  month: string,
  strategy: AutoAssignStrategy,
  opts: AutoAssignOptions = {},
): AutoAssignChange[] {
  if (!AUTO_ASSIGN_STRATEGIES.includes(strategy)) throw refused('Onbekende manier van automatisch toewijzen.');
  if (!isValidMonth(month)) throw refused('Ongeldige maand');
  if (strategy === 'reset_available' && month > computed.currentMonth) {
    throw refused('Beschikbaar terugzetten kan niet in een toekomstige maand.');
  }
  // A month past the end of the chain (no allocations that far yet): extend the chain to it.
  const comp = month > computed.endMonth ? computeBudget(computed.data, month) : computed;
  const mc = comp.months.get(month);
  if (!mc) return [];                                    // before the start month: nothing counts there

  const explicit = Array.isArray(opts.categoryIds) && opts.categoryIds.length > 0;
  const selected = explicit ? new Set(opts.categoryIds) : null;
  const scope = comp.data.categories.filter((c) => (selected ? selected.has(c.id) : !c.hidden));
  const newValue = new Map<number, number>();

  const prev = addMonths(month, -1);
  const prevMonth = comp.months.get(prev);
  const cat = (m: MonthComputation | undefined, id: number): CategoryMonth | undefined => m?.categories.get(id);

  switch (strategy) {
    case 'underfunded': {
      const add = planUnderfunded(comp, mc, scope.map((c) => c.id), explicit);
      for (const [id, amount] of add) newValue.set(id, mc.categories.get(id)!.assigned + amount);
      break;
    }
    case 'assigned_last_month':
      for (const c of scope) newValue.set(c.id, cat(prevMonth, c.id)?.assigned ?? 0);
      break;
    case 'spent_last_month':
      for (const c of scope) newValue.set(c.id, Math.max(0, -(cat(prevMonth, c.id)?.activity ?? 0)));
      break;
    case 'average_assigned':
    case 'average_spent': {
      const spent = strategy === 'average_spent';
      const lo = addMonths(month, -12) > comp.startMonth ? addMonths(month, -12) : comp.startMonth;
      for (const c of scope) {
        // Window k..m-1 with k = max(first month with an assignment (or activity), m-12, start).
        let first: string | null = null;
        for (const m of comp.monthList) {
          if (m >= month) break;
          const cm = cat(comp.months.get(m), c.id);
          if (cm && (cm.assigned !== 0 || (spent && cm.activity !== 0))) {
            first = m;
            break;
          }
        }
        if (first === null) continue;
        const k = first > lo ? first : lo;
        let sum = 0;
        let n = 0;
        for (let m = k; m < month; m = addMonths(m, 1)) {
          const cm = cat(comp.months.get(m), c.id);
          sum += spent ? Math.max(0, -(cm?.activity ?? 0)) : cm?.assigned ?? 0;
          n++;
        }
        if (n > 0) newValue.set(c.id, roundCents(sum / n));
      }
      break;
    }
    case 'reduce_overfunding':
      for (const c of scope) {
        const cm = mc.categories.get(c.id)!;
        const over = cm.progress?.overfundedCents ?? 0;
        if (over > 0) newValue.set(c.id, cm.assigned - over);
      }
      break;
    case 'reset_available':
      for (const c of scope) {
        const cm = mc.categories.get(c.id)!;
        if (cm.available > 0) newValue.set(c.id, cm.assigned - cm.available);
      }
      break;
    case 'reset_assigned':
      for (const c of scope) newValue.set(c.id, 0);
      break;
  }

  const out: AutoAssignChange[] = [];
  for (const c of scope) {
    if (!newValue.has(c.id)) continue;
    const from = mc.categories.get(c.id)!.assigned;
    const to = newValue.get(c.id)!;
    if (to !== from) out.push({ categoryId: c.id, fromCents: from, toCents: to });
  }
  return out;
}

interface NeedEntry {
  tier: number;
  date: string;
  order: number;
  seq: number;
  categoryId: number;
  amount: number;
}

/** Amount to add per category for the underfunded strategy. */
function planUnderfunded(comp: BudgetComputation, mc: MonthComputation, ids: number[], explicit: boolean): Map<number, number> {
  const month = mc.month;
  const order = new Map(comp.data.categories.map((c, i) => [c.id, i]));
  const entries: NeedEntry[] = [];
  for (const id of ids) {
    const cm = mc.categories.get(id);
    if (!cm || cm.need <= 0) continue;
    const base = { order: order.get(id) ?? 0, categoryId: id };
    const target = comp.data.targets.get(id);
    const p = cm.progress;
    if (cm.available < 0 || !target || !p) {
      entries.push({ ...base, tier: 1, date: '', seq: 0, amount: cm.need });
      continue;
    }
    const due = p.dueDate ?? '';
    if (target.type === 'balance') {
      entries.push({ ...base, tier: due !== '' && monthOf(due) <= month ? 2 : 4, date: due, seq: 0, amount: cm.need });
      continue;
    }
    const cadence = target.cadence ?? 'monthly';
    if (cadence === 'weekly') {
      weeklyInstances(target, cm, month, comp.currentMonth).forEach((w, seq) => {
        if (w.amount > 0) entries.push({ ...base, tier: 2, date: w.date, seq, amount: w.amount });
      });
    } else if (cadence === 'monthly') {
      entries.push({ ...base, tier: target.day !== null ? 2 : 3, date: due, seq: 0, amount: cm.need });
    } else {
      const dueThisMonth = due !== '' && monthOf(due) <= month;
      entries.push({ ...base, tier: dueThisMonth ? 2 : 4, date: due, seq: 0, amount: cm.need });
    }
  }
  entries.sort((a, b) => a.tier - b.tier || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.order - b.order || a.seq - b.seq);

  const add = new Map<number, number>();
  let remaining = explicit ? Number.POSITIVE_INFINITY : mc.rta;
  for (const e of entries) {
    if (remaining <= 0) break;
    const give = Math.min(e.amount, remaining);
    add.set(e.categoryId, (add.get(e.categoryId) ?? 0) + give);
    remaining -= give;
  }
  return add;
}

/** The unfunded part of each week of a weekly target (sums to the category's need). */
function weeklyInstances(t: Target, cm: CategoryMonth, month: string, currentMonth: string): Array<{ date: string; amount: number }> {
  const dates = weekdayDates(month, t.day ?? 0);
  const per = t.amountCents;
  const funded = t.behavior === 'refill' && month <= currentMonth ? cm.carry + cm.assigned : cm.assigned;
  const out = dates.map((date, i) => ({ date, amount: Math.min(per, Math.max(0, per * (i + 1) - funded)) }));
  const sum = out.reduce((s, w) => s + w.amount, 0);
  if (out.length > 0 && cm.need > sum) out[0].amount += cm.need - sum;
  else if (out.length > 0 && cm.need < sum) {
    // Never plan more than the need (e.g. a snoozed shortfall): trim from the last weeks.
    let excess = sum - cm.need;
    for (let i = out.length - 1; i >= 0 && excess > 0; i--) {
      const cut = Math.min(out[i].amount, excess);
      out[i].amount -= cut;
      excess -= cut;
    }
  }
  return out;
}

