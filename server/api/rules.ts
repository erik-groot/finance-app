// Categorisation rules: CRUD, re-apply over history, and a dry-run "test" for the rule editor.
// A rule either sets one category or splits (RuleInput.split: a template [{categoryId, share}] in ppm,
// docs/SPLITS.md); categoryId must then be null.
import type { AppContext } from '../app.ts';
import { all, get, run, type Db, type SqlParam } from '../db/db.ts';
import { TX_SELECT, attachSplits, rowToRule, rowToTransaction } from '../db/mappers.ts';
import { categorizeTransactions } from '../categorize/rules.ts';
import { templateJson, validateTemplate } from '../ledger/splits.ts';
import type { Rule, RuleField, RuleInput, RuleOperator, Transaction } from '../../shared/types.ts';
import {
  bad, has, idParam, normalizeIban, optBool, optInt, optNullId, optNullStr, readObject, reqEnum, reqStr,
  requireRef, requireRow, type Obj, type Routes,
} from './util.ts';

export const RULE_FIELDS: readonly RuleField[] = ['creditor_id', 'counterparty_iban', 'merchant_key', 'counterparty_name', 'description', 'any_text'];
export const RULE_OPERATORS: readonly RuleOperator[] = ['equals', 'contains', 'starts_with', 'regex'];
const DIRECTIONS = ['in', 'out'] as const;

/** A fully specified rule (defaults applied), as validated from a POST body or a PATCH merged onto a stored rule. */
export type RuleSpec = Required<RuleInput>;

function ruleToSpec(r: Rule): RuleSpec {
  return {
    field: r.field, operator: r.operator, value: r.value, direction: r.direction, accountId: r.accountId,
    categoryId: r.categoryId, markTransfer: r.markTransfer, setPayee: r.setPayee, priority: r.priority, enabled: r.enabled,
    split: r.split && r.split.length > 0 ? r.split : null,
  };
}

const DEFAULT_SPEC: Omit<RuleSpec, 'field' | 'operator' | 'value'> = {
  direction: null, accountId: null, categoryId: null, markTransfer: false, setPayee: null, priority: 0, enabled: true, split: null,
};

/**
 * Validate a rule body. `base` is the stored rule for PATCH (only present keys change), or null for POST/test
 * (field, operator and value are required). The split template's shape is checked here, its categories in
 * assertRefs. Sending both a category and a split is refused; on PATCH, setting one clears the other.
 */
export function parseRuleInput(o: Obj, base: RuleSpec | null): RuleSpec {
  const spec: RuleSpec = base ? { ...base } : { ...DEFAULT_SPEC, field: 'any_text', operator: 'contains', value: '' };
  if (!base || has(o, 'field')) spec.field = reqEnum(o, 'field', 'Veld', RULE_FIELDS);
  if (!base || has(o, 'operator')) spec.operator = reqEnum(o, 'operator', 'Vergelijking', RULE_OPERATORS);
  if (!base || has(o, 'value')) spec.value = reqStr(o, 'value', 'Waarde', 200);
  if (has(o, 'direction')) spec.direction = o.direction === null ? null : reqEnum(o, 'direction', 'Richting', DIRECTIONS);
  const accountId = optNullId(o, 'accountId', 'Rekening');
  if (accountId !== undefined) spec.accountId = accountId;
  const categoryId = optNullId(o, 'categoryId', 'Categorie');
  if (categoryId !== undefined) spec.categoryId = categoryId;
  const markTransfer = optBool(o, 'markTransfer', 'Markeren als overboeking');
  if (markTransfer !== undefined) spec.markTransfer = markTransfer;
  const setPayee = optNullStr(o, 'setPayee', 'Naam', 100);
  if (setPayee !== undefined) spec.setPayee = setPayee;
  const priority = optInt(o, 'priority', 'Prioriteit', -1000, 1000);
  if (priority !== undefined) spec.priority = priority;
  const enabled = optBool(o, 'enabled', 'Actief');
  if (enabled !== undefined) spec.enabled = enabled;
  if (has(o, 'split')) {
    if (o.split === null) spec.split = null;
    else {
      if (!Array.isArray(o.split)) bad('Splitsen moet een lijst met regels zijn');
      spec.split = o.split.map((l: unknown) => {
        if (l === null || typeof l !== 'object' || Array.isArray(l)) bad('Ongeldige regel in de verdeling');
        const { categoryId, share } = l as Obj;
        return { categoryId: categoryId as number, share: share as number };
      });
      if (categoryId !== undefined && categoryId !== null) bad('Een regel met een verdeling (splitsen) kan geen categorie hebben');
      spec.categoryId = null;
    }
  } else if (categoryId !== undefined && categoryId !== null) {
    spec.split = null; // switching a splitting rule back to one category
  }
  if (spec.split !== null && spec.markTransfer) bad('Een regel die splitst kan niet ook als overboeking markeren');

  // IBANs are stored without spaces in uppercase; compare like with like.
  if (spec.field === 'counterparty_iban' && spec.operator !== 'regex') spec.value = normalizeIban(spec.value);
  if (spec.operator === 'regex') {
    try {
      new RegExp(spec.value, 'i');
    } catch {
      bad('De reguliere expressie is ongeldig');
    }
  }
  return spec;
}

/**
 * Referenced account/category exist; a split template is valid (2+ lines, ppm Σ 1 000 000, expense/income).
 * `checkTemplate` false (a PATCH without `split`) keeps the stored template as it is: a partial edit such as the
 * priority or "Actief" must not fail on a template line whose category was deleted before migration 004.
 */
function assertRefs(db: Db, spec: RuleSpec, checkTemplate = true): void {
  if (spec.accountId !== null) requireRef(db, 'accounts', spec.accountId, 'Rekening');
  if (spec.categoryId !== null) requireRef(db, 'categories', spec.categoryId, 'Categorie');
  if (spec.split !== null && checkTemplate) spec.split = validateTemplate(db, spec.split);
}

function assertHasAction(spec: RuleSpec): void {
  if (spec.categoryId === null && spec.split === null && !spec.markTransfer && spec.setPayee === null) {
    bad('Een regel moet een categorie instellen, splitsen, een naam instellen of als overboeking markeren');
  }
}

function loadRule(db: Db, id: number): Rule {
  return rowToRule(get(db, 'SELECT * FROM rules WHERE id = ?', id)!);
}

export function listRules(db: Db): Rule[] {
  return all(
    db,
    `SELECT * FROM rules
     ORDER BY CASE origin WHEN 'user' THEN 0 WHEN 'learned' THEN 1 ELSE 2 END, priority DESC, id`,
  ).map(rowToRule);
}

// ---------- dry run ----------

interface TxMatchRow {
  id: number;
  account_id: number;
  amount_cents: number;
  description: string | null;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  creditor_id: string | null;
  merchant_key: string | null;
  payee: string | null;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Text a rule field looks at. `any_text` combines the human-readable fields. */
function fieldText(field: RuleField, t: TxMatchRow): string {
  switch (field) {
    case 'creditor_id': return t.creditor_id ?? '';
    case 'counterparty_iban': return t.counterparty_iban ?? '';
    case 'merchant_key': return t.merchant_key ?? '';
    case 'counterparty_name': return t.counterparty_name ?? '';
    case 'description': return t.description ?? '';
    case 'any_text': return [t.payee, t.merchant_key, t.counterparty_name, t.description].filter(Boolean).join(' ');
  }
}

/**
 * Does this single rule match a transaction? Case-insensitive, whitespace-collapsed.
 * Used only for the editor preview: precedence between rules is the categorize module's job.
 */
export function makeRuleMatcher(spec: RuleSpec): (t: TxMatchRow) => boolean {
  const needle = squash(spec.value);
  const re = spec.operator === 'regex' ? new RegExp(spec.value, 'i') : null;
  return (t) => {
    if (spec.accountId !== null && t.account_id !== spec.accountId) return false;
    if (spec.direction === 'in' && t.amount_cents <= 0) return false;
    if (spec.direction === 'out' && t.amount_cents >= 0) return false;
    const raw = fieldText(spec.field, t);
    if (raw === '') return false;
    if (re) return re.test(raw);
    const hay = squash(raw);
    switch (spec.operator) {
      case 'equals': return hay === needle;
      case 'starts_with': return hay.startsWith(needle);
      default: return hay.includes(needle);
    }
  };
}

export function testRule(db: Db, spec: RuleSpec, sampleSize = 20): { count: number; sample: Transaction[] } {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (spec.accountId !== null) { where.push('account_id = ?'); params.push(spec.accountId); }
  const rows = all<TxMatchRow>(
    db,
    `SELECT id, account_id, amount_cents, description, counterparty_name, counterparty_iban, creditor_id, merchant_key, payee
     FROM transactions ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY booking_date DESC, id DESC`,
    ...params,
  );
  const matches = makeRuleMatcher(spec);
  const ids: number[] = [];
  for (const t of rows) if (matches(t)) ids.push(t.id);
  const sampleIds = ids.slice(0, sampleSize);
  const sample = sampleIds.length === 0
    ? []
    : attachSplits(db, all(db, `${TX_SELECT} WHERE t.id IN (${sampleIds.map(() => '?').join(',')}) ORDER BY t.booking_date DESC, t.id DESC`, ...sampleIds)
      .map(rowToTransaction));
  return { count: ids.length, sample };
}

// ---------- routes ----------

export function registerRuleRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.get('/api/rules', () => listRules(db));

  r.post('/api/rules', async ({ req }) => {
    const spec = parseRuleInput(await readObject(req), null);
    assertRefs(db, spec);
    assertHasAction(spec);
    const id = run(
      db,
      `INSERT INTO rules (field, operator, value, direction, account_id, category_id, mark_transfer, set_payee, origin, priority, enabled, split_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, ?, ?)`,
      spec.field, spec.operator, spec.value, spec.direction, spec.accountId, spec.categoryId,
      spec.markTransfer ? 1 : 0, spec.setPayee, spec.priority, spec.enabled ? 1 : 0, templateJson(spec.split),
    ).lastInsertRowid;
    return loadRule(db, id);
  });

  r.patch('/api/rules/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'rules', id);
    const body = await readObject(req);
    const spec = parseRuleInput(body, ruleToSpec(loadRule(db, id)));
    assertRefs(db, spec, has(body, 'split'));
    assertHasAction(spec);
    run(
      db,
      `UPDATE rules SET field = ?, operator = ?, value = ?, direction = ?, account_id = ?, category_id = ?, mark_transfer = ?,
         set_payee = ?, priority = ?, enabled = ?, split_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
      spec.field, spec.operator, spec.value, spec.direction, spec.accountId, spec.categoryId, spec.markTransfer ? 1 : 0,
      spec.setPayee, spec.priority, spec.enabled ? 1 : 0, templateJson(spec.split), id,
    );
    return loadRule(db, id);
  });

  r.delete('/api/rules/:id', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'rules', id);
    run(db, 'DELETE FROM rules WHERE id = ?', id);
    // rule_id is ON DELETE SET NULL: re-run the rules so rows don't keep the deleted rule's category/transfer flag.
    const updated = categorizeTransactions(db);
    return { ok: true, updated };
  });

  r.post('/api/rules/reapply', async () => ({ updated: await categorizeTransactions(db) }));

  r.post('/api/rules/test', async ({ req }) => {
    const spec = parseRuleInput(await readObject(req), null);
    if (spec.split !== null) spec.split = validateTemplate(db, spec.split);
    return testRule(db, spec);
  });
}
