// Split transactions (docs/SPLITS.md): one bank transaction divided over several category lines.
//
// Invariant kept by every writer in this module: a split parent has is_split = 1, category_id NULL, at least
// two lines in transaction_splits, no zero lines, and Σ line amounts = the parent's amount_cents. Lines may
// have different signs. Transfers (is_transfer = 1) are never split.
//
// Pure helpers (applyTemplate, scaleAmounts, sharesFromAmounts, parseTemplate) do the money math with BigInt,
// so amounts up to MAX_CENTS times a share in parts per million never lose precision.
import type { RuleSplitLine } from '../../shared/types.ts';
import { formatCents } from '../../shared/money.ts';
import { all, get, run, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';

/** Shares of a split template are parts per million. */
export const SHARE_TOTAL = 1_000_000;
export const MAX_SPLIT_LINES = 50;
export const MAX_SPLIT_MEMO = 200;

export type SplitSource = 'manual' | 'rule';

export interface SplitLine {
  categoryId: number | null;
  amountCents: number;
  memo: string | null;
}

export interface StoredSplitLine extends SplitLine {
  id: number;
  source: SplitSource;
  sortOrder: number;
}

// ---------- pure math ----------

/** Round n / d to the nearest integer, halves away from zero (d != 0, either sign). */
function roundDiv(n: bigint, d: bigint): bigint {
  const neg = (n < 0n) !== (d < 0n);
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = (a * 2n + b) / (2n * b);
  return neg ? -q : q;
}

/**
 * Apply a split template to an amount (rule 5): line = round(amount × share / 1 000 000), the last line takes
 * the remainder so the sum is exact, and lines that come out at 0 are dropped. With fewer than 2 lines left the
 * whole amount goes to the largest-share category (the first one on a tie) as a normal categorisation.
 */
export function applyTemplate(
  amountCents: number, template: RuleSplitLine[],
): { lines: Array<{ categoryId: number; amountCents: number }> } | { categoryId: number | null } {
  if (template.length === 0) return { categoryId: null };
  const abs = BigInt(Math.abs(amountCents));
  const sign = amountCents < 0 ? -1 : 1;
  const amounts = template.map((l) => sign * Number(roundDiv(abs * BigInt(l.share), BigInt(SHARE_TOTAL))));
  const last = template.length - 1;
  amounts[last] = amountCents - amounts.slice(0, last).reduce((s, a) => s + a, 0);
  const lines = template
    .map((l, i) => ({ categoryId: l.categoryId, amountCents: amounts[i] }))
    .filter((l) => l.amountCents !== 0);
  if (lines.length >= 2) return { lines };
  let best = template[0];
  for (const l of template) if (l.share > best.share) best = l;
  return { categoryId: best.categoryId };
}

/**
 * Scale amounts that sum to `oldTotal` so they sum to `newTotal` (rule 6): each = round(a × new / old), the last
 * takes the remainder. With oldTotal = 0 (mixed signs cancelling out) the difference goes to the last amount.
 */
export function scaleAmounts(amounts: number[], oldTotal: number, newTotal: number): number[] {
  if (amounts.length === 0) return [];
  const out = oldTotal === 0
    ? [...amounts]
    : amounts.map((a) => Number(roundDiv(BigInt(a) * BigInt(newTotal), BigInt(oldTotal))));
  const last = out.length - 1;
  out[last] = newTotal - out.slice(0, last).reduce((s, a) => s + a, 0);
  return out;
}

/**
 * Template shares (ppm) from line amounts, for "remember": share = round(line × 1 000 000 / total), the last
 * takes the remainder. Null when that cannot be a valid template (a total of 0, or a line with the opposite
 * sign or too small to get a share of at least 1 ppm).
 */
export function sharesFromAmounts(amounts: number[], total: number): number[] | null {
  if (total === 0 || amounts.length < 2) return null;
  const shares = amounts.map((a) => Number(roundDiv(BigInt(a) * BigInt(SHARE_TOTAL), BigInt(total))));
  const last = shares.length - 1;
  shares[last] = SHARE_TOTAL - shares.slice(0, last).reduce((s, x) => s + x, 0);
  return shares.every((s) => Number.isSafeInteger(s) && s > 0) ? shares : null;
}

/** True when the template is structurally valid: 2+ lines, integer category ids, integer shares > 0, Σ = 1 000 000. */
export function isValidTemplate(t: unknown): t is RuleSplitLine[] {
  if (!Array.isArray(t) || t.length < 2 || t.length > MAX_SPLIT_LINES) return false;
  let sum = 0;
  for (const l of t) {
    if (!l || typeof l !== 'object') return false;
    const { categoryId, share } = l as Record<string, unknown>;
    if (!Number.isSafeInteger(categoryId) || (categoryId as number) < 1) return false;
    if (!Number.isSafeInteger(share) || (share as number) <= 0) return false;
    sum += share as number;
  }
  return sum === SHARE_TOTAL;
}

/** The template stored in rules.split_json, or null when absent or not a valid template. */
export function parseTemplate(json: string | null | undefined): RuleSplitLine[] | null {
  if (typeof json !== 'string' || json === '') return null;
  try {
    const v: unknown = JSON.parse(json);
    if (!isValidTemplate(v)) return null;
    return v.map((l) => ({ categoryId: l.categoryId, share: l.share }));
  } catch {
    return null;
  }
}

export function templateJson(template: RuleSplitLine[] | null): string | null {
  return template ? JSON.stringify(template.map((l) => ({ categoryId: l.categoryId, share: l.share }))) : null;
}

// ---------- validation ----------

function categoryKinds(db: Db, ids: number[]): Map<number, string> {
  const unique = [...new Set(ids)];
  const out = new Map<number, string>();
  if (unique.length === 0) return out;
  for (const r of all<{ id: number; kind: string }>(
    db,
    `SELECT c.id, g.kind FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.id IN (${unique.map(() => '?').join(',')})`,
    ...unique,
  )) out.set(r.id, r.kind);
  return out;
}

/**
 * Validate split lines for a transaction of `amountCents` (HttpError 400 with a Dutch message): 2 to 50 lines,
 * whole non-zero cents, Σ = amount, categories that exist and are not transfer categories, memo ≤ 200 chars.
 */
export function validateSplitLines(
  db: Db, amountCents: number, lines: Array<{ categoryId: number | null; amountCents: number; memo?: string | null }>,
): SplitLine[] {
  if (!Array.isArray(lines) || lines.length < 2) throw new HttpError(400, 'Een splitsing heeft minstens 2 regels');
  if (lines.length > MAX_SPLIT_LINES) throw new HttpError(400, `Een splitsing heeft maximaal ${MAX_SPLIT_LINES} regels`);
  const out: SplitLine[] = [];
  let sum = 0;
  for (const l of lines) {
    if (!Number.isSafeInteger(l.amountCents)) throw new HttpError(400, 'Elk bedrag moet een geheel aantal centen zijn');
    if (l.amountCents === 0) throw new HttpError(400, 'Een regel van een splitsing mag niet € 0,00 zijn');
    const categoryId = l.categoryId ?? null;
    if (categoryId !== null && (!Number.isSafeInteger(categoryId) || categoryId < 1)) throw new HttpError(400, 'Ongeldige categorie in de splitsing');
    const memo = typeof l.memo === 'string' ? l.memo.trim() || null : null;
    if (memo !== null && memo.length > MAX_SPLIT_MEMO) throw new HttpError(400, `Een notitie mag maximaal ${MAX_SPLIT_MEMO} tekens bevatten`);
    sum += l.amountCents;
    out.push({ categoryId, amountCents: l.amountCents, memo });
  }
  if (sum !== amountCents) {
    throw new HttpError(400, `De regels tellen op tot ${formatCents(sum)}, maar de transactie is ${formatCents(amountCents)}`);
  }
  const kinds = categoryKinds(db, out.map((l) => l.categoryId).filter((id): id is number => id !== null));
  for (const l of out) {
    if (l.categoryId === null) continue;
    const kind = kinds.get(l.categoryId);
    if (kind === undefined) throw new HttpError(400, 'Een categorie in de splitsing bestaat niet');
    if (kind === 'transfer') throw new HttpError(400, 'Een splitsing kan geen overboekingscategorie bevatten');
  }
  return out;
}

/**
 * Validate a rule's split template (HttpError 400): 2 or more lines, integer shares > 0 summing to 1 000 000,
 * and existing expense or income categories.
 */
export function validateTemplate(db: Db, template: unknown): RuleSplitLine[] {
  if (!Array.isArray(template)) throw new HttpError(400, 'Splitsen moet een lijst met regels zijn');
  if (template.length < 2) throw new HttpError(400, 'Een verdeling heeft minstens 2 regels');
  if (template.length > MAX_SPLIT_LINES) throw new HttpError(400, `Een verdeling heeft maximaal ${MAX_SPLIT_LINES} regels`);
  const out: RuleSplitLine[] = [];
  let sum = 0;
  for (const l of template) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) throw new HttpError(400, 'Ongeldige regel in de verdeling');
    const { categoryId, share } = l as Record<string, unknown>;
    if (typeof categoryId !== 'number' || !Number.isSafeInteger(categoryId) || categoryId < 1) {
      throw new HttpError(400, 'Elke regel van de verdeling heeft een categorie nodig');
    }
    if (typeof share !== 'number' || !Number.isSafeInteger(share) || share <= 0) {
      throw new HttpError(400, 'Elk aandeel moet een positief geheel getal zijn (miljoenste delen)');
    }
    sum += share;
    out.push({ categoryId, share });
  }
  if (sum !== SHARE_TOTAL) throw new HttpError(400, 'De aandelen van de verdeling moeten samen precies 100% zijn');
  const kinds = categoryKinds(db, out.map((l) => l.categoryId));
  for (const l of out) {
    const kind = kinds.get(l.categoryId);
    if (kind === undefined) throw new HttpError(400, 'Een categorie in de verdeling bestaat niet');
    if (kind !== 'expense' && kind !== 'income') throw new HttpError(400, 'Een verdeling kan alleen uitgaven- of inkomstencategorieën bevatten');
  }
  return out;
}

// ---------- storage ----------

export function loadSplitLines(db: Db, txId: number): StoredSplitLine[] {
  return all<{ id: number; category_id: number | null; amount_cents: number; memo: string | null; source: SplitSource; sort_order: number }>(
    db,
    'SELECT id, category_id, amount_cents, memo, source, sort_order FROM transaction_splits WHERE transaction_id = ? ORDER BY sort_order, id',
    txId,
  ).map((r) => ({
    id: r.id, categoryId: r.category_id ?? null, amountCents: Number(r.amount_cents), memo: r.memo ?? null, source: r.source, sortOrder: Number(r.sort_order),
  }));
}

/** Replace the lines of a transaction (no checks, no parent update). */
export function writeSplitLines(db: Db, txId: number, lines: SplitLine[], source: SplitSource): void {
  run(db, 'DELETE FROM transaction_splits WHERE transaction_id = ?', txId);
  const insert = db.prepare(
    'INSERT INTO transaction_splits (transaction_id, category_id, amount_cents, memo, sort_order, source) VALUES (?, ?, ?, ?, ?, ?)',
  );
  lines.forEach((l, i) => insert.run(txId, l.categoryId, l.amountCents, l.memo, i, source));
}

/** Same categories and amounts in the same order (memos are ignored). */
export function sameLines(a: Array<{ categoryId: number | null; amountCents: number }>, b: Array<{ categoryId: number | null; amountCents: number }>): boolean {
  return a.length === b.length && a.every((l, i) => l.categoryId === b[i].categoryId && l.amountCents === b[i].amountCents);
}

interface ParentRow {
  id: number;
  amount_cents: number;
  is_transfer: number;
  is_split: number;
  category_source: string;
  rule_id: number | null;
}

function loadParent(db: Db, txId: number): ParentRow {
  const row = get<ParentRow>(db, 'SELECT id, amount_cents, is_transfer, is_split, category_source, rule_id FROM transactions WHERE id = ?', txId);
  if (!row) throw new HttpError(404, 'Transactie niet gevonden');
  return row;
}

/**
 * Split a transaction. Validates the lines against the amount, refuses transfers (400), replaces existing lines,
 * and makes the row a split parent: category_id NULL, the transfer flag cleared, category_source = `source`
 * (rule splits keep `ruleId`, manual splits have no rule).
 */
export function setSplits(
  db: Db, txId: number, lines: Array<{ categoryId: number | null; amountCents: number; memo?: string | null }>,
  opts: { source?: SplitSource; ruleId?: number | null } = {},
): void {
  const source = opts.source ?? 'manual';
  transaction(db, () => {
    const row = loadParent(db, txId);
    if (row.is_transfer) throw new HttpError(400, 'Een overboeking kan niet worden gesplitst');
    const valid = validateSplitLines(db, Number(row.amount_cents), lines);
    writeSplitLines(db, txId, valid, source);
    run(
      db,
      `UPDATE transactions SET is_split = 1, category_id = NULL, category_source = ?, rule_id = ?, is_transfer = 0,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      source, source === 'rule' ? (opts.ruleId ?? null) : null, txId,
    );
  });
}

/**
 * Remove the split of a transaction: its lines go and the row becomes unsplit and uncategorised with the given
 * category_source ('manual' for the user's "Splitsing opheffen", so rules leave it alone). Returns false when the
 * row was not split (nothing changes then).
 */
export function clearSplits(db: Db, txId: number, source: 'manual' | 'none' = 'manual'): boolean {
  return transaction(db, () => {
    const row = loadParent(db, txId);
    if (!row.is_split) return false;
    run(db, 'DELETE FROM transaction_splits WHERE transaction_id = ?', txId);
    run(
      db,
      `UPDATE transactions SET is_split = 0, category_id = NULL, category_source = ?, rule_id = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      source, txId,
    );
    return true;
  });
}

/** Drop the lines of a row without touching anything else on the parent except is_split (callers set the rest). */
export function dropSplitLines(db: Db, txId: number): void {
  run(db, 'DELETE FROM transaction_splits WHERE transaction_id = ?', txId);
  run(db, 'UPDATE transactions SET is_split = 0 WHERE id = ?', txId);
}

/**
 * The amount of a split transaction changed (a pending bank row booked with another amount, rule 6): scale the
 * lines proportionally to `newAmountCents`, the last line taking the remainder. Manual and rule splits alike.
 * Lines that come out at 0 are dropped; with fewer than 2 left the row becomes unsplit with the category of
 * its largest line (same category_source). Returns true when something changed.
 */
export function rescaleSplits(db: Db, txId: number, newAmountCents: number): boolean {
  const lines = loadSplitLines(db, txId);
  if (lines.length === 0) return false;
  const oldTotal = lines.reduce((s, l) => s + l.amountCents, 0);
  if (oldTotal === newAmountCents) return false;
  const scaled = scaleAmounts(lines.map((l) => l.amountCents), oldTotal, newAmountCents);
  const kept = lines.map((l, i) => ({ ...l, amountCents: scaled[i] })).filter((l) => l.amountCents !== 0);
  if (kept.length >= 2) {
    const update = db.prepare('UPDATE transaction_splits SET amount_cents = ?, sort_order = ? WHERE id = ?');
    kept.forEach((l, i) => update.run(l.amountCents, i, l.id));
    const keptIds = new Set(kept.map((l) => l.id));
    for (const l of lines) if (!keptIds.has(l.id)) run(db, 'DELETE FROM transaction_splits WHERE id = ?', l.id);
    return true;
  }
  let largest = lines[0];
  for (const l of lines) if (Math.abs(l.amountCents) > Math.abs(largest.amountCents)) largest = l;
  const parent = loadParent(db, txId);
  const source = largest.categoryId === null && parent.category_source === 'rule' ? 'none' : parent.category_source;
  run(db, 'DELETE FROM transaction_splits WHERE transaction_id = ?', txId);
  run(
    db,
    `UPDATE transactions SET is_split = 0, category_id = ?, category_source = ?, rule_id = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`,
    largest.categoryId, source, source === 'none' ? null : parent.rule_id, txId,
  );
  return true;
}

/**
 * Copy a manual split from a replaced pending row onto its successor (same booking, possibly another amount).
 * Only when the successor is not manually categorised and is not a transfer. Lines are rescaled to the
 * successor's amount; when fewer than 2 lines survive, the successor gets the largest line's category.
 */
export function carrySplitTo(db: Db, lines: SplitLine[], toId: number): void {
  const to = get<ParentRow>(db, 'SELECT id, amount_cents, is_transfer, is_split, category_source, rule_id FROM transactions WHERE id = ?', toId);
  if (!to || to.category_source === 'manual' || to.is_transfer || lines.length < 2) return;
  const oldTotal = lines.reduce((s, l) => s + l.amountCents, 0);
  const amount = Number(to.amount_cents);
  const scaled = scaleAmounts(lines.map((l) => l.amountCents), oldTotal, amount);
  const kept = lines.map((l, i) => ({ ...l, amountCents: scaled[i] })).filter((l) => l.amountCents !== 0);
  if (kept.length >= 2) {
    writeSplitLines(db, toId, kept, 'manual');
    run(
      db,
      `UPDATE transactions SET is_split = 1, category_id = NULL, category_source = 'manual', rule_id = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      toId,
    );
    return;
  }
  let largest = lines[0];
  for (const l of lines) if (Math.abs(l.amountCents) > Math.abs(largest.amountCents)) largest = l;
  run(db, 'DELETE FROM transaction_splits WHERE transaction_id = ?', toId);
  run(
    db,
    `UPDATE transactions SET is_split = 0, category_id = ?, category_source = 'manual', rule_id = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`,
    largest.categoryId, toId,
  );
}
