// Pure helpers for transaction lists and category pickers.
import type { Category, CategoryGroup, CategoryKind, Transaction } from '../../../shared/types.ts';

export interface DayGroup { date: string; items: Transaction[]; totalCents: number }

/**
 * Group a list (already sorted newest first) by booking date. The day total is the net of
 * non-transfer, booked amounts (own-account transfers and pending rows do not count).
 * With `categoryId` (a list filtered on a category, or 'none' for the uncategorised list) split rows count
 * only their lines in that category (or their lines without a category).
 */
export function groupByDate(items: Transaction[], opts: { categoryId?: CategoryFilter } = {}): DayGroup[] {
  const out: DayGroup[] = [];
  let cur: DayGroup | null = null;
  for (const t of items) {
    if (!cur || cur.date !== t.bookingDate) {
      cur = { date: t.bookingDate, items: [], totalCents: 0 };
      out.push(cur);
    }
    cur.items.push(t);
    if (!t.isTransfer && t.status !== 'pending') cur.totalCents += amountForCategory(t, opts.categoryId ?? null);
  }
  return out;
}

// ---------- split transactions (docs/SPLITS.md) ----------

/** True when the transaction is divided over split lines. */
export function isSplitTx(tx: Pick<Transaction, 'isSplit' | 'splits'>): boolean {
  return tx.isSplit === true && Array.isArray(tx.splits) && tx.splits.length > 0;
}

/** A list's category filter: a category id, 'none' for "Niet gecategoriseerd", or null for no filter. */
export type CategoryFilter = number | 'none' | null;

/**
 * The part of a transaction that belongs to `categoryId`: the sum of its split lines in that category ('none':
 * its lines without a category), or the whole amount for an unsplit row (and for any row when `categoryId` is null).
 */
export function amountForCategory(tx: Pick<Transaction, 'amountCents' | 'isSplit' | 'splits'>, categoryId: CategoryFilter): number {
  if (categoryId === null || !isSplitTx(tx)) return tx.amountCents;
  const want = categoryId === 'none' ? null : categoryId;
  return tx.splits.reduce((s, l) => (l.categoryId === want ? s + l.amountCents : s), 0);
}

/** Colours for the small dots of a split row: one per line in order, at most `max` (uncategorised lines are null). */
export function splitDots(tx: Pick<Transaction, 'isSplit' | 'splits'>, max = 4): Array<string | null> {
  if (!isSplitTx(tx)) return [];
  return tx.splits.slice(0, max).map((l) => (l.categoryId === null ? null : l.categoryColor));
}

/** 'Gesplitst · 4' */
export function splitLabel(tx: Pick<Transaction, 'isSplit' | 'splits'>): string {
  return `Gesplitst · ${isSplitTx(tx) ? tx.splits.length : 0}`;
}

export interface CategoryOptionGroup { group: CategoryGroup; categories: Category[] }

const KIND_ORDER: Record<CategoryKind, number> = { expense: 0, income: 1, transfer: 2 };

/**
 * Categories grouped by their group, for pickers. Hidden categories are left out unless `includeId`
 * is one of them (so the current value stays visible). A search query matches category or group
 * name (accent-insensitive). `preferKind` puts income groups first for incoming money.
 */
export function groupCategories(
  groups: CategoryGroup[],
  categories: Category[],
  opts: { query?: string; includeId?: number | null; preferKind?: CategoryKind } = {},
): CategoryOptionGroup[] {
  const q = fold(opts.query ?? '');
  const order = (k: CategoryKind) => (opts.preferKind === k ? -1 : KIND_ORDER[k]);
  const sortedGroups = [...groups].sort((a, b) => order(a.kind) - order(b.kind) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl'));
  const out: CategoryOptionGroup[] = [];
  for (const g of sortedGroups) {
    const groupHit = q !== '' && fold(g.name).includes(q);
    const cats = categories
      .filter((c) => c.groupId === g.id)
      .filter((c) => !c.isHidden || c.id === opts.includeId)
      .filter((c) => q === '' || groupHit || fold(c.name).includes(q))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl'));
    if (cats.length > 0) out.push({ group: g, categories: cats });
  }
  return out;
}

/** Lowercase and strip diacritics ('Financiën' -> 'financien'). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Initial(s) for a payee avatar. */
export function initials(name: string): string {
  // Domain-style payees ('bol.com', 'thuisbezorgd.nl') read better without the TLD.
  const base = name.replace(/\.(com|nl|be|de|eu|org|net|io|co\.uk)\b/gi, ' ');
  const words = base.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '·';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
