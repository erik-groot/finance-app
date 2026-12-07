// Pure helpers for transaction lists, the transaction sheet and category pickers (no DOM, unit tested).
import type { AccountType, Category, CategoryGroup, CategoryKind, Transaction } from '../../../shared/types.ts';
import { formatCents } from '../../../shared/money.ts';
import { MONTHS_LONG, WEEKDAYS_LONG } from './format.ts';

export interface DayGroup { date: string; items: Transaction[]; totalCents: number }

/**
 * Group a list (already sorted newest first) by booking date. The day total is the net of the day's amounts
 * without transfers between own accounts; pending rows count (DESIGN §6 Day section: "Day totals leave out
 * transfers between own accounts and include pending transactions").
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
    if (!t.isTransfer) cur.totalCents += amountForCategory(t, opts.categoryId ?? null);
  }
  return out;
}

// ---------- dates ----------

function ymd(date: string): [number, number, number] {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return [y, m, d];
}

function weekdayIndex(date: string): number {
  const [y, m, d] = ymd(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 'Dinsdag 17 november' (with the year when it is not `today`'s year). */
export function weekdayDate(date: string, today: string): string {
  if (!date) return '';
  const [y, m, d] = ymd(date);
  const w = WEEKDAYS_LONG[weekdayIndex(date)];
  const base = `${w.charAt(0).toUpperCase()}${w.slice(1)} ${d} ${MONTHS_LONG[m - 1]}`;
  return today && Number(today.slice(0, 4)) !== y ? `${base} ${y}` : base;
}

/** Day section header: 'Vandaag', 'Gisteren' or 'Maandag 16 november' (DESIGN §6 Day section). */
export function dayHeading(date: string, today: string): string {
  if (date === today) return 'Vandaag';
  const [y, m, d] = ymd(today);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  if (date === yesterday) return 'Gisteren';
  return weekdayDate(date, today);
}

// ---------- amounts ----------

/**
 * The parts of a hero number (sheet hero, DESIGN §3): currency prefix, whole part and cents, so the € and the
 * cents can be set smaller. '€ -86,50' -> { prefix: '€', whole: '-86', cents: ',50' }; income gets '+€'.
 */
export function heroParts(cents: number, opts: { sign?: boolean } = {}): { prefix: string; whole: string; cents: string } {
  const s = formatCents(cents, { sign: opts.sign ?? true }).replace(/\s/g, ' ');
  const m = /^(\+?)€ ?(-?[\d.]+)(,\d+)?$/.exec(s);
  if (!m) return { prefix: '', whole: s, cents: '' };
  return { prefix: `${m[1]}€`, whole: m[2], cents: m[3] ?? '' };
}

// ---------- split transactions (docs/SPLITS.md) ----------

/** True when the transaction is divided over split lines. */
export function isSplitTx(tx: Pick<Transaction, 'isSplit' | 'splits'>): boolean {
  return tx.isSplit === true && Array.isArray(tx.splits) && tx.splits.length > 0;
}

/** A list's category filter: a category id, 'none' for "Zonder categorie", or null for no filter. */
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

/**
 * Colours of a split's lines in order, at most `max` (uncategorised lines are null). Lists no longer draw dots
 * (DESIGN §6: no coloured dots for split parts); kept for callers that need the line colours.
 */
export function splitDots(tx: Pick<Transaction, 'isSplit' | 'splits'>, max = 4): Array<string | null> {
  if (!isSplitTx(tx)) return [];
  return tx.splits.slice(0, max).map((l) => (l.categoryId === null ? null : l.categoryColor));
}

/** 'Gesplitst · 4' */
export function splitLabel(tx: Pick<Transaction, 'isSplit' | 'splits'>): string {
  return `Gesplitst · ${isSplitTx(tx) ? tx.splits.length : 0}`;
}

/** '2 delen' / '1 deel' (split parts are "delen", DESIGN §9b). */
export function partsLabel(n: number): string {
  return `${n} ${n === 1 ? 'deel' : 'delen'}`;
}

/**
 * Approximate width of an amount typed in a 38px inline field, in `ch` (tabular digits are 1ch; separators and
 * the minus are narrower), so the input hugs its text and the € sits right before it ("€ -25,00", kit `.field-sm`).
 * Empty = the width of the placeholder "0,00". Capped at `max`.
 */
export function amountWidthCh(raw: string, max = 12): number {
  const s = raw === '' ? '0,00' : raw;
  let w = 0;
  for (const ch of s) w += /\d/.test(ch) ? 1 : /[.,:;\s]/.test(ch) ? 0.4 : ch === '-' ? 0.65 : 0.9;
  return Math.min(max, Math.round((w + 0.15) * 100) / 100);
}

/** Whole percentage of `part` in `total` (by absolute value), for split parts: 65. 0 when the total is 0. */
export function sharePct(part: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((Math.abs(part) / Math.abs(total)) * 100);
}

// ---------- accounts ----------

/** Short account words for row meta lines ("Boodschappen · Betaal"). */
export const ACCOUNT_SHORT: Record<AccountType, string> = {
  checking: 'Betaal',
  savings: 'Spaar',
  credit_card: 'Creditcard',
  investment: 'Beleggen',
  cash: 'Contant',
  loan: 'Lening',
  other: 'Overig',
};

/**
 * Label per account id for row meta lines: the short type word when only one (unarchived) account has that type,
 * otherwise the account name exactly as stored (so two savings accounts stay distinguishable).
 */
export function accountLabels(accounts: Array<{ id: number; name: string; type: AccountType; isArchived?: boolean }>): Map<number, string> {
  const perType = new Map<AccountType, number>();
  for (const a of accounts) if (!a.isArchived) perType.set(a.type, (perType.get(a.type) ?? 0) + 1);
  const out = new Map<number, string>();
  for (const a of accounts) out.set(a.id, (perType.get(a.type) ?? 0) === 1 && !a.isArchived ? ACCOUNT_SHORT[a.type] : a.name);
  return out;
}

// ---------- category pickers ----------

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

/**
 * Suggested categories for a payee: the categories of earlier transactions with the same payee (case- and
 * accent-insensitive), most used first (ties: most recent first). Split rows, transfers, the transaction itself
 * and rows without a category do not count.
 */
export function suggestCategories(
  history: Array<Pick<Transaction, 'id' | 'payee' | 'categoryId' | 'isTransfer' | 'isSplit' | 'splits' | 'bookingDate'>>,
  tx: Pick<Transaction, 'id' | 'payee'>,
  max = 3,
): number[] {
  const want = fold(tx.payee ?? '');
  if (!want) return [];
  const stats = new Map<number, { n: number; last: string }>();
  for (const h of history) {
    if (h.id === tx.id || h.categoryId === null || h.isTransfer || isSplitTx(h) || fold(h.payee ?? '') !== want) continue;
    const s = stats.get(h.categoryId) ?? { n: 0, last: '' };
    s.n++;
    if (h.bookingDate > s.last) s.last = h.bookingDate;
    stats.set(h.categoryId, s);
  }
  return [...stats.entries()]
    .sort((a, b) => b[1].n - a[1].n || (a[1].last < b[1].last ? 1 : a[1].last > b[1].last ? -1 : 0))
    .slice(0, max)
    .map(([id]) => id);
}

/** Most recent first, without duplicates, at most `max` ids (the "recent categories" list in localStorage). */
export function pushRecent(list: unknown, id: number, max = 6): number[] {
  const prev = Array.isArray(list) ? list.filter((x): x is number => Number.isInteger(x) && x > 0) : [];
  return [id, ...prev.filter((x) => x !== id)].slice(0, max);
}

/**
 * The short list at the top of a category picker: suggestions first, then recent picks, without duplicates,
 * only ids that exist in `available` (hidden or filtered-out categories drop out), at most `max`.
 */
export function featuredCategories(suggested: number[], recent: number[], available: Set<number>, max = 5): number[] {
  const out: number[] = [];
  for (const id of [...suggested, ...recent]) {
    if (out.length >= max) break;
    if (available.has(id) && !out.includes(id)) out.push(id);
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

// ---------- list filters (#/transactions?…) ----------

export type TxKind = 'income' | 'expense' | 'transfer';

export interface TxFilters {
  accountId?: number;
  categoryId?: number;
  uncategorized?: boolean;
  kind?: TxKind;
  q?: string;
  from?: string;
  to?: string;
}

/** Filters set in the filter sheet (everything except the search text and the In/Uit segment). */
export function sheetFilterCount(f: TxFilters): number {
  let n = 0;
  if (f.accountId !== undefined) n++;
  if (f.categoryId !== undefined || f.uncategorized) n++;
  if (f.kind === 'transfer') n++;
  if (f.from || f.to) n++;
  return n;
}
