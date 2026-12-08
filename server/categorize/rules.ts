// Rules engine: matching, applying rules to transactions, and learning from manual corrections.
import type { Rule, RuleCondition, RuleField, RuleOperator, RuleOrigin, RuleSplitLine } from '../../shared/types.ts';
import { all, bool, get, run, transaction, type Db, type SqlParam } from '../db/db.ts';
import { rowToRule } from '../db/mappers.ts';
import {
  applyTemplate, dropSplitLines, loadSplitLines, parseTemplate, sameLines, sharesFromAmounts, templateJson, writeSplitLines,
  type SplitLine,
} from '../ledger/splits.ts';
import { detectTransfers } from '../ledger/transfers.ts';
import { isPspKey, isPspName } from './normalize.ts';

/** A row of the `rules` table (snake_case, as SELECTed). */
export interface RuleRow {
  id: number;
  field: RuleField;
  operator: RuleOperator;
  value: string;
  direction: 'in' | 'out' | null;
  account_id: number | null;
  category_id: number | null;
  mark_transfer: number | boolean;
  set_payee: string | null;
  origin: RuleOrigin;
  priority: number;
  enabled: number | boolean;
  hit_count?: number;
  /** Optional split template (JSON [{categoryId, share}], shares in ppm). See docs/SPLITS.md. */
  split_json?: string | null;
}

/** The transaction fields rules look at. */
export interface TxLike {
  accountId: number;
  amountCents: number;
  description?: string | null;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  creditorId?: string | null;
  merchantKey?: string | null;
  payee?: string | null;
}

// ---------- precedence ----------

const ORIGIN_RANK: Record<RuleOrigin, number> = { user: 0, learned: 1, seed: 2 };
const FIELD_RANK: Record<RuleField, number> = {
  creditor_id: 0, counterparty_iban: 1, merchant_key: 2, counterparty_name: 3, description: 4, any_text: 5,
};
const OPERATOR_RANK: Record<RuleOperator, number> = { equals: 0, starts_with: 1, contains: 2, regex: 3 };

/** Sort order for rules: the first matching rule in this order wins. */
export function compareRules(a: RuleRow, b: RuleRow): number {
  return (
    (ORIGIN_RANK[a.origin] ?? 9) - (ORIGIN_RANK[b.origin] ?? 9) ||
    (FIELD_RANK[a.field] ?? 9) - (FIELD_RANK[b.field] ?? 9) ||
    (b.priority ?? 0) - (a.priority ?? 0) ||
    (OPERATOR_RANK[a.operator] ?? 9) - (OPERATOR_RANK[b.operator] ?? 9) ||
    a.id - b.id
  );
}

// ---------- matching ----------

/** Longest regex pattern we accept; longer patterns never match. */
export const MAX_REGEX_LENGTH = 200;
/** Regexes only look at this much text, which bounds the cost of a pathological pattern. */
const MAX_REGEX_INPUT = 1000;

/** Case- and accent-insensitive comparison form with collapsed whitespace. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function normalizeIban(s: string): string {
  return s.replace(/\s+/g, '').toUpperCase();
}

/** Compile a regex rule safely: case-insensitive, length-limited, null when invalid. */
export function compileRegex(pattern: string): RegExp | null {
  if (!pattern || pattern.length > MAX_REGEX_LENGTH) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function fieldText(field: RuleField, tx: TxLike): string {
  switch (field) {
    case 'creditor_id': return tx.creditorId ?? '';
    case 'counterparty_iban': return tx.counterpartyIban ?? '';
    case 'merchant_key': return tx.merchantKey ?? '';
    case 'counterparty_name': return tx.counterpartyName ?? '';
    case 'description': return tx.description ?? '';
    // Same composition as the rule editor's preview (server/api/rules.ts), so "test" and "apply" agree.
    case 'any_text': return [tx.payee, tx.merchantKey, tx.counterpartyName, tx.description].filter(Boolean).join(' ');
  }
}

type Test = (tx: TxLike) => boolean;

function compileRule(r: RuleRow): Test {
  const never: Test = () => false;
  const accountId = r.account_id ?? null;
  const direction = r.direction ?? null;
  const isIban = r.field === 'counterparty_iban';
  let textTest: (raw: string) => boolean;

  if (r.operator === 'regex') {
    const re = compileRegex(r.value);
    if (!re) return never;
    textTest = (raw) => re.test((isIban ? normalizeIban(raw) : raw.replace(/\s+/g, ' ').trim()).slice(0, MAX_REGEX_INPUT));
  } else {
    const needle = isIban ? normalizeIban(r.value) : foldText(r.value);
    if (!needle) return never;
    const fold = isIban ? normalizeIban : foldText;
    switch (r.operator) {
      case 'equals': textTest = (raw) => fold(raw) === needle; break;
      case 'starts_with': textTest = (raw) => fold(raw).startsWith(needle); break;
      case 'contains': textTest = (raw) => fold(raw).includes(needle); break;
      default: return never;
    }
  }

  return (tx) => {
    if (accountId !== null && tx.accountId !== accountId) return false;
    if (direction === 'in' && !(tx.amountCents > 0)) return false;
    if (direction === 'out' && !(tx.amountCents < 0)) return false;
    const raw = fieldText(r.field, tx);
    return raw !== '' && textTest(raw);
  };
}

/** Build a matcher once (sorted + compiled) for applying many transactions. */
export function createMatcher(rules: RuleRow[]): (tx: TxLike) => RuleRow | null {
  const compiled = rules
    .filter((r) => bool(r.enabled))
    .sort(compareRules)
    .map((r) => ({ rule: r, test: compileRule(r) }));
  return (tx) => {
    for (const c of compiled) if (c.test(tx)) return c.rule;
    return null;
  };
}

/**
 * The winning rule for a transaction, or null. Precedence: enabled only; origin user > learned > seed;
 * field strength creditor_id > counterparty_iban > merchant_key > counterparty_name > description > any_text;
 * priority (higher first); operator equals > starts_with > contains > regex; lowest id.
 */
export function matchRules(rules: RuleRow[], tx: TxLike): RuleRow | null {
  return createMatcher(rules)(tx);
}

// ---------- applying ----------

interface TxRow {
  id: number;
  account_id: number;
  amount_cents: number;
  description: string | null;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  creditor_id: string | null;
  merchant_key: string | null;
  payee: string | null;
  category_id: number | null;
  category_source: string;
  rule_id: number | null;
  is_transfer: number;
  is_split: number;
}

function toTxLike(r: TxRow): TxLike {
  return {
    accountId: r.account_id,
    amountCents: r.amount_cents,
    description: r.description,
    counterpartyName: r.counterparty_name,
    counterpartyIban: r.counterparty_iban,
    creditorId: r.creditor_id,
    merchantKey: r.merchant_key,
    payee: r.payee,
  };
}

const TX_COLUMNS = `id, account_id, amount_cents, description, counterparty_name, counterparty_iban, creditor_id, merchant_key,
  payee, category_id, category_source, rule_id, is_transfer, is_split`;

/**
 * Rows rules may touch: not manually categorised (a manual split has category_source 'manual' too, so it is
 * never overwritten), and not an own-account transfer found by detectTransfers (is_transfer = 1 without a rule;
 * those keep the transfer category that detection assigned).
 */
const ELIGIBLE = `category_source != 'manual' AND NOT (is_transfer = 1 AND rule_id IS NULL)`;

function loadEligible(db: Db, txIds?: number[]): TxRow[] {
  if (!txIds) return all<TxRow>(db, `SELECT ${TX_COLUMNS} FROM transactions WHERE ${ELIGIBLE} ORDER BY id`);
  const out: TxRow[] = [];
  const ids = [...new Set(txIds)];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(...all<TxRow>(
      db,
      `SELECT ${TX_COLUMNS} FROM transactions WHERE id IN (${chunk.map(() => '?').join(',')}) AND ${ELIGIBLE} ORDER BY id`,
      ...chunk,
    ));
  }
  return out;
}

/**
 * Apply the rules to transactions that are not manually categorised (all of them when txIds is omitted).
 * Sets category_id, category_source = 'rule', rule_id, payee (rule.set_payee) and is_transfer (rule.mark_transfer
 * or a transfer-kind category). A rule with a split template (rules.split_json) splits the row instead
 * (transaction_splits lines with source 'rule', docs/SPLITS.md rule 5); rule splits are recomputed on every run,
 * so they follow template changes. Manual splits (category_source 'manual') are never touched. A row whose rule
 * no longer matches loses its rule category, rule split and rule transfer flag. Returns the number of rows changed.
 *
 * The transfer flag of an eligible row is owned by the rules: rows flagged by transfer detection have
 * rule_id NULL and are not eligible, so an eligible row with is_transfer = 1 was flagged by a rule.
 */
export function categorizeTransactions(db: Db, txIds?: number[]): number {
  if (txIds && txIds.length === 0) return 0;
  return transaction(db, () => {
    // Full re-apply: re-validate transfer flags that have no rule behind them first (see below).
    const recheck = txIds ? null : recheckDetectedTransfers(db);
    const rules = all<RuleRow>(db, 'SELECT * FROM rules WHERE enabled = 1');
    const transferCategories = new Set(all<{ id: number }>(
      db,
      `SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE g.kind = 'transfer'`,
    ).map((r) => r.id));
    const match = createMatcher(rules);
    // A winning rule that only renames (no category, no split, no transfer flag) should not block a category rule.
    const templates = new Map<number, RuleSplitLine[]>();
    for (const r of rules) {
      const t = parseTemplate(r.split_json);
      if (t) templates.set(r.id, t);
    }
    const categorises = (r: RuleRow) => r.category_id !== null || templates.has(r.id);
    const matchCategory = createMatcher(rules.filter(categorises));
    // Templates are JSON (no foreign key): a line whose category was deleted becomes an uncategorised line.
    const categoryIds = new Set(all<{ id: number }>(db, 'SELECT id FROM categories').map((r) => r.id));
    const update = db.prepare(
      `UPDATE transactions SET category_id = ?, category_source = ?, rule_id = ?, payee = ?, is_transfer = ?, is_split = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    );
    const hits = new Map<number, number>();
    let changed = 0;

    for (const row of loadEligible(db, txIds)) {
      const tx = toTxLike(row);
      const rule = match(tx);
      let categoryId: number | null = row.category_id;
      let source = row.category_source;
      let ruleId: number | null = row.rule_id;
      let payee = row.payee;
      let isTransfer = row.is_transfer ? 1 : 0;
      /** Lines the row should be split into (rule split), or null for an unsplit row. */
      let lines: SplitLine[] | null = null;

      if (rule) {
        const catRule = !categorises(rule) && !bool(rule.mark_transfer) ? (matchCategory(tx) ?? rule) : rule;
        const markTransfer = bool(rule.mark_transfer) || bool(catRule.mark_transfer);
        const template = markTransfer ? undefined : templates.get(catRule.id);
        if (template) {
          // Rule 5: a split template; fewer than 2 non-zero lines fall back to one category.
          const applied = applyTemplate(row.amount_cents, template);
          if ('lines' in applied) {
            lines = applied.lines.map((l) => ({ categoryId: categoryIds.has(l.categoryId) ? l.categoryId : null, amountCents: l.amountCents, memo: null }));
            categoryId = null;
          } else {
            categoryId = applied.categoryId !== null && categoryIds.has(applied.categoryId) ? applied.categoryId : null;
          }
          source = lines || categoryId !== null ? 'rule' : 'none';
          ruleId = catRule.id;
        } else {
          categoryId = catRule.category_id;
          source = categoryId !== null ? 'rule' : 'none';
          ruleId = catRule.category_id !== null ? catRule.id : rule.id;
        }
        if (rule.set_payee) payee = rule.set_payee;
        const transfer = markTransfer || (categoryId !== null && transferCategories.has(categoryId));
        isTransfer = transfer ? 1 : 0;
      } else if (row.category_source === 'rule' || row.rule_id !== null) {
        // The rule that categorised (or split) this row no longer matches (deleted, disabled or edited).
        categoryId = null;
        source = 'none';
        ruleId = null;
        isTransfer = 0;
      } else if (row.is_split) {
        // A rule split without a rule behind it (should not happen): keep it as it is.
        continue;
      }

      const isSplit = lines ? 1 : 0;
      const linesChanged = lines
        ? !row.is_split || !sameLines(loadSplitLines(db, row.id), lines)
        : row.is_split === 1;
      if (
        !linesChanged && categoryId === row.category_id && source === row.category_source && ruleId === row.rule_id &&
        payee === row.payee && isTransfer === (row.is_transfer ? 1 : 0)
      ) continue;

      if (linesChanged) {
        if (lines) writeSplitLines(db, row.id, lines, 'rule');
        else dropSplitLines(db, row.id);
      }
      update.run(categoryId, source, ruleId, payee, isTransfer, isSplit, row.id);
      if (!recheck?.before.has(row.id)) changed++; // re-checked rows are counted against their old state below
      if (ruleId !== null && ruleId !== row.rule_id) hits.set(ruleId, (hits.get(ruleId) ?? 0) + 1);
    }

    for (const [id, n] of hits) run(db, 'UPDATE rules SET hit_count = hit_count + ? WHERE id = ?', n, id);
    if (recheck) changed += recheck.countChanged();
    return changed;
  });
}

interface FlagState {
  id: number;
  category_id: number | null;
  category_source: string;
  rule_id: number | null;
  is_transfer: number;
  transfer_account_id: number | null;
  transfer_pair_id: number | null;
}

const FLAG_COLUMNS = 'id, category_id, category_source, rule_id, is_transfer, transfer_account_id, transfer_pair_id';

/**
 * Non-manual rows with is_transfer = 1 and no rule were flagged by transfer detection, or by a rule that has
 * since been deleted (the foreign key nulls rule_id). The two look the same, so reset them all and let
 * detection flag the real transfers again (deterministic, so those end up as they were). The orphans are
 * then ordinary rows for the rules pass. Returns a counter for rows whose final state differs from before.
 */
function recheckDetectedTransfers(db: Db): { before: Map<number, FlagState>; countChanged: () => number } {
  const flagged = all<FlagState>(
    db,
    `SELECT ${FLAG_COLUMNS} FROM transactions WHERE is_transfer = 1 AND rule_id IS NULL AND category_source != 'manual'`,
  );
  const before = new Map(flagged.map((r) => [r.id, { ...r }]));
  const ids = [...before.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const marks = chunk.map(() => '?').join(',');
    run(
      db,
      `UPDATE transactions SET is_transfer = 0, transfer_account_id = NULL, transfer_pair_id = NULL, category_id = NULL,
         category_source = 'none' WHERE id IN (${marks})`,
      ...chunk,
    );
    run(db, `UPDATE transactions SET transfer_pair_id = NULL WHERE transfer_pair_id IN (${marks})`, ...chunk);
  }
  if (ids.length > 0) detectTransfers(db);
  return {
    before,
    countChanged: () => {
      let n = 0;
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        for (const r of all<FlagState>(db, `SELECT ${FLAG_COLUMNS} FROM transactions WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk)) {
          const b = before.get(r.id)!;
          const same = b.category_id === r.category_id && b.category_source === r.category_source && b.rule_id === r.rule_id &&
            b.is_transfer === r.is_transfer && b.transfer_account_id === r.transfer_account_id && b.transfer_pair_id === r.transfer_pair_id;
          if (!same) n++;
        }
      }
      return n;
    },
  };
}

// ---------- learning ----------

interface IdentRow {
  id: number;
  amount_cents: number;
  is_split?: number;
  creditor_id: string | null;
  counterparty_iban: string | null;
  counterparty_name: string | null;
  merchant_key: string | null;
}

export interface Identifier {
  field: Extract<RuleField, 'creditor_id' | 'counterparty_iban' | 'merchant_key' | 'counterparty_name'>;
  value: string;
}

const IDENT_COLUMN: Record<Identifier['field'], string> = {
  creditor_id: 'creditor_id',
  counterparty_iban: 'counterparty_iban',
  merchant_key: 'merchant_key',
  counterparty_name: 'counterparty_name',
};

function isOwnIban(db: Db, iban: string): boolean {
  return get(db, 'SELECT 1 AS x FROM accounts WHERE iban = ?', normalizeIban(iban)) !== undefined;
}

/**
 * The strongest stable identifier of a transaction's counterparty:
 * creditor_id > counterparty_iban (never one of the user's own accounts) > merchant_key > counterparty_name.
 * For payment intermediaries (Mollie, PayPal, Tikkie, ...) the creditor id, IBAN and name are shared by many
 * shops, so only a merchant key naming the actual shop counts. Description-only rows have no identifier.
 */
export function strongestIdentifier(db: Db, row: IdentRow): Identifier | null {
  const intermediary = isPspName(row.counterparty_name) || isPspKey(row.merchant_key);
  const creditor = row.creditor_id?.trim();
  if (creditor && !intermediary) return { field: 'creditor_id', value: creditor };
  const iban = row.counterparty_iban ? normalizeIban(row.counterparty_iban) : '';
  // An own-account IBAN means a transfer between the user's accounts (whose name is the user's own): never learn.
  if (iban && isOwnIban(db, iban)) return null;
  if (iban && !intermediary) return { field: 'counterparty_iban', value: iban };
  if (row.merchant_key && !isPspKey(row.merchant_key)) return { field: 'merchant_key', value: row.merchant_key };
  const name = row.counterparty_name?.trim();
  if (name && !intermediary) return { field: 'counterparty_name', value: name };
  return null;
}

function loadIdentRow(db: Db, txId: number): IdentRow | undefined {
  return get<IdentRow>(
    db,
    'SELECT id, amount_cents, is_split, creditor_id, counterparty_iban, counterparty_name, merchant_key FROM transactions WHERE id = ?',
    txId,
  );
}

function directionOf(cents: number): 'in' | 'out' | null {
  return cents > 0 ? 'in' : cents < 0 ? 'out' : null;
}

/** Upsert the origin='learned' rule for an identifier + direction (one per pair). */
function upsertLearnedRule(
  db: Db, ident: { field: RuleField; value: string; operator?: RuleOperator }, direction: 'in' | 'out' | null,
  action: { categoryId: number | null; markTransfer: number; splitJson: string | null },
): Rule {
  return transaction(db, () => {
    const existing = findLearnedRule(db, ident, direction);
    let id: number;
    if (existing) {
      id = existing.id;
      run(
        db,
        `UPDATE rules SET category_id = ?, mark_transfer = ?, split_json = ?, enabled = 1,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
        action.categoryId, action.markTransfer, action.splitJson, id,
      );
    } else {
      id = run(
        db,
        `INSERT INTO rules (field, operator, value, direction, account_id, category_id, mark_transfer, set_payee, origin, priority, enabled, split_json)
         VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, 'learned', 0, 1, ?)`,
        ident.field, ident.operator ?? 'equals', ident.value, direction, action.categoryId, action.markTransfer, action.splitJson,
      ).lastInsertRowid;
    }
    return rowToRule(get(db, 'SELECT * FROM rules WHERE id = ?', id)!);
  });
}

function findLearnedRule(db: Db, ident: { field: RuleField; value: string; operator?: RuleOperator }, direction: 'in' | 'out' | null): { id: number } | undefined {
  return get<{ id: number }>(
    db,
    `SELECT id FROM rules
     WHERE origin = 'learned' AND field = ? AND operator = ? AND lower(value) = lower(?) AND direction IS ? AND account_id IS NULL
     ORDER BY id LIMIT 1`,
    ident.field, ident.operator ?? 'equals', ident.value, direction,
  );
}

/**
 * Learn from a manual categorisation: upsert an origin='learned' rule (operator 'equals') keyed on the
 * strongest identifier and the transaction's direction (so 'Belastingdienst in' and 'out' stay separate).
 * A transfer-kind category makes the rule mark transfers. categoryId = null removes the learned rule.
 * A learned split template on that rule is replaced by the category. Split transactions are never a source
 * (docs/SPLITS.md rule 9; "remember" on a split uses learnSplitFromCorrection).
 * Returns the rule, or null when nothing can be learned.
 */
export function learnFromCorrection(db: Db, txId: number, categoryId: number | null, cond?: RuleCondition): Rule | null {
  const row = loadIdentRow(db, txId);
  if (!row || row.is_split) return null;
  // An edited condition (the review page) replaces the strongest identifier, operator and direction.
  const ident = cond ? { field: cond.field, value: cond.value, operator: cond.operator } : strongestIdentifier(db, row);
  if (!ident) return null;
  const direction = cond ? cond.direction : directionOf(row.amount_cents);

  return transaction(db, () => {
    if (categoryId === null) {
      const existing = findLearnedRule(db, ident, direction);
      if (existing) run(db, 'DELETE FROM rules WHERE id = ?', existing.id);
      return null;
    }
    const kind = get<{ kind: string }>(
      db,
      'SELECT g.kind FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE c.id = ?',
      categoryId,
    )?.kind;
    return upsertLearnedRule(db, ident, direction, { categoryId, markTransfer: kind === 'transfer' ? 1 : 0, splitJson: null });
  });
}

/**
 * "Remember this split" (docs/SPLITS.md rule 7): upsert the origin='learned' rule for the transaction's strongest
 * identifier and direction (as learnFromCorrection) with a split template whose shares come from the current
 * line amounts, and category_id NULL. Null when the row is not split, has no identifier, or its lines cannot be
 * a template (an uncategorised line, a line with the opposite sign, or a line too small for a 1 ppm share).
 */
export function learnSplitFromCorrection(db: Db, txId: number): Rule | null {
  return learnSplit(db, txId).rule;
}

/** Why "remember" did not create a rule: the lines cannot be a template, or the row has no identifier to key on. */
export type SplitLearnSkip = 'invalid-template' | 'no-identifier';

/**
 * learnSplitFromCorrection with the reason when no rule was made. The template is checked first, so a split the
 * user can fix (an uncategorised line, a line the other way, a line too small) is never reported as a missing
 * counterparty.
 */
export function learnSplit(db: Db, txId: number): { rule: Rule; skipped: null } | { rule: null; skipped: SplitLearnSkip } {
  const row = loadIdentRow(db, txId);
  if (!row || !row.is_split) return { rule: null, skipped: 'invalid-template' };
  const lines = loadSplitLines(db, txId);
  if (lines.length < 2 || lines.some((l) => l.categoryId === null)) return { rule: null, skipped: 'invalid-template' };
  const shares = sharesFromAmounts(lines.map((l) => l.amountCents), row.amount_cents);
  if (!shares) return { rule: null, skipped: 'invalid-template' };
  const ident = strongestIdentifier(db, row);
  if (!ident) return { rule: null, skipped: 'no-identifier' };
  const template: RuleSplitLine[] = lines.map((l, i) => ({ categoryId: l.categoryId!, share: shares[i] }));
  return { rule: upsertLearnedRule(db, ident, directionOf(row.amount_cents), { categoryId: null, markTransfer: 0, splitJson: templateJson(template) }), skipped: null };
}

/**
 * Other transactions with the same strongest identifier and the same direction that are not manually
 * categorised and not split (the candidates for "apply to similar").
 */
export function similarTransactions(db: Db, txId: number, cond?: RuleCondition): { field: RuleField | null; value: string | null; ids: number[] } {
  const row = loadIdentRow(db, txId);
  // A split row is never a source, and split rows are never candidates (docs/SPLITS.md rule 9).
  if (!row || row.is_split) return { field: null, value: null, ids: [] };
  if (cond) return { field: cond.field, value: cond.value, ids: matchingCandidates(db, txId, cond) };
  const ident = strongestIdentifier(db, row);
  if (!ident) return { field: null, value: null, ids: [] };
  const col = IDENT_COLUMN[ident.field];
  const match = ident.field === 'counterparty_name' ? `lower(${col}) = lower(?)` : `${col} = ?`;
  const sign = row.amount_cents > 0 ? 'amount_cents > 0' : row.amount_cents < 0 ? 'amount_cents < 0' : 'amount_cents = 0';
  const params: SqlParam[] = [txId, ident.value];
  const ids = all<{ id: number }>(
    db,
    `SELECT id FROM transactions
     WHERE id != ? AND ${match} AND ${sign} AND category_source != 'manual' AND is_transfer = 0 AND is_split = 0
     ORDER BY booking_date DESC, id DESC`,
    ...params,
  ).map((r) => r.id);
  return { field: ident.field, value: ident.value, ids };
}

/**
 * Transactions an edited condition matches, with the same engine that applies rules (createMatcher), among the rows
 * "apply to similar" may change: not this one, not manual, not a transfer, not split. Newest first.
 */
function matchingCandidates(db: Db, txId: number, cond: RuleCondition): number[] {
  const test = createMatcher([{
    id: 0, field: cond.field, operator: cond.operator, value: cond.value, direction: cond.direction, account_id: null,
    category_id: null, mark_transfer: 0, set_payee: null, origin: 'user', priority: 0, enabled: 1,
  }]);
  const rows = all<TxRow & { booking_date: string }>(
    db,
    `SELECT ${TX_COLUMNS}, booking_date FROM transactions
     WHERE id != ? AND category_source != 'manual' AND is_transfer = 0 AND is_split = 0
     ORDER BY booking_date DESC, id DESC`,
    txId,
  );
  return rows.filter((r) => test(toTxLike(r)) !== null).map((r) => r.id);
}
