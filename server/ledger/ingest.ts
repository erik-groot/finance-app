// Ledger ingest: parsed account data (CSV/CAMT import or bank sync) -> accounts, transactions, balance
// snapshots and investment data, in one database transaction.
//
// Deduplication, per account:
//   1. Exact: same external id (or an external id that was merged into an existing row earlier, see below).
//   2. Cross-source: two feeds describing the same booking (Rabobank CSV, CAMT.053, Enable Banking) give one
//      row. Feeds are told apart by the external id's *family* (externalFamily: 'rabo', 'camt', 'cc', 'eb'),
//      so a CAMT file and a CSV export of the same account dedup against each other even though both are
//      source 'csv'. Candidates are booked rows of another family with the same amount, booking date within
//      ±CROSS_SOURCE_DAYS and a compatible counterparty. Assignment is one-to-one and deterministic
//      (server/ledger/dedup.ts), so two identical coffees on one day stay two rows. The existing row is kept
//      and its missing fields are filled in. The merged row's raw_json records the other feed's external id
//      ('_aliases'), so later imports/syncs of that row match exactly and an existing row is never claimed
//      twice by the same feed.
//   3. Pending bank rows: a sync delivers the complete current set. Pending rows that are no longer in it are
//      deleted (booked under another id, or cancelled), the others are refreshed in place, so their ids stay
//      stable. A booked row from any feed supersedes its pending twin. Manual categories (manual splits
//      included) and notes on a removed pending row carry over to its successor: the same amount first, else
//      the same counterparty with another amount (Enable Banking pending ids hash the amount, so a changed
//      amount always arrives under a new id). When a pending row books with another amount, its split lines are
//      rescaled proportionally (docs/SPLITS.md rule 6).
import { createHash } from 'node:crypto';
import type { ImportFormat } from '../../shared/types.ts';
import { addDays, daysBetween, isValidDate } from '../../shared/dates.ts';
import type { AccountRef, IngestOptions, IngestResult, NormalizedTx, ParsedAccountData } from '../contracts.ts';
import { all, get, run, transaction, type Db, type SqlParam } from '../db/db.ts';
import { normalizeMerchant, type MerchantResult } from '../categorize/normalize.ts';
import { categorizeTransactions } from '../categorize/rules.ts';
import { applyTrades, upsertPosition } from '../investments/positions.ts';
import { defaultOnBudget } from './accounts.ts';
import { assignPairs, partyCompat, type Candidate, type Party } from './dedup.ts';
import { carrySplitTo, dropSplitLines, loadSplitLines, rescaleSplits, type SplitLine } from './splits.ts';
import { detectTransfers } from './transfers.ts';

export const CROSS_SOURCE_DAYS = 2;
/** A booked row may be dated up to 2 days before or 7 days after its pending twin. */
const PENDING_BOOKED_BEFORE_DAYS = 2;
const PENDING_BOOKED_AFTER_DAYS = 7;
/** A removed pending row's manual work may move to a successor of up to 4 times (or a quarter of) its amount. */
const PENDING_AMOUNT_FACTOR = 4;

type Source = IngestOptions['source'];

// ---------- import records ----------

/** Create the `imports` row for an uploaded file; returns its id. */
export function createImportRecord(db: Db, filename: string, format: ImportFormat): number {
  return run(db, 'INSERT INTO imports (filename, format) VALUES (?, ?)', filename, format).lastInsertRowid;
}

/** Store the outcome of an import (counts and Dutch warnings, de-duplicated). */
export function finishImportRecord(db: Db, id: number, result: IngestResult, warnings: string[]): void {
  const all = [...new Set([...(result.warnings ?? []), ...warnings])];
  run(
    db,
    'UPDATE imports SET rows_total = ?, rows_new = ?, rows_duplicate = ?, warnings_json = ? WHERE id = ?',
    result.rowsNew + result.rowsDuplicate, result.rowsNew, result.rowsDuplicate, JSON.stringify(all), id,
  );
}

// ---------- accounts ----------

export function normalizeIban(s: string | null | undefined): string | null {
  const v = (s ?? '').replace(/\s+/g, '').toUpperCase();
  return v || null;
}

const DEFAULT_NAMES: Record<string, string> = {
  checking: 'Rabo Betaalrekening',
  savings: 'Rabo Spaarrekening',
  credit_card: 'Rabo Creditcard',
  investment: 'Rabo Beleggen',
  cash: 'Contant',
  loan: 'Lening',
  other: 'Rekening',
};

function defaultName(ref: AccountRef, key: string): string {
  const base = DEFAULT_NAMES[ref.type] ?? 'Rekening';
  const iban = ref.kind === 'iban' ? key : ref.kind === 'eb' ? normalizeIban(ref.iban) : null;
  if (iban) return `${base} ...${iban.slice(-4)}`;
  if (ref.kind === 'card' || ref.kind === 'portfolio') return `${base} ...${key.slice(-4)}`;
  return base;
}

/**
 * Find the account for a ref, or create it. 'iban' -> accounts.iban, 'card' -> card_last4, 'portfolio' ->
 * portfolio_number, 'eb' -> eb_identification_hash and then the IBAN (storing the hash on a match).
 */
export function resolveAccount(db: Db, ref: AccountRef, opts: Pick<IngestOptions, 'connectionId'> = {}): { id: number; name: string; created: boolean } {
  const key = ref.kind === 'iban' ? (normalizeIban(ref.key) ?? '') : String(ref.key ?? '').trim();
  if (!key) throw new Error(`Account reference without key (${ref.kind})`);
  let row: { id: number; name: string } | undefined;
  switch (ref.kind) {
    case 'iban':
      row = get(db, 'SELECT id, name FROM accounts WHERE iban = ?', key);
      break;
    case 'card':
      row = get(db, 'SELECT id, name FROM accounts WHERE card_last4 = ?', key);
      break;
    case 'portfolio':
      row = get(db, 'SELECT id, name FROM accounts WHERE portfolio_number = ?', key);
      break;
    case 'eb': {
      row = get(db, 'SELECT id, name FROM accounts WHERE eb_identification_hash = ?', key);
      const iban = normalizeIban(ref.iban);
      if (!row && iban) {
        row = get(db, 'SELECT id, name FROM accounts WHERE iban = ?', iban);
        if (row) run(db, 'UPDATE accounts SET eb_identification_hash = ?, updated_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id = ?', key, row.id);
      }
      break;
    }
  }
  if (row) {
    if (opts.connectionId != null && ref.kind === 'eb') {
      run(db, 'UPDATE accounts SET eb_connection_id = ? WHERE id = ? AND eb_connection_id IS NOT ?', opts.connectionId, row.id, opts.connectionId);
    }
    return { id: row.id, name: row.name, created: false };
  }

  const name = ref.name?.trim() || defaultName(ref, key);
  const id = run(
    db,
    `INSERT INTO accounts (name, type, institution, iban, card_last4, portfolio_number, currency, eb_identification_hash, eb_connection_id, on_budget)
     VALUES (?, ?, 'Rabobank', ?, ?, ?, ?, ?, ?, ?)`,
    name,
    ref.type,
    ref.kind === 'iban' ? key : ref.kind === 'eb' ? normalizeIban(ref.iban) : null, // a card's ref.iban is its funding account
    ref.kind === 'card' ? key : null,
    ref.kind === 'portfolio' ? key : null,
    (ref.currency || 'EUR').toUpperCase(),
    ref.kind === 'eb' ? key : null,
    ref.kind === 'eb' ? (opts.connectionId ?? null) : null,
    defaultOnBudget(ref.type),
  ).lastInsertRowid;
  return { id, name, created: true };
}

// ---------- rows ----------

interface Incoming {
  index: number;
  tx: NormalizedTx;
  ext: string;
  family: string;
  status: 'booked' | 'pending';
  cpIban: string | null;
  merchant: MerchantResult;
}

/** External id prefixes of the importers and the bank mapper, grouped per feed. */
const FAMILY_BY_PREFIX: Record<string, string> = {
  rabo: 'rabo', raboh: 'raboh',               // Rabobank account CSV (Volgnr / content hash)
  camt: 'camt', camth: 'camt', camtp: 'camt', // CAMT.053
  cc: 'cc', cch: 'cc',                       // Rabobank credit card CSV
  eb: 'eb', ebh: 'eb', ebp: 'eb',            // Enable Banking
};

/**
 * The feed an external id belongs to. Ids of one feed are stable, so rows of the same family are only
 * ever matched exactly; cross-feed matching is for rows of different families. Unknown prefixes are scoped
 * to the source, and ids without a prefix count as one family per source.
 */
export function externalFamily(externalId: string | null | undefined, source: string): string {
  const id = externalId ?? '';
  const i = id.indexOf(':');
  if (i <= 0) return `src:${source}`;
  const prefix = id.slice(0, i);
  if (prefix === 'gen') {
    const rest = id.slice(i + 1);
    const j = rest.indexOf(':');
    return `gen:${j < 0 ? rest : rest.slice(0, j)}`;
  }
  return FAMILY_BY_PREFIX[prefix] ?? `${source}/${prefix}`;
}

interface ExistingRow {
  id: number;
  external_id: string | null;
  source: string;
  status: string;
  booking_date: string;
  amount_cents: number;
  value_date: string | null;
  description: string;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  creditor_id: string | null;
  mandate_ref: string | null;
  payment_ref: string | null;
  bank_code: string | null;
  balance_after_cents: number | null;
  sequence: number | null;
  original_amount_cents: number | null;
  original_currency: string | null;
  fx_rate: number | null;
  merchant_key: string | null;
  payee: string | null;
  category_source: string;
  raw_json: string | null;
}

const EXISTING_COLUMNS = `id, external_id, source, status, booking_date, amount_cents, value_date, description, counterparty_name,
  counterparty_iban, creditor_id, mandate_ref, payment_ref, bank_code, balance_after_cents, sequence, original_amount_cents,
  original_currency, fx_rate, merchant_key, payee, category_source, raw_json`;

interface PendingRow {
  id: number;
  booking_date: string;
  amount_cents: number;
  counterparty_iban: string | null;
  merchant_key: string | null;
  category_id: number | null;
  category_source: string;
  is_transfer: number;
  is_split: number;
  notes: string | null;
  /** Manual split lines, captured before the row is deleted (deleting cascades to transaction_splits). */
  splitLines?: SplitLine[];
}

const PENDING_COLUMNS = 'id, booking_date, amount_cents, counterparty_iban, merchant_key, category_id, category_source, is_transfer, is_split, notes';

/** A row of this batch that now exists in the database (inserted or merged into). */
interface Landed {
  id: number;
  date: string;
  amount: number;
  status: 'booked' | 'pending';
  party: Party;
}

interface MergedRaw {
  _merged: true;
  _aliases: Array<{ source: string; externalId: string }>;
  primary: unknown;
  others: unknown[];
}

const MERGED_PREFIX = '{"_merged":true';

function str(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}

function rawJson(raw: unknown): string | null {
  if (raw === undefined) return null;
  try {
    return JSON.stringify(raw);
  } catch {
    return null;
  }
}

function parseRaw(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}

/** raw_json of a row after another source's row was merged into it. */
function mergeRawJson(existing: string | null, source: Source, externalId: string, raw: unknown): string {
  const prev = parseRaw(existing);
  const merged: MergedRaw = existing?.startsWith(MERGED_PREFIX) && prev && typeof prev === 'object'
    ? (prev as MergedRaw)
    : { _merged: true, _aliases: [], primary: prev, others: [] };
  if (!merged._aliases.some((a) => a.externalId === externalId)) {
    merged._aliases.push({ source, externalId });
    merged.others.push(raw ?? null);
  }
  // Key order matters: '_merged' first, so merged rows can be found with a prefix LIKE.
  return JSON.stringify({ _merged: true, _aliases: merged._aliases, primary: merged.primary, others: merged.others });
}

function partyOfIncoming(v: Incoming): Party {
  return { iban: v.cpIban, merchantKey: v.merchant.merchantKey };
}

function partyOfRow(r: { counterparty_iban: string | null; merchant_key: string | null }): Party {
  return { iban: r.counterparty_iban, merchantKey: r.merchant_key };
}

/** Columns filled from a merged/duplicate source row when the existing row lacks them. */
const FILLABLE: Array<[keyof ExistingRow, (v: Incoming) => SqlParam]> = [
  ['value_date', (v) => (isValidDate(v.tx.valueDate) ? v.tx.valueDate! : null)],
  ['counterparty_name', (v) => str(v.tx.counterpartyName)],
  ['counterparty_iban', (v) => v.cpIban],
  ['creditor_id', (v) => str(v.tx.creditorId)],
  ['mandate_ref', (v) => str(v.tx.mandateRef)],
  ['payment_ref', (v) => str(v.tx.paymentRef)],
  ['bank_code', (v) => str(v.tx.bankCode)],
  ['balance_after_cents', (v) => int(v.tx.balanceAfterCents)],
  ['sequence', (v) => int(v.tx.sequence)],
  ['original_amount_cents', (v) => int(v.tx.originalAmountCents)],
  ['original_currency', (v) => str(v.tx.originalCurrency)],
  ['fx_rate', (v) => num(v.tx.fxRate)],
];

/** Per-account ingest state shared by the helpers below. */
interface AccountRun {
  db: Db;
  accountId: number;
  source: Source;
  importId: number | null;
  /** Rows to (re)categorise after the batch. */
  categorize: Set<number>;
  /** False when a bank fetch was partial: pending rows not in the batch are kept. */
  pendingComplete: boolean;
}

function insertRow(st: AccountRun, v: Incoming): number {
  const t = v.tx;
  return run(
    st.db,
    `INSERT INTO transactions (account_id, external_id, source, status, booking_date, value_date, amount_cents, currency,
       original_amount_cents, original_currency, fx_rate, description, counterparty_name, counterparty_iban, creditor_id,
       mandate_ref, payment_ref, bank_code, merchant_key, payee, balance_after_cents, sequence, import_id, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    st.accountId, v.ext, st.source, v.status, t.bookingDate, isValidDate(t.valueDate) ? t.valueDate! : null, t.amountCents,
    (str(t.currency) ?? 'EUR').toUpperCase(), int(t.originalAmountCents), str(t.originalCurrency), num(t.fxRate),
    (t.description ?? '').trim(), str(t.counterpartyName), v.cpIban, str(t.creditorId), str(t.mandateRef), str(t.paymentRef),
    str(t.bankCode), v.merchant.merchantKey, v.merchant.payee || null, int(t.balanceAfterCents), int(t.sequence),
    st.importId, rawJson(t.raw),
  ).lastInsertRowid;
}

/**
 * Fill the existing row's empty fields from `v`. With `alias`, also record v's external id + raw data
 * (cross-source merge). Recomputes merchant_key/payee when the row had no merchant and now has data for one.
 */
function fillMissing(st: AccountRun, row: ExistingRow, v: Incoming, alias: boolean): void {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  const merged: Record<string, unknown> = { ...row };
  for (const [col, pick] of FILLABLE) {
    if (row[col] !== null && row[col] !== undefined) continue;
    const val = pick(v);
    if (val === null) continue;
    sets.push(`${col} = ?`);
    params.push(val);
    merged[col] = val;
  }
  const desc = (v.tx.description ?? '').trim();
  if (!row.description && desc) {
    sets.push('description = ?');
    params.push(desc);
    merged.description = desc;
  }
  if (!row.merchant_key && (merged.counterparty_name !== row.counterparty_name || merged.description !== row.description)) {
    const before = normalizeMerchant({ description: row.description, counterpartyName: row.counterparty_name, bankCode: row.bank_code });
    const after = normalizeMerchant({
      description: String(merged.description ?? ''), counterpartyName: merged.counterparty_name as string | null, bankCode: merged.bank_code as string | null,
    });
    if (after.merchantKey) {
      sets.push('merchant_key = ?');
      params.push(after.merchantKey);
      // Keep a payee the user edited; replace the old automatic one.
      if (!row.payee || row.payee === before.payee) {
        sets.push('payee = ?');
        params.push(after.payee);
      }
      if (row.category_source !== 'manual') st.categorize.add(row.id);
    }
  }
  // A newly known identifier (incassant id, IBAN, name) can make a stronger rule match.
  const ruleInputs = ['creditor_id = ?', 'counterparty_iban = ?', 'counterparty_name = ?', 'description = ?'];
  if (row.category_source !== 'manual' && sets.some((s) => ruleInputs.includes(s))) st.categorize.add(row.id);
  if (alias) {
    sets.push('raw_json = ?');
    params.push(mergeRawJson(row.raw_json, st.source, v.ext, v.tx.raw));
  }
  if (sets.length === 0) return;
  run(st.db, `UPDATE transactions SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`, ...params, row.id);
}

/**
 * The stored row is pending and the feed sent it again under the same external id: take over the new data
 * (pending data is volatile, e.g. a card pre-authorisation amount) and the new status (booked = promotion).
 * The id, category and notes stay; a payee the user edited is kept.
 */
function refreshPending(st: AccountRun, row: ExistingRow, v: Incoming): void {
  const t = v.tx;
  run(
    st.db,
    `UPDATE transactions SET status = ?, booking_date = ?, value_date = ?, amount_cents = ?, currency = ?,
       original_amount_cents = ?, original_currency = ?, fx_rate = ?, description = ?, counterparty_name = ?,
       counterparty_iban = ?, creditor_id = ?, mandate_ref = ?, payment_ref = ?, bank_code = ?, balance_after_cents = ?,
       sequence = ?, merchant_key = ?, payee = CASE WHEN payee IS NULL OR payee = ? THEN ? ELSE payee END, raw_json = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`,
    v.status, t.bookingDate, isValidDate(t.valueDate) ? t.valueDate! : null, t.amountCents, (str(t.currency) ?? 'EUR').toUpperCase(),
    int(t.originalAmountCents), str(t.originalCurrency), num(t.fxRate), (t.description ?? '').trim(), str(t.counterpartyName), v.cpIban,
    str(t.creditorId), str(t.mandateRef), str(t.paymentRef), str(t.bankCode), int(t.balanceAfterCents), int(t.sequence),
    v.merchant.merchantKey, normalizeMerchant({ description: row.description, counterpartyName: row.counterparty_name, bankCode: row.bank_code }).payee,
    v.merchant.payee || null, rawJson(t.raw), row.id,
  );
  // Rule 6: a split follows the new amount (manual and rule splits; rule splits are then recomputed below).
  if (row.amount_cents !== t.amountCents) rescaleSplits(st.db, row.id, t.amountCents);
  if (row.category_source !== 'manual') st.categorize.add(row.id);
}

function loadByExternalIds(db: Db, accountId: number, ids: string[]): Map<string, ExistingRow> {
  const out = new Map<string, ExistingRow>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const r of all<ExistingRow>(
      db,
      `SELECT ${EXISTING_COLUMNS} FROM transactions WHERE account_id = ? AND external_id IN (${chunk.map(() => '?').join(',')})`,
      accountId, ...chunk,
    )) out.set(r.external_id!, r);
  }
  return out;
}

interface Aliases {
  /** External id merged into an existing row -> that row's id. */
  byExternal: Map<string, number>;
  /** Merged row id -> every feed family it already contains (its own and the merged ones). */
  families: Map<number, Set<string>>;
}

/** External ids merged into existing rows of this account, and which feeds each merged row already contains. */
function loadAliases(db: Db, accountId: number): Aliases {
  const byExternal = new Map<string, number>();
  const families = new Map<number, Set<string>>();
  const rows = all<{ id: number; source: string; external_id: string | null; aliases: string | null }>(
    db,
    `SELECT id, source, external_id, json_extract(raw_json, '$._aliases') AS aliases FROM transactions
     WHERE account_id = ? AND raw_json LIKE '${MERGED_PREFIX}%'`,
    accountId,
  );
  for (const r of rows) {
    let list: Array<{ source?: string; externalId?: string }> = [];
    try { list = r.aliases ? JSON.parse(r.aliases) : []; } catch { /* malformed: ignore */ }
    const set = new Set<string>([externalFamily(r.external_id, r.source)]);
    for (const a of list) {
      if (!a.externalId) continue;
      byExternal.set(a.externalId, r.id);
      set.add(externalFamily(a.externalId, a.source ?? r.source));
    }
    families.set(r.id, set);
  }
  return { byExternal, families };
}

/** Feed families an existing row already represents. */
function familiesOf(aliases: Aliases, row: ExistingRow): Set<string> {
  return aliases.families.get(row.id) ?? new Set([externalFamily(row.external_id, row.source)]);
}

function loadRowsById(db: Db, ids: number[]): Map<number, ExistingRow> {
  const out = new Map<number, ExistingRow>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const r of all<ExistingRow>(db, `SELECT ${EXISTING_COLUMNS} FROM transactions WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk)) {
      out.set(r.id, r);
    }
  }
  return out;
}

/** Carry a replaced pending row's manual category (or manual split) and notes over to its successor. */
function carryOver(db: Db, from: PendingRow, toId: number): void {
  if (from.category_source === 'manual' && from.is_split) {
    carrySplitTo(db, from.splitLines ?? loadSplitLines(db, from.id), toId);
  } else if (from.category_source === 'manual') {
    const changed = run(
      db,
      `UPDATE transactions SET category_id = ?, category_source = 'manual', rule_id = NULL, is_transfer = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND category_source != 'manual'`,
      from.category_id, from.is_transfer ? 1 : 0, toId,
    ).changes;
    // A rule split on the successor gives way to the manual category.
    if (changed > 0) dropSplitLines(db, toId);
  }
  if (from.notes) run(db, 'UPDATE transactions SET notes = COALESCE(notes, ?) WHERE id = ?', from.notes, toId);
}

/**
 * Same sign, and neither amount more than PENDING_AMOUNT_FACTOR times the other: a pending amount that changed
 * (a card pre-authorisation that books for the real amount, a tip, an exchange rate) but is still the same payment.
 */
function amountsClose(a: number, b: number): boolean {
  if (a === 0 || b === 0 || Math.sign(a) !== Math.sign(b)) return false;
  const x = Math.abs(a);
  const y = Math.abs(b);
  return Math.max(x, y) <= PENDING_AMOUNT_FACTOR * Math.min(x, y);
}

/**
 * Pair replaced/superseded pending rows with landed rows, booked date within the pending window. Exact: the same
 * amount, best counterparty first. Tolerant (only for removed pending rows, step 6): another amount is allowed
 * (amountsClose) but the counterparty must be the same (same IBAN or merchant), closest amount first.
 */
function pairPending(pending: PendingRow[], landed: Landed[], tolerant = false): Map<number, Candidate<PendingRow>> {
  const cands: Array<Candidate<PendingRow>> = [];
  landed.forEach((l, i) => {
    for (const p of pending) {
      if (tolerant ? !amountsClose(p.amount_cents, l.amount) : p.amount_cents !== l.amount) continue;
      const d = daysBetween(p.booking_date, l.date);
      if (d < -PENDING_BOOKED_BEFORE_DAYS || d > PENDING_BOOKED_AFTER_DAYS) continue;
      const compat = partyCompat(l.party, partyOfRow(p));
      if (tolerant && compat !== 2) continue;
      cands.push({ incoming: i, existing: p, existingId: p.id, compat, delta: Math.abs(p.amount_cents - l.amount), days: Math.abs(d) });
    }
  });
  return assignPairs(cands);
}

function generatedExternalId(source: Source, tx: NormalizedTx, counts: Map<string, number>): string {
  const digest = createHash('sha256')
    .update(`${tx.bookingDate}|${tx.amountCents}|${tx.description ?? ''}|${tx.counterpartyName ?? ''}|${tx.counterpartyIban ?? ''}`)
    .digest('hex')
    .slice(0, 16);
  const base = `gen:${source}:${digest}`;
  const n = (counts.get(base) ?? 0) + 1;
  counts.set(base, n);
  return `${base}#${n}`;
}

// ---------- per account ----------

function chunked<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function ingestTransactions(st: AccountRun, txs: NormalizedTx[], warnings: string[]): { rowsNew: number; rowsDuplicate: number } {
  const { db, accountId, source } = st;
  let rowsNew = 0;
  let rowsDuplicate = 0;

  // 1. Validate and normalise.
  const incoming: Incoming[] = [];
  const seen = new Set<string>();
  const genCounts = new Map<string, number>();
  let invalid = 0;
  for (const tx of txs) {
    if (!tx || !isValidDate(tx.bookingDate) || !Number.isSafeInteger(tx.amountCents)) {
      invalid++;
      continue;
    }
    const ext = str(tx.externalId) ?? generatedExternalId(source, tx, genCounts);
    if (seen.has(ext)) {
      rowsDuplicate++;
      continue;
    }
    seen.add(ext);
    incoming.push({
      index: incoming.length,
      tx,
      ext,
      family: externalFamily(ext, source),
      status: tx.status === 'pending' ? 'pending' : 'booked',
      cpIban: normalizeIban(tx.counterpartyIban),
      merchant: normalizeMerchant({ description: tx.description ?? '', counterpartyName: tx.counterpartyName, bankCode: tx.bankCode }),
    });
  }
  if (invalid > 0) warnings.push(`${invalid} transactie(s) overgeslagen vanwege een ongeldige datum of een ongeldig bedrag.`);

  // 2. A bank sync delivers the complete current set of pending rows. Earlier pending rows that are not in it
  //    any more were booked under another id or cancelled: remove them. The rest is refreshed in step 3.
  let replacedPending: PendingRow[] = [];
  if (source === 'bank' && st.pendingComplete) {
    const old = all<PendingRow & { external_id: string | null }>(
      db,
      `SELECT ${PENDING_COLUMNS}, external_id FROM transactions WHERE account_id = ? AND status = 'pending' AND source = 'bank'`,
      accountId,
    );
    const gone = old.filter((p) => p.external_id === null || !seen.has(p.external_id));
    for (const p of gone) if (p.is_split && p.category_source === 'manual') p.splitLines = loadSplitLines(db, p.id);
    for (const chunk of chunked(gone.map((p) => p.id))) {
      run(db, `DELETE FROM transactions WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
    }
    replacedPending = gone.filter((p) => p.category_source === 'manual' || p.notes);
  }

  // 3. Exact matches: own external id, or one merged into an existing row before.
  const byExt = loadByExternalIds(db, accountId, incoming.map((v) => v.ext));
  const aliases = loadAliases(db, accountId);
  const aliasRows = loadRowsById(db, incoming.map((v) => aliases.byExternal.get(v.ext)).filter((id): id is number => id !== undefined));
  const landed: Landed[] = [];
  /** Rows written by this batch (inserted, merged into, refreshed): never superseded as a pending twin below. */
  const touched = new Set<number>();
  const rest: Incoming[] = [];
  for (const v of incoming) {
    const aliasId = aliases.byExternal.get(v.ext);
    let hit = byExt.get(v.ext) ?? (aliasId !== undefined ? aliasRows.get(aliasId) : undefined);
    if (hit && hit.status === 'booked' && v.status === 'booked' && hit.amount_cents !== v.tx.amountCents) {
      // Same id, different booking (an unstable id from the source): never absorb it silently.
      v.ext = `${v.ext}~${v.tx.bookingDate}:${v.tx.amountCents}`;
      v.tx = { ...v.tx, externalId: v.ext };
      warnings.push(`Een transactie van ${v.tx.bookingDate} had dezelfde referentie als een eerder geïmporteerde transactie met een ander bedrag; beide zijn bewaard.`);
      hit = loadByExternalIds(db, accountId, [v.ext]).get(v.ext);
    }
    if (!hit) {
      rest.push(v);
      continue;
    }
    rowsDuplicate++;
    touched.add(hit.id);
    if (hit.status === 'pending') {
      refreshPending(st, hit, v);
      if (v.status === 'booked') landed.push({ id: hit.id, date: v.tx.bookingDate, amount: v.tx.amountCents, status: 'booked', party: partyOfIncoming(v) });
    } else {
      fillMissing(st, hit, v, false);
    }
  }

  // 4. Cross-feed: booked rows of another feed for the same booking.
  const claimed = new Set<number>(); // existing rows matched in this batch
  const insertNew = (v: Incoming) => {
    const id = insertRow(st, v);
    st.categorize.add(id);
    touched.add(id);
    rowsNew++;
    landed.push({ id, date: v.tx.bookingDate, amount: v.tx.amountCents, status: v.status, party: partyOfIncoming(v) });
  };
  /** Booked, non-manual rows dated within [from, to], indexed by amount. */
  const bookedByAmount = (from: string, to: string): Map<number, ExistingRow[]> => {
    const map = new Map<number, ExistingRow[]>();
    for (const e of all<ExistingRow>(
      db,
      `SELECT ${EXISTING_COLUMNS} FROM transactions
       WHERE account_id = ? AND status = 'booked' AND source != 'manual' AND booking_date BETWEEN ? AND ?
       ORDER BY id`,
      accountId, from, to,
    )) {
      const list = map.get(e.amount_cents);
      if (list) list.push(e);
      else map.set(e.amount_cents, [e]);
    }
    return map;
  };
  /** Candidate pairs (incoming row, existing row of another feed) with the date offset in [minDays, maxDays]. */
  const candidatesFor = (rows: Incoming[], minDays: number, maxDays: number): Array<Candidate<ExistingRow>> => {
    if (rows.length === 0) return [];
    const dates = rows.map((v) => v.tx.bookingDate).sort();
    // The existing row's date minus the incoming row's date must lie in [minDays, maxDays].
    const existing = bookedByAmount(addDays(dates[0], minDays), addDays(dates[dates.length - 1], maxDays));
    const cands: Array<Candidate<ExistingRow>> = [];
    for (const v of rows) {
      for (const e of existing.get(v.tx.amountCents) ?? []) {
        if (claimed.has(e.id) || familiesOf(aliases, e).has(v.family)) continue;
        const d = daysBetween(v.tx.bookingDate, e.booking_date);
        if (d < minDays || d > maxDays) continue;
        cands.push({ incoming: v.index, existing: e, existingId: e.id, compat: partyCompat(partyOfIncoming(v), partyOfRow(e)), days: Math.abs(d) });
      }
    }
    return cands;
  };

  const booked = rest.filter((v) => v.status === 'booked');
  const bookedPairs = assignPairs(candidatesFor(booked, -CROSS_SOURCE_DAYS, CROSS_SOURCE_DAYS));
  for (const v of booked) {
    const p = bookedPairs.get(v.index);
    if (!p) {
      insertNew(v);
      continue;
    }
    claimed.add(p.existingId);
    touched.add(p.existingId);
    fillMissing(st, p.existing, v, true);
    rowsDuplicate++;
    landed.push({ id: p.existingId, date: p.existing.booking_date, amount: v.tx.amountCents, status: 'booked', party: partyOfIncoming(v) });
  }

  // Pending rows: skip the ones another feed already has booked (and that no booked row of this feed claimed).
  // The booked row may be dated up to 2 days before and 7 days after the pending one.
  const pending = rest.filter((v) => v.status === 'pending');
  const pendingPairs = assignPairs(candidatesFor(pending, -PENDING_BOOKED_BEFORE_DAYS, PENDING_BOOKED_AFTER_DAYS));
  for (const v of pending) {
    if (pendingPairs.has(v.index)) rowsDuplicate++;
    else insertNew(v);
  }

  // 5. Booked rows supersede pending twins left by an earlier import or sync (e.g. a bank pending row when the
  //    CSV with the booked row is imported before the next sync).
  const bookedLanded = landed.filter((l) => l.status === 'booked');
  /** Landed rows that already took over a pending twin's work in step 5. */
  const successors = new Set<number>();
  if (bookedLanded.length > 0) {
    const twins = all<PendingRow>(db, `SELECT ${PENDING_COLUMNS} FROM transactions WHERE account_id = ? AND status = 'pending' ORDER BY id`, accountId)
      .filter((p) => !touched.has(p.id));
    if (twins.length > 0) {
      for (const [i, p] of pairPending(twins, bookedLanded)) {
        carryOver(db, p.existing, bookedLanded[i].id);
        successors.add(bookedLanded[i].id);
        run(db, 'DELETE FROM transactions WHERE id = ?', p.existing.id);
      }
    }
  }

  // 6. Manual work on removed pending rows moves to their successors. First the same amount; then, for the rest,
  //    the same counterparty with another amount: a bank sends a pending row whose amount changed (a card
  //    pre-authorisation that books for the real amount, a re-quoted pending amount) under a new id, because
  //    Enable Banking pending ids are a hash that includes the amount. carryOver rescales a split (rule 6).
  //    Step 5's pending twins are left alone here: they were not removed from the feed, so loosening the amount
  //    there could let one purchase replace another pending row.
  if (replacedPending.length > 0 && landed.length > 0) {
    const exact = pairPending(replacedPending, landed);
    for (const [i, p] of exact) carryOver(db, p.existing, landed[i].id);
    const pairedPending = new Set([...exact.values()].map((c) => c.existingId));
    const restPending = replacedPending.filter((p) => !pairedPending.has(p.id));
    const restLanded = landed.filter((l, i) => !exact.has(i) && !successors.has(l.id));
    if (restPending.length > 0 && restLanded.length > 0) {
      for (const [i, p] of pairPending(restPending, restLanded, true)) carryOver(db, p.existing, restLanded[i].id);
    }
  }

  return { rowsNew, rowsDuplicate };
}

function upsertSnapshot(db: Db, accountId: number, date: string, cents: number, source: 'csv' | 'bank'): void {
  run(
    db,
    `INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, date, source) DO UPDATE SET balance_cents = excluded.balance_cents`,
    accountId, date, cents, source,
  );
}

function ingestPositions(db: Db, accountId: number, data: ParsedAccountData, warnings: string[]): { rowsNew: number; rowsDuplicate: number } {
  let rowsNew = 0;
  let rowsDuplicate = 0;
  const positions = data.positions ?? [];
  for (const p of positions) {
    const isin = (p.isin ?? '').trim().toUpperCase();
    const before = get<{ quantity: number; as_of: string }>(
      db,
      'SELECT p.quantity, p.as_of FROM positions p JOIN securities s ON s.id = p.security_id WHERE p.account_id = ? AND s.isin = ?',
      accountId, isin,
    );
    try {
      upsertPosition(db, { accountId, isin, name: p.name ?? null, quantity: p.quantity, asOf: p.date, source: 'csv' });
    } catch (err) {
      warnings.push(`Positie ${isin || '(zonder ISIN)'} overgeslagen: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (before && before.quantity === p.quantity && before.as_of === p.date) rowsDuplicate++;
    else rowsNew++;
  }

  // A holdings file is the complete portfolio on its date: CSV positions missing from it were sold.
  const listed = new Set(positions.map((p) => (p.isin ?? '').trim().toUpperCase()).filter((i) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(i)));
  const fileDate = positions.map((p) => p.date).filter(isValidDate).sort().at(-1);
  if (listed.size > 0 && fileDate) {
    const others = all<{ id: number; isin: string; source: string; quantity: number }>(
      db,
      `SELECT p.id, s.isin, p.source, p.quantity FROM positions p JOIN securities s ON s.id = p.security_id
       WHERE p.account_id = ? AND p.as_of <= ? AND p.quantity != 0`,
      accountId, fileDate,
    ).filter((o) => !listed.has(o.isin.toUpperCase()));
    let zeroed = 0;
    for (const o of others) {
      if (o.source === 'csv') {
        run(db, 'UPDATE positions SET quantity = 0, as_of = ? WHERE id = ?', fileDate, o.id);
        zeroed++;
      } else {
        warnings.push(`Positie ${o.isin} staat niet in het overzicht van ${fileDate} maar is handmatig ingevoerd; controleer of deze nog klopt.`);
      }
    }
    if (zeroed > 0) warnings.push(`${zeroed} positie(s) staan niet meer in het overzicht en zijn op 0 gezet.`);
  }

  // Stated position values become a 'csv' snapshot per date, but only when every position of that date has
  // a value (a partial sum would understate the portfolio) and the file has no balance for that date.
  const byDate = new Map<string, { sum: number; complete: boolean }>();
  for (const p of positions) {
    if (!isValidDate(p.date)) continue;
    const e = byDate.get(p.date) ?? { sum: 0, complete: true };
    if (typeof p.valueCents === 'number' && Number.isSafeInteger(p.valueCents)) e.sum += p.valueCents;
    else e.complete = false;
    byDate.set(p.date, e);
  }
  const stated = new Set(data.balances.map((b) => b.date));
  for (const [date, e] of byDate) if (e.complete && !stated.has(date)) upsertSnapshot(db, accountId, date, e.sum, 'csv');
  return { rowsNew, rowsDuplicate };
}

// ---------- main ----------

/**
 * Store parsed account data. Atomic: either everything is stored or nothing. Afterwards own-account
 * transfers are detected for the affected accounts and the new rows are categorised.
 */
export function ingest(db: Db, data: ParsedAccountData[], opts: IngestOptions): IngestResult {
  return transaction(db, () => {
    const result: IngestResult = { accounts: [], rowsNew: 0, rowsDuplicate: 0, warnings: [] };
    const byAccount = new Map<number, IngestResult['accounts'][number]>();
    const categorize = new Set<number>();
    const importId = opts.importId ?? null;

    for (const d of data) {
      const acc = resolveAccount(db, d.ref, opts);
      const st: AccountRun = { db, accountId: acc.id, source: opts.source, importId, categorize, pendingComplete: d.pendingComplete !== false };
      const tx = ingestTransactions(st, d.transactions ?? [], result.warnings);
      let rowsNew = tx.rowsNew;
      let rowsDuplicate = tx.rowsDuplicate;

      for (const b of d.balances ?? []) {
        if (!isValidDate(b.date) || !Number.isSafeInteger(b.balanceCents)) continue;
        upsertSnapshot(db, acc.id, b.date, b.balanceCents, opts.source);
      }
      if (d.trades && d.trades.length > 0) {
        const r = applyTrades(db, acc.id, d.trades, importId);
        rowsNew += r.inserted;
        rowsDuplicate += r.duplicates;
      }
      if (d.positions && d.positions.length > 0) {
        const r = ingestPositions(db, acc.id, d, result.warnings);
        rowsNew += r.rowsNew;
        rowsDuplicate += r.rowsDuplicate;
      }

      const entry = byAccount.get(acc.id);
      if (entry) {
        entry.rowsNew += rowsNew;
        entry.rowsDuplicate += rowsDuplicate;
        entry.created ||= acc.created;
      } else {
        const e = { accountId: acc.id, name: acc.name, created: acc.created, rowsNew, rowsDuplicate };
        byAccount.set(acc.id, e);
        result.accounts.push(e);
      }
      result.rowsNew += rowsNew;
      result.rowsDuplicate += rowsDuplicate;
    }

    if (importId !== null) {
      run(db, 'UPDATE imports SET rows_total = ?, rows_new = ?, rows_duplicate = ? WHERE id = ?',
        result.rowsNew + result.rowsDuplicate, result.rowsNew, result.rowsDuplicate, importId);
    }

    const affected = [...byAccount.keys()];
    if (affected.length > 0) detectTransfers(db, affected);
    // Deleted (superseded) rows simply drop out of the categorise query.
    if (categorize.size > 0) categorizeTransactions(db, [...categorize]);
    result.warnings = [...new Set(result.warnings)];
    return result;
  });
}
