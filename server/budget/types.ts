// Internal types of the budget engine (docs/BUDGET.md). The HTTP contract lives in shared/types.ts.
// Money is integer cents; months are 'YYYY-MM'.
import type { Target, TargetProgress } from '../../shared/types.ts';

export interface BudgetGroupMeta {
  id: number;
  name: string;
  sortOrder: number;
}

export interface BudgetCategoryMeta {
  id: number;
  groupId: number;
  name: string;
  color: string;
  note: string | null;
  hidden: boolean;
  sortOrder: number;
}

/** Everything the month chain needs, loaded once from the database by loadBudgetData (or built by hand in tests). */
export interface BudgetData {
  today: string;
  /** Month of `today`. */
  currentMonth: string;
  /** Effective first budget month: the setting, else the earliest allocation month; null = nothing yet. */
  startMonth: string | null;
  /** True when the `budget_start_month` setting exists (onboarding done). */
  startSet: boolean;
  /** Σ balances of budget accounts on the day before the start month (enters Inc of the start month). */
  openingBalanceCents: number;
  /** Expense groups in display order. */
  groups: BudgetGroupMeta[];
  /** Expense categories (hidden included) in display order: group sort order, then category sort order and name. */
  categories: BudgetCategoryMeta[];
  /** Income-group amounts per month (the opening balance is not included here). */
  income: Map<string, number>;
  /**
   * Balance adjustments per month s..current (non-zero only, §4): the change of Σ balanceOn over the budget
   * accounts (month end; today for the current month) minus every non-neutral row the engine counted that month.
   * Later balance snapshots and mirrored savings legs land here. Optional so hand-built data can leave it out.
   */
  adjustments?: Map<string, number>;
  /** Expense activity per month per category. */
  activity: Map<string, Map<number, number>>;
  /** Activity of the pseudo-envelope U (Niet gecategoriseerd) per month, with the number of rows. */
  /** Per month: uncategorised activity (cents, rows) and, part of it, money in without a category (`inflow`:
   *  positive rows that are not transfers; income that only counts towards RTA once it gets an income category). */
  uncategorized: Map<string, { cents: number; count: number; inflow: number }>;
  /** Assigned per month per expense category (months >= start, non-zero values only). */
  allocations: Map<string, Map<number, number>>;
  /** Targets of expense categories. */
  targets: Map<number, Target>;
  /** Snoozed targets, keyed `${categoryId}:${month}`. */
  snoozes: Set<string>;
}

/** One envelope in one month (docs/BUDGET.md §3). */
export interface EnvelopeMonth {
  carry: number;
  assigned: number;
  activity: number;
  available: number;
  /** max(0, -available). */
  cashOverspent: number;
}

export interface CategoryMonth extends EnvelopeMonth {
  categoryId: number;
  /** Target evaluation for this month (null without a target). */
  progress: TargetProgress | null;
  /** Category need: max(0, underfunded) + max(0, -available) (§6). */
  need: number;
}

export interface UncategorizedMonth extends EnvelopeMonth {
  /** Number of uncategorised rows in the month. */
  count: number;
}

/** One month of the chain. Letters follow docs/BUDGET.md §4. */
export interface MonthComputation {
  month: string;
  categories: Map<number, CategoryMonth>;
  /** The pseudo-envelope U. */
  uncategorized: UncategorizedMonth;
  /** Inc(m): income-category amounts plus the balance adjustment, plus the opening balance in the start month. */
  inc: number;
  /** Part of `inc`: the opening balance (start month only). */
  startingBalance: number;
  /** Part of `inc`: the balance adjustment adj(m) ("Saldocorrecties"). */
  adjustment: number;
  /** A(m) = Σ assigned. */
  a: number;
  /** CashOS(m) = Σ cash overspending, U included. */
  cashOS: number;
  /** X(m-1): "Over van vorige maand". */
  leftover: number;
  /** CashOS(m-1). */
  cashOSPrev: number;
  /** X(m) = X(m-1) + Inc(m) - CashOS(m-1) - A(m). */
  x: number;
  /** D(m): prefix maximum of future assignments (>= 0). */
  d: number;
  /** min(D(m), max(0, X(m))): "Vooruit toegewezen". */
  assignedInFuture: number;
  /** RTA(m) = X(m) - assignedInFuture. */
  rta: number;
}

export interface BudgetComputation {
  data: BudgetData;
  /** First month of the chain (the start month, or the current month when the budget has not started). */
  startMonth: string;
  currentMonth: string;
  today: string;
  /** Last month of the chain: max(throughMonth, furthest allocation month, start). */
  endMonth: string;
  /** Furthest month with a (non-zero) allocation, or null. */
  furthestAllocationMonth: string | null;
  /** Months of the chain in order. */
  monthList: string[];
  months: Map<string, MonthComputation>;
}
