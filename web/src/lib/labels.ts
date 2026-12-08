// Dutch labels for API enums, plus fixed colour assignments. Pure.
import type {
  AccountType, BankConnection, CategoryKind, ImportFormat, RecurringItem, RuleField, RuleOperator, RuleOrigin,
  SnapshotSource, SyncRunInfo, TxSource,
} from '../../../shared/types.ts';
import { fmtIban } from './format.ts';

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  checking: 'Betaalrekening',
  savings: 'Spaarrekening',
  credit_card: 'Creditcard',
  investment: 'Beleggingen',
  cash: 'Contant',
  loan: 'Lening',
  other: 'Overig',
};

/** Group headings on the accounts page, in display order. */
export const ACCOUNT_GROUPS: Array<{ title: string; types: AccountType[] }> = [
  { title: 'Betaalrekeningen', types: ['checking'] },
  { title: 'Spaarrekeningen', types: ['savings'] },
  { title: 'Creditcards', types: ['credit_card'] },
  { title: 'Beleggingen', types: ['investment'] },
  { title: 'Overig', types: ['cash', 'loan', 'other'] },
];

export const ACCOUNT_TYPE_ORDER: AccountType[] = ['checking', 'savings', 'investment', 'cash', 'other', 'credit_card', 'loan'];

/**
 * Fixed chart colour per account type (colour follows the entity, never its rank).
 * Values are CSS custom properties defined per theme in styles (validated categorical slots).
 */
export const ACCOUNT_TYPE_COLORS: Record<AccountType, string> = {
  checking: 'var(--series-1)',
  savings: 'var(--series-2)',
  investment: 'var(--series-3)',
  cash: 'var(--series-4)',
  other: 'var(--series-5)',
  credit_card: 'var(--series-7)',
  loan: 'var(--series-8)',
};

/** Categorical slots used for per-account series when an account has no colour of its own. */
export const SERIES_VARS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--series-${n})`);

export const IMPORT_FORMAT_LABELS: Record<ImportFormat, string> = {
  rabobank_account_csv: 'Rabobank betaal-/spaarrekening (CSV)',
  rabobank_creditcard_csv: 'Rabobank creditcard (CSV)',
  rabobank_investment_csv: 'Rabobank beleggen (CSV)',
  camt053: 'CAMT.053 (XML)',
};

export const RULE_FIELD_LABELS: Record<RuleField, string> = {
  creditor_id: 'Incassant-ID',
  counterparty_iban: 'IBAN tegenpartij',
  merchant_key: 'Winkel (herkend)',
  counterparty_name: 'Naam tegenpartij',
  description: 'Omschrijving',
  any_text: 'Alle tekst',
};

const COND_OPERATOR_WORDS: Record<RuleOperator, string> = { equals: 'is', contains: 'bevat', starts_with: 'begint met', regex: 'voldoet aan' };

/**
 * A rule condition in words: "IBAN tegenpartij is NL91 ABNA 0417 1643 00 · alleen afschrijvingen".
 * Null when there is no field or value (no identifier to key a rule on).
 */
export function learnedRuleText(
  field: RuleField | null, operator: RuleOperator | null, value: string | null, direction: 'in' | 'out' | null,
): string | null {
  if (!field || !value) return null;
  const shown = field === 'counterparty_iban' && operator !== 'regex' ? fmtIban(value) : value;
  const dir = direction === 'in' ? ' · alleen bijschrijvingen' : direction === 'out' ? ' · alleen afschrijvingen' : '';
  return `${RULE_FIELD_LABELS[field]} ${COND_OPERATOR_WORDS[operator ?? 'equals']} ${shown}${dir}`;
}

export const RULE_OPERATOR_LABELS: Record<RuleOperator, string> = {
  equals: 'is gelijk aan',
  contains: 'bevat',
  starts_with: 'begint met',
  regex: 'voldoet aan regex',
};

export const RULE_ORIGIN_LABELS: Record<RuleOrigin, string> = {
  user: 'Eigen',
  learned: 'Geleerd',
  seed: 'Standaard',
};

export const CATEGORY_KIND_LABELS: Record<CategoryKind, string> = {
  expense: 'Uitgaven',
  income: 'Inkomsten',
  transfer: 'Overboekingen',
};

export const SOURCE_LABELS: Record<TxSource, string> = { csv: 'CSV-import', bank: 'Bankkoppeling', manual: 'Handmatig' };

export const SNAPSHOT_SOURCE_LABELS: Record<SnapshotSource | 'derived', string> = {
  bank: 'Bank',
  csv: 'CSV',
  manual: 'Handmatig',
  computed: 'Berekend',
  derived: 'Uit transacties',
};

export const CADENCE_LABELS: Record<RecurringItem['cadence'], string> = {
  weekly: 'Wekelijks',
  monthly: 'Maandelijks',
  quarterly: 'Per kwartaal',
  yearly: 'Jaarlijks',
};

export const CONNECTION_STATUS_LABELS: Record<BankConnection['status'], string> = {
  pending: 'In afwachting',
  active: 'Actief',
  expired: 'Verlopen',
  revoked: 'Ingetrokken',
  error: 'Fout',
};

export const SYNC_STATUS_LABELS: Record<SyncRunInfo['status'], string> = {
  running: 'Bezig',
  ok: 'Gelukt',
  error: 'Mislukt',
  rate_limited: 'Limiet bereikt',
};

export const SYNC_TRIGGER_LABELS: Record<SyncRunInfo['trigger'], string> = {
  scheduled: 'Automatisch',
  manual: 'Handmatig',
  initial: 'Eerste koppeling',
};

/** Curated colour palette for categories and accounts (reads well on light and dark surfaces). */
export const PALETTE = [
  '#2a78d6', '#0891b2', '#0d9488', '#1baf7a', '#4d7c0f', '#008300',
  '#eda100', '#c2780a', '#eb6834', '#e34948', '#be185d', '#e87ba4',
  '#6250d6', '#9333ea', '#64748b', '#8a8f98',
];
