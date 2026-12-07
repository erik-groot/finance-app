// Helpers for the budget tests: synthetic in-memory databases (the repo is public, no real data).
import { openMemoryDb, run, setSetting, type Db } from '../../server/db/db.ts';
import type { AccountType, CategoryKind, Target, TargetInput } from '../../shared/types.ts';
import type { BudgetComputation, BudgetData, CategoryMonth, MonthComputation } from '../../server/budget/types.ts';

export const TODAY = '2026-12-02';

export function budgetDb(): Db {
  return openMemoryDb();
}

let ibanSeq = 0;

/** Account with an explicit on_budget flag (default: budget account unless investment/loan/other). */
export function account(db: Db, a: { name?: string; type?: AccountType; onBudget?: boolean } = {}): number {
  const type = a.type ?? 'checking';
  const onBudget = a.onBudget ?? !['investment', 'loan', 'other'].includes(type);
  const iban = type === 'checking' || type === 'savings' ? `NL00TEST${String(++ibanSeq).padStart(10, '0')}` : null;
  return run(
    db,
    'INSERT INTO accounts (name, type, iban, on_budget) VALUES (?, ?, ?, ?)',
    a.name ?? `Rekening ${ibanSeq}`, type, iban, onBudget ? 1 : 0,
  ).lastInsertRowid;
}

export function group(db: Db, name: string, kind: CategoryKind = 'expense', sortOrder = 0): number {
  return run(db, 'INSERT INTO category_groups (name, kind, sort_order) VALUES (?, ?, ?)', name, kind, sortOrder).lastInsertRowid;
}

export function category(db: Db, groupId: number, name: string, o: { sortOrder?: number; hidden?: boolean; color?: string; note?: string } = {}): number {
  return run(
    db,
    'INSERT INTO categories (group_id, name, color, is_hidden, sort_order, note) VALUES (?, ?, ?, ?, ?, ?)',
    groupId, name, o.color ?? '#8a8f98', o.hidden ? 1 : 0, o.sortOrder ?? 0, o.note ?? null,
  ).lastInsertRowid;
}

export function tx(db: Db, accountId: number, date: string, cents: number, o: {
  categoryId?: number | null; status?: 'booked' | 'pending'; isTransfer?: boolean; transferAccountId?: number | null; description?: string;
} = {}): number {
  const isTransfer = o.isTransfer ?? (o.transferAccountId !== undefined && o.transferAccountId !== null);
  return run(
    db,
    `INSERT INTO transactions (account_id, source, status, booking_date, amount_cents, description, category_id, category_source,
       is_transfer, transfer_account_id)
     VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?)`,
    accountId, o.status ?? 'booked', date, cents, o.description ?? '', o.categoryId ?? null, o.categoryId ? 'manual' : 'none',
    isTransfer ? 1 : 0, o.transferAccountId ?? null,
  ).lastInsertRowid;
}

/** Both legs of an own-account transfer of `cents` from `from` to `to`. */
export function transfer(db: Db, from: number, to: number, date: string, cents: number): void {
  tx(db, from, date, -cents, { transferAccountId: to });
  tx(db, to, date, cents, { transferAccountId: from });
}

/** Set Assigned(c, m). */
export function assign(db: Db, month: string, categoryId: number, cents: number): void {
  run(
    db,
    `INSERT INTO budget_allocations (month, category_id, assigned_cents) VALUES (?, ?, ?)
     ON CONFLICT(month, category_id) DO UPDATE SET assigned_cents = excluded.assigned_cents`,
    month, categoryId, cents,
  );
}

/** Add to Assigned(c, m). */
export function addAssigned(db: Db, month: string, categoryId: number, cents: number): void {
  run(
    db,
    `INSERT INTO budget_allocations (month, category_id, assigned_cents) VALUES (?, ?, ?)
     ON CONFLICT(month, category_id) DO UPDATE SET assigned_cents = assigned_cents + excluded.assigned_cents`,
    month, categoryId, cents,
  );
}

export function setStart(db: Db, month: string): void {
  setSetting(db, 'budget_start_month', month);
}

export function setTarget(db: Db, categoryId: number, t: TargetInput & { createdMonth?: string }): void {
  run(
    db,
    `INSERT OR REPLACE INTO category_targets (category_id, type, cadence, every_n, behavior, amount_cents, day, due_date, repeat, created_month)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    categoryId, t.type, t.cadence ?? null, t.everyN ?? 1, t.behavior ?? (t.type === 'need' ? 'set_aside' : null), t.amountCents,
    t.day ?? null, t.dueDate ?? null, t.repeat === false ? 0 : 1, t.createdMonth ?? '2026-01',
  );
}

export function snooze(db: Db, categoryId: number, month: string): void {
  run(db, 'INSERT INTO target_snoozes (category_id, month) VALUES (?, ?)', categoryId, month);
}

/** Σ booked amounts on budget accounts dated <= today, straight from the raw rows (tests use no snapshots). */
export function budgetBalance(db: Db, today: string): number {
  const r = db.prepare(
    `SELECT COALESCE(SUM(t.amount_cents), 0) AS s FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE a.on_budget = 1 AND t.status = 'booked' AND t.booking_date <= ?`,
  ).get(today) as { s: number };
  return Number(r.s);
}

export function monthOf(comp: BudgetComputation, month: string): MonthComputation {
  const m = comp.months.get(month);
  if (!m) throw new Error(`month ${month} not in chain ${comp.startMonth}..${comp.endMonth}`);
  return m;
}

export function cell(comp: BudgetComputation, month: string, categoryId: number): CategoryMonth {
  const c = monthOf(comp, month).categories.get(categoryId);
  if (!c) throw new Error(`category ${categoryId} not in ${month}`);
  return c;
}

/** Σ available over all categories (hidden included) plus U. */
export function totalAvailable(comp: BudgetComputation, month: string): number {
  const m = monthOf(comp, month);
  let s = m.uncategorized.available;
  for (const c of m.categories.values()) s += c.available;
  return s;
}

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randInt(rnd: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rnd() * (hi - lo + 1));
}

// ---------- pure BudgetData builder (no database) ----------

export interface DataSpec {
  today?: string;
  /** null = not started. Default '2026-11'. */
  start?: string | null;
  opening?: number;
  /** Expense categories in display order. */
  categories: Array<{ id: number; groupId?: number; name?: string; hidden?: boolean }>;
  income?: Record<string, number>;
  activity?: Record<string, Record<number, number>>;
  uncategorized?: Record<string, number>;
  alloc?: Record<string, Record<number, number>>;
  targets?: Array<Partial<Target> & { categoryId: number; amountCents: number }>;
  /** `${categoryId}:${month}` */
  snoozes?: string[];
}

/** Hand-built BudgetData for pure engine / auto-assign tests. */
export function makeData(spec: DataSpec): BudgetData {
  const today = spec.today ?? TODAY;
  const toMap = (o: Record<string, Record<number, number>> | undefined) => {
    const out = new Map<string, Map<number, number>>();
    for (const [m, cats] of Object.entries(o ?? {})) {
      out.set(m, new Map(Object.entries(cats).map(([k, v]) => [Number(k), v])));
    }
    return out;
  };
  const groupIds = [...new Set(spec.categories.map((c) => c.groupId ?? 1))];
  return {
    today,
    currentMonth: today.slice(0, 7),
    startMonth: spec.start === undefined ? '2026-11' : spec.start,
    startSet: spec.start !== null,
    openingBalanceCents: spec.opening ?? 0,
    groups: groupIds.map((id, i) => ({ id, name: `Groep ${id}`, sortOrder: i })),
    categories: spec.categories.map((c, i) => ({
      id: c.id, groupId: c.groupId ?? 1, name: c.name ?? `Categorie ${c.id}`, color: '#8a8f98', note: null, hidden: c.hidden ?? false, sortOrder: i,
    })),
    income: new Map(Object.entries(spec.income ?? {})),
    activity: toMap(spec.activity),
    uncategorized: new Map(Object.entries(spec.uncategorized ?? {}).map(([m, cents]) => [m, { cents, count: cents === 0 ? 0 : 1, inflow: Math.max(0, cents) }])),
    allocations: toMap(spec.alloc),
    targets: new Map((spec.targets ?? []).map((t) => [t.categoryId, {
      type: 'need', cadence: 'monthly', everyN: 1, behavior: 'set_aside', day: null, dueDate: null, repeat: true, createdMonth: '2026-11', ...t,
    } as Target])),
    snoozes: new Set(spec.snoozes ?? []),
  };
}
