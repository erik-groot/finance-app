// Row -> API object mappers. Keep SQL column names snake_case and API camelCase.
import type {
  Account, BalanceSnapshot, Category, CategoryGroup, ImportRecord, Rule, RuleSplitLine, Transaction,
} from '../../shared/types.ts';
import { bool } from './db.ts';

type R = Record<string, any>;

export const ACCOUNT_COLUMNS = `a.id, a.name, a.type, a.institution, a.iban, a.card_last4, a.portfolio_number, a.currency, a.color,
  a.include_in_net_worth, a.is_housing, a.is_archived, a.sort_order, a.eb_connection_id, a.on_budget,
  (SELECT COUNT(*) FROM bank_connections bc WHERE bc.id = a.eb_connection_id AND bc.status = 'active') AS bank_linked`;

export function rowToAccount(r: R): Account {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    institution: r.institution,
    iban: r.iban ?? null,
    cardLast4: r.card_last4 ?? null,
    portfolioNumber: r.portfolio_number ?? null,
    currency: r.currency,
    color: r.color ?? null,
    includeInNetWorth: bool(r.include_in_net_worth),
    isHousing: r.is_housing === undefined ? false : bool(r.is_housing),
    isArchived: bool(r.is_archived),
    sortOrder: r.sort_order ?? 0,
    bankLinked: Number(r.bank_linked ?? 0) > 0,
    onBudget: r.on_budget === undefined ? true : bool(r.on_budget),
  };
}

/** SELECT list for transactions joined with account + category: `FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id` */
export const TX_SELECT = `SELECT t.*, a.name AS account_name, c.name AS category_name, c.color AS category_color
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id`;

export function rowToTransaction(r: R): Transaction {
  return {
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name ?? '',
    source: r.source,
    status: r.status,
    bookingDate: r.booking_date,
    valueDate: r.value_date ?? null,
    amountCents: r.amount_cents,
    currency: r.currency,
    originalAmountCents: r.original_amount_cents ?? null,
    originalCurrency: r.original_currency ?? null,
    description: r.description ?? '',
    counterpartyName: r.counterparty_name ?? null,
    counterpartyIban: r.counterparty_iban ?? null,
    creditorId: r.creditor_id ?? null,
    mandateRef: r.mandate_ref ?? null,
    paymentRef: r.payment_ref ?? null,
    bankCode: r.bank_code ?? null,
    merchantKey: r.merchant_key ?? null,
    payee: r.payee || r.counterparty_name || r.description || '',
    balanceAfterCents: r.balance_after_cents ?? null,
    categoryId: r.category_id ?? null,
    categoryName: r.category_name ?? null,
    categoryColor: r.category_color ?? null,
    categorySource: r.category_source,
    ruleId: r.rule_id ?? null,
    isTransfer: bool(r.is_transfer),
    transferAccountId: r.transfer_account_id ?? null,
    notes: r.notes ?? null,
    isSplit: bool(r.is_split),
    splits: [], // filled by attachSplits()
  };
}

export const CATEGORY_SELECT = `SELECT c.*, g.name AS group_name, g.kind AS group_kind
  FROM categories c JOIN category_groups g ON g.id = c.group_id`;

export function rowToCategory(r: R): Category {
  return {
    id: r.id,
    groupId: r.group_id,
    groupName: r.group_name,
    kind: r.group_kind,
    name: r.name,
    color: r.color,
    icon: r.icon ?? null,
    isHidden: bool(r.is_hidden),
    sortOrder: r.sort_order ?? 0,
    note: r.note ?? null,
  };
}

export function rowToCategoryGroup(r: R): CategoryGroup {
  return { id: r.id, name: r.name, kind: r.kind, sortOrder: r.sort_order ?? 0 };
}

export function rowToRule(r: R): Rule {
  return {
    id: r.id,
    field: r.field,
    operator: r.operator,
    value: r.value,
    direction: r.direction ?? null,
    accountId: r.account_id ?? null,
    categoryId: r.category_id ?? null,
    markTransfer: bool(r.mark_transfer),
    setPayee: r.set_payee ?? null,
    origin: r.origin,
    priority: r.priority ?? 0,
    hitCount: r.hit_count ?? 0,
    enabled: bool(r.enabled),
    split: parseSplitJson(r.split_json),
  };
}

export function rowToSnapshot(r: R): BalanceSnapshot {
  return {
    id: r.id,
    accountId: r.account_id,
    date: r.date,
    balanceCents: r.balance_cents,
    source: r.source,
    note: r.note ?? null,
  };
}

export function rowToImport(r: R): ImportRecord {
  let warnings: string[] = [];
  try { warnings = r.warnings_json ? JSON.parse(r.warnings_json) : []; } catch { /* ignore */ }
  return {
    id: r.id,
    filename: r.filename,
    format: r.format,
    rowsTotal: r.rows_total,
    rowsNew: r.rows_new,
    rowsDuplicate: r.rows_duplicate,
    warnings,
    createdAt: r.created_at,
  };
}

function parseSplitJson(v: unknown): RuleSplitLine[] | null {
  if (typeof v !== 'string' || !v) return null;
  try {
    const arr = JSON.parse(v);
    return Array.isArray(arr) ? arr.filter((l) => l && Number.isInteger(l.categoryId) && Number.isInteger(l.share)) : null;
  } catch {
    return null;
  }
}

/** Attach split lines to transactions (one query for all ids). Mutates and returns the list. */
export function attachSplits(db: import('./db.ts').Db, txs: Transaction[]): Transaction[] {
  const split = txs.filter((t) => t.isSplit);
  if (split.length === 0) return txs;
  const byId = new Map(split.map((t) => [t.id, t]));
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = db.prepare(
      `SELECT s.*, c.name AS category_name, c.color AS category_color FROM transaction_splits s
         LEFT JOIN categories c ON c.id = s.category_id
        WHERE s.transaction_id IN (${chunk.map(() => '?').join(',')}) ORDER BY s.transaction_id, s.sort_order, s.id`,
    ).all(...chunk) as R[];
    for (const r of rows) {
      byId.get(r.transaction_id)!.splits.push({
        id: r.id, categoryId: r.category_id ?? null, categoryName: r.category_name ?? null, categoryColor: r.category_color ?? null,
        amountCents: r.amount_cents, memo: r.memo ?? null, source: r.source,
      });
    }
  }
  return txs;
}
