// Transaction queries (list/search with totals), detail, manual corrections, splits and manual cash transactions.
//
// Filters and totals work per category line (the tx_lines view, docs/SPLITS.md rule 1): a split transaction is
// listed when any of its lines matches, and the income/expense totals sum only the matching lines.
import { randomUUID } from 'node:crypto';
import type {
  ManualTransactionInput, Rule, RuleCondition, SimilarResponse, SplitInput, Transaction, TransactionListResponse, TransactionPatch,
  TransactionPatchResponse, TransactionQuery,
} from '../../shared/types.ts';
import { isValidDate } from '../../shared/dates.ts';
import { parseEuroInput } from '../../shared/money.ts';
import { all, get, run, transaction, type Db, type SqlParam } from '../db/db.ts';
import { TX_SELECT, attachSplits, rowToTransaction } from '../db/mappers.ts';
import { HttpError } from '../http/router.ts';
import { normalizeMerchant } from '../categorize/normalize.ts';
import { categorizeTransactions, learnFromCorrection, learnSplit, similarTransactions, type SplitLearnSkip } from '../categorize/rules.ts';
import { clearSplits, dropSplitLines, setSplits } from './splits.ts';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

/**
 * One row per category line (tx_lines: unsplit transactions as themselves, split transactions per line).
 * `t.category_id`, `t.amount_cents` and `t.notes` are the line's; `p` is the parent transaction.
 */
const LINES_FROM = `FROM tx_lines t
  JOIN transactions p ON p.id = t.id
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id
  LEFT JOIN category_groups g ON g.id = c.group_id`;

/**
 * Rows that count as income/expense: not a transfer (flag or transfer-kind category) and not on an
 * investment account. Same definition as server/ledger/reports.ts (which also requires status 'booked').
 */
const REPORTABLE = `t.is_transfer = 0 AND a.type != 'investment' AND (g.kind IS NULL OR g.kind != 'transfer')`;

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** WHERE clause + params over LINES_FROM for a query (shared by the page, the count and the totals). */
function buildWhere(q: TransactionQuery): { sql: string; params: SqlParam[] } {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (q.accountId != null) {
    where.push('t.account_id = ?');
    params.push(q.accountId);
  }
  if (q.categoryId != null) {
    where.push('t.category_id = ?');
    params.push(q.categoryId);
  }
  // Same definition as the dashboard count (investment accounts are never categorised). A split row counts
  // when one of its lines has no category.
  if (q.uncategorized) where.push("t.category_id IS NULL AND t.is_transfer = 0 AND a.type != 'investment'");
  if (q.kind === 'transfer') where.push(`(t.is_transfer = 1 OR g.kind = 'transfer')`);
  else if (q.kind === 'income') where.push(`${REPORTABLE} AND ((t.category_id IS NULL AND t.amount_cents > 0) OR g.kind = 'income')`);
  else if (q.kind === 'expense') where.push(`${REPORTABLE} AND ((t.category_id IS NULL AND t.amount_cents < 0) OR g.kind = 'expense')`);
  if (q.from) {
    where.push('t.booking_date >= ?');
    params.push(q.from);
  }
  if (q.to) {
    where.push('t.booking_date <= ?');
    params.push(q.to);
  }
  // Amount bounds apply to the transaction amount, not to a split line.
  if (q.minCents != null) {
    where.push('abs(t.transaction_amount_cents) >= ?');
    params.push(q.minCents);
  }
  if (q.maxCents != null) {
    where.push('abs(t.transaction_amount_cents) <= ?');
    params.push(q.maxCents);
  }
  // Every word must appear somewhere (payee, description, counterparty, notes or line memo, merchant, line
  // category, IBAN), or equal the amount (of the transaction or of a split line) when it reads as one ('3,50').
  const terms = (q.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 10);
  for (const term of terms) {
    const like = `%${escapeLike(term)}%`;
    const parts = [
      `t.payee LIKE ? ESCAPE '\\'`,
      `t.description LIKE ? ESCAPE '\\'`,
      `t.counterparty_name LIKE ? ESCAPE '\\'`,
      `p.notes LIKE ? ESCAPE '\\'`,
      `t.notes LIKE ? ESCAPE '\\'`,
      `t.merchant_key LIKE ? ESCAPE '\\'`,
      `c.name LIKE ? ESCAPE '\\'`,
      `t.counterparty_iban LIKE ? ESCAPE '\\'`,
    ];
    params.push(like, like, like, like, like, like, like, `%${escapeLike(term.toUpperCase())}%`);
    const cents = /\d/.test(term) ? parseEuroInput(term) : null;
    if (cents !== null && cents !== 0) {
      parts.push('abs(t.transaction_amount_cents) = ?', 'abs(t.amount_cents) = ?');
      params.push(Math.abs(cents), Math.abs(cents));
    }
    where.push(`(${parts.join(' OR ')})`);
  }
  return { sql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '', params };
}

function clampInt(v: number | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v === null || !Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

/**
 * Income/expense over the whole filtered set of lines, booked rows only, classified exactly like the reports:
 * uncategorised lines by sign, categorised lines netted per (month, category) so refunds reduce expense.
 */
function totals(db: Db, where: { sql: string; params: SqlParam[] }): { incomeCents: number; expenseCents: number } {
  const cond = `${where.sql ? `${where.sql} AND` : 'WHERE'} t.status = 'booked' AND ${REPORTABLE}`;
  const rows = all<{ category_id: number | null; pos: number; neg: number }>(
    db,
    `SELECT substr(t.booking_date, 1, 7) AS month, t.category_id,
            COALESCE(SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents END), 0) AS pos,
            COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN t.amount_cents END), 0) AS neg
     ${LINES_FROM} ${cond}
     GROUP BY month, t.category_id`,
    ...where.params,
  );
  let incomeCents = 0;
  let expenseCents = 0;
  for (const r of rows) {
    const pos = Number(r.pos);
    const neg = Number(r.neg);
    if (r.category_id === null) {
      incomeCents += pos;
      expenseCents -= neg;
    } else if (pos + neg >= 0) {
      incomeCents += pos + neg;
    } else {
      expenseCents -= pos + neg;
    }
  }
  return { incomeCents, expenseCents };
}

/** Filtered, paginated list (newest first) with the total count and income/expense of the whole filtered set. */
export function queryTransactions(db: Db, q: TransactionQuery): TransactionListResponse {
  const limit = clampInt(q.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = clampInt(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const where = buildWhere(q);
  // A transaction is listed once when any of its lines matches.
  const filter = where.sql ? `WHERE t.id IN (SELECT t.id ${LINES_FROM} ${where.sql})` : '';
  const items = attachSplits(db, all(
    db,
    `${TX_SELECT}
     ${filter}
     ORDER BY t.booking_date DESC, t.sequence DESC, t.id DESC
     LIMIT ? OFFSET ?`,
    ...where.params, limit, offset,
  ).map(rowToTransaction));
  const total = Number(get<{ n: number }>(db, `SELECT COUNT(DISTINCT t.id) AS n ${LINES_FROM} ${where.sql}`, ...where.params)?.n ?? 0);
  return { items, total, ...totals(db, where) };
}

export function getTransaction(db: Db, id: number): Transaction {
  const row = get(db, `${TX_SELECT} WHERE t.id = ?`, id);
  if (!row) throw new HttpError(404, 'Transactie niet gevonden');
  return attachSplits(db, [rowToTransaction(row)])[0];
}

function categoryKind(db: Db, categoryId: number): string | null {
  return get<{ kind: string }>(
    db,
    'SELECT g.kind FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.id = ?',
    categoryId,
  )?.kind ?? null;
}

interface PatchRow {
  id: number;
  category_id: number | null;
  category_source: string;
  rule_id: number | null;
  is_transfer: number;
  is_split: number;
  transfer_account_id: number | null;
  transfer_pair_id: number | null;
  description: string;
  counterparty_name: string | null;
  bank_code: string | null;
  payee: string | null;
  notes: string | null;
}

/**
 * Manual correction. A category makes the row manual (category_source 'manual', rule_id NULL); a transfer
 * category also marks it as a transfer, any other category unmarks it. isTransfer = true clears a non-transfer
 * category, isTransfer = false unpairs the row. Setting a category (or null), or marking the row as a transfer,
 * removes an existing split (docs/SPLITS.md rule 8). learn (default: when the category changed to a non-null
 * value) upserts a learned rule; applyToSimilar puts the category on similar, not manually categorised rows
 * (only those in similarIds when given: the rows the user ticked in the review).
 */
export function patchTransaction(db: Db, id: number, patch: TransactionPatch): TransactionPatchResponse {
  return transaction(db, () => {
    const row = get<PatchRow>(
      db,
      `SELECT id, category_id, category_source, rule_id, is_transfer, is_split, transfer_account_id, transfer_pair_id, description,
         counterparty_name, bank_code, payee, notes
       FROM transactions WHERE id = ?`,
      id,
    );
    if (!row) throw new HttpError(404, 'Transactie niet gevonden');

    const hasCategory = patch.categoryId !== undefined;
    const newCategoryId = hasCategory ? (patch.categoryId ?? null) : row.category_id;
    const newKind = newCategoryId !== null ? categoryKind(db, newCategoryId) : null;
    if (hasCategory && newCategoryId !== null && newKind === null) throw new HttpError(400, 'Categorie bestaat niet');

    let categoryId = row.category_id;
    let source = row.category_source;
    let ruleId = row.rule_id;
    let isTransfer = row.is_transfer === 1;

    if (hasCategory) {
      categoryId = newCategoryId;
      source = 'manual';
      ruleId = null;
      if (newKind === 'transfer') isTransfer = true;
      else if (newKind !== null && patch.isTransfer === undefined) isTransfer = false;
    }
    if (patch.isTransfer !== undefined) {
      isTransfer = patch.isTransfer;
      source = 'manual'; // sticky: transfer detection leaves an explicit choice alone
      ruleId = null;
      const kind = categoryId !== null ? categoryKind(db, categoryId) : null;
      if (patch.isTransfer && kind !== 'transfer') categoryId = null;
      if (!patch.isTransfer && kind === 'transfer' && !hasCategory) categoryId = null;
    }

    const unpair = !isTransfer && (row.transfer_pair_id !== null || row.transfer_account_id !== null);
    let payee = row.payee;
    if (patch.payee !== undefined) {
      const p = patch.payee?.trim();
      payee = p || normalizeMerchant({ description: row.description, counterpartyName: row.counterparty_name, bankCode: row.bank_code }).payee || null;
    }
    const notes = patch.notes !== undefined ? (patch.notes?.trim() || null) : row.notes;

    if (row.is_split) {
      // A single category (or none), or the transfer flag, replaces a split.
      if (hasCategory || isTransfer) dropSplitLines(db, id);
      // "Not a transfer" on a split row changes nothing: it keeps its split and how it got it.
      else if (patch.isTransfer === false) {
        source = row.category_source;
        ruleId = row.rule_id;
      }
    }

    run(
      db,
      `UPDATE transactions SET category_id = ?, category_source = ?, rule_id = ?, is_transfer = ?, payee = ?, notes = ?,
         transfer_account_id = ?, transfer_pair_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      categoryId, source, ruleId, isTransfer ? 1 : 0, payee, notes,
      unpair ? null : row.transfer_account_id, unpair ? null : row.transfer_pair_id, id,
    );
    if (unpair) run(db, 'UPDATE transactions SET transfer_pair_id = NULL WHERE transfer_pair_id = ?', id);

    let rule: Rule | null = null;
    const categoryChanged = hasCategory && newCategoryId !== row.category_id;
    const learn = patch.learn ?? (categoryChanged && newCategoryId !== null);
    if (hasCategory && learn) rule = learnFromCorrection(db, id, newCategoryId, newCategoryId !== null ? patch.rule : undefined);

    let updatedSimilar = 0;
    if (hasCategory && patch.applyToSimilar) {
      let ids = similarTransactions(db, id, patch.rule).ids;
      if (patch.similarIds) {
        const picked = new Set(patch.similarIds);
        ids = ids.filter((x) => picked.has(x));
      }
      const simSource = categoryId === null ? 'none' : rule ? 'rule' : 'manual';
      const simRule = categoryId !== null && rule ? rule.id : null;
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        updatedSimilar += run(
          db,
          `UPDATE transactions SET category_id = ?, category_source = ?, rule_id = ?,
             is_transfer = CASE WHEN ? = 'transfer' THEN 1 WHEN ? IS NOT NULL THEN 0 ELSE is_transfer END,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id IN (${chunk.map(() => '?').join(',')}) AND category_source != 'manual' AND is_transfer = 0
             AND (category_id IS NOT ? OR category_source != ? OR rule_id IS NOT ?)`,
          categoryId, simSource, simRule, newKind, newKind, ...chunk, categoryId, simSource, simRule,
        ).changes;
      }
    }

    return { transaction: getTransaction(db, id), rule, updatedSimilar };
  });
}

/**
 * PUT /api/transactions/:id/splits (docs/SPLITS.md). Non-empty `lines` make a manual split (validated against
 * the amount; transfers are refused with 400); `lines: []` removes an existing split, leaving the row manually
 * uncategorised (a row that is not split is left as it is). `remember` also upserts a learned rule with the
 * split as template (rule 7), returned in `rule`. "Apply to similar" does not exist for splits.
 */
export function putSplits(db: Db, id: number, input: SplitInput): TransactionPatchResponse {
  return transaction(db, () => {
    if (!get(db, 'SELECT 1 AS x FROM transactions WHERE id = ?', id)) throw new HttpError(404, 'Transactie niet gevonden');
    let rule: Rule | null = null;
    let ruleSkipped: SplitLearnSkip | null = null;
    if (input.lines.length === 0) {
      clearSplits(db, id, 'manual');
    } else {
      setSplits(db, id, input.lines, { source: 'manual' });
      if (input.remember) ({ rule, skipped: ruleSkipped } = learnSplit(db, id));
    }
    return { transaction: getTransaction(db, id), rule, updatedSimilar: 0, ruleSkipped };
  });
}

/** Add a manual (cash) transaction. External id 'manual:<uuid>'. Categorised by rules unless a category is given. */
export function createManualTransaction(db: Db, input: ManualTransactionInput): Transaction {
  const account = get<{ id: number; currency: string }>(db, 'SELECT id, currency FROM accounts WHERE id = ?', input.accountId);
  if (!account) throw new HttpError(400, 'Rekening bestaat niet');
  if (!isValidDate(input.bookingDate)) throw new HttpError(400, 'Datum is geen geldige datum (JJJJ-MM-DD)');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents === 0) throw new HttpError(400, 'Het bedrag moet een geheel aantal centen zijn en mag niet 0 zijn');
  const description = (input.description ?? '').trim();
  if (!description) throw new HttpError(400, 'Omschrijving is verplicht');
  if (description.length > 500) throw new HttpError(400, 'Omschrijving mag maximaal 500 tekens bevatten');
  const categoryId = input.categoryId ?? null;
  const kind = categoryId !== null ? categoryKind(db, categoryId) : null;
  if (categoryId !== null && kind === null) throw new HttpError(400, 'Categorie bestaat niet');

  return transaction(db, () => {
    // For a cash entry the description names the shop ('Bakker de Zon'), so normalise it like a counterparty.
    const merchant = normalizeMerchant({ description: '', counterpartyName: description });
    const id = run(
      db,
      `INSERT INTO transactions (account_id, external_id, source, status, booking_date, amount_cents, currency, description,
         merchant_key, payee, category_id, category_source, is_transfer)
       VALUES (?, ?, 'manual', 'booked', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      account.id, `manual:${randomUUID()}`, input.bookingDate, input.amountCents, account.currency, description,
      merchant.merchantKey, merchant.payee || description, categoryId, categoryId !== null ? 'manual' : 'none', kind === 'transfer' ? 1 : 0,
    ).lastInsertRowid;
    if (categoryId === null) categorizeTransactions(db, [id]);
    return getTransaction(db, id);
  });
}

/** Delete a manual transaction. Imported and bank transactions cannot be deleted. */
export function deleteManualTransaction(db: Db, id: number): void {
  const row = get<{ source: string }>(db, 'SELECT source FROM transactions WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Transactie niet gevonden');
  if (row.source !== 'manual') throw new HttpError(400, 'Alleen handmatig toegevoegde transacties kunnen worden verwijderd');
  run(db, 'DELETE FROM transactions WHERE id = ?', id);
}

/** At most this many similar transactions are listed for review (count is always the full number). */
const SIMILAR_ITEMS_MAX = 500;

/**
 * The other transactions that look like this one (for "ook toepassen op N vergelijkbare" and its review list),
 * and the condition a learned rule would get: field, value and direction.
 */
export function similarInfo(db: Db, id: number, cond?: RuleCondition): SimilarResponse {
  const row = get<{ amount_cents: number }>(db, 'SELECT amount_cents FROM transactions WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Transactie niet gevonden');
  const s = similarTransactions(db, id, cond);
  const shown = s.ids.slice(0, SIMILAR_ITEMS_MAX);
  const byId = new Map<number, Transaction>();
  for (let i = 0; i < shown.length; i += 500) {
    const chunk = shown.slice(i, i + 500);
    const rows = attachSplits(db, all(db, `${TX_SELECT} WHERE t.id IN (${chunk.map(() => '?').join(',')})`, ...chunk).map(rowToTransaction));
    for (const t of rows) byId.set(t.id, t);
  }
  const direction = cond ? cond.direction : s.field === null ? null : row.amount_cents > 0 ? 'in' : row.amount_cents < 0 ? 'out' : null;
  return {
    count: s.ids.length, field: s.field, value: s.value, direction,
    operator: cond ? cond.operator : s.field === null ? null : 'equals',
    items: shown.map((x) => byId.get(x)).filter((t): t is Transaction => t !== undefined),
  };
}
