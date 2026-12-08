// Accounts CRUD, account summaries (balance + freshness) and balance snapshots.
import type { Account, AccountInput, AccountSummary, AccountType, BalanceSnapshot, SnapshotInput } from '../../shared/types.ts';
import { daysBetween, isValidDate } from '../../shared/dates.ts';
import { all, get, nowIso, run, type Db, type SqlParam } from '../db/db.ts';
import { ACCOUNT_COLUMNS, rowToAccount, rowToSnapshot } from '../db/mappers.ts';
import { HttpError } from '../http/router.ts';
import { balanceOn, SNAPSHOT_PRIORITY_SQL } from './balances.ts';
import { readSettings } from './settings.ts';

export const ACCOUNT_TYPES: readonly AccountType[] = ['checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other'];

const TYPE_RANK_SQL = `CASE a.type WHEN 'checking' THEN 0 WHEN 'savings' THEN 1 WHEN 'credit_card' THEN 2 WHEN 'investment' THEN 3
  WHEN 'cash' THEN 4 WHEN 'loan' THEN 5 ELSE 6 END`;
const ACCOUNT_ORDER = `ORDER BY a.is_archived, a.sort_order, ${TYPE_RANK_SQL}, a.name COLLATE NOCASE, a.id`;

const NAME_MAX = 80;

export function listAccounts(db: Db): Account[] {
  return all(db, `SELECT ${ACCOUNT_COLUMNS} FROM accounts a ${ACCOUNT_ORDER}`).map(rowToAccount);
}

/** Throws HttpError 404 when the account does not exist. */
export function getAccount(db: Db, id: number): Account {
  const r = get(db, `SELECT ${ACCOUNT_COLUMNS} FROM accounts a WHERE a.id = ?`, id);
  if (!r) throw new HttpError(404, 'Rekening niet gevonden');
  return rowToAccount(r);
}

export function createAccount(db: Db, input: AccountInput): Account {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Ongeldige invoer');
  const v = validateAccountFields(input as unknown as Record<string, unknown>, true);
  checkUnique(db, v, null);
  try {
    const id = run(
      db,
      `INSERT INTO accounts (name, type, institution, iban, card_last4, portfolio_number, color, include_in_net_worth, is_housing, is_archived, sort_order, on_budget)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      v.name!, v.type!, v.institution ?? 'Rabobank', v.iban ?? null, v.card_last4 ?? null, v.portfolio_number ?? null,
      v.color ?? null, v.include_in_net_worth ?? 1, v.is_housing ?? 0, v.is_archived ?? 0, v.sort_order ?? 0, v.on_budget ?? defaultOnBudget(v.type!),
    ).lastInsertRowid;
    return getAccount(db, id);
  } catch (err) {
    throw uniqueViolation(err);
  }
}

/**
 * Budget account (part of the envelope plan, docs/BUDGET.md §1) unless it is a tracking account: investments,
 * loans and other accounts default to off-budget.
 */
export function defaultOnBudget(type: AccountType): number {
  return type === 'investment' || type === 'loan' || type === 'other' ? 0 : 1;
}

export function updateAccount(db: Db, id: number, patch: Partial<AccountInput>): Account {
  getAccount(db, id); // 404 when missing
  if (!patch || typeof patch !== 'object') throw new HttpError(400, 'Ongeldige invoer');
  const v = validateAccountFields(patch as Record<string, unknown>, false);
  const cols = Object.keys(v) as Array<keyof ValidatedFields>;
  if (cols.length === 0) return getAccount(db, id);
  checkUnique(db, v, id);
  const sets = cols.map((c) => `${c} = ?`).join(', ');
  try {
    run(db, `UPDATE accounts SET ${sets}, updated_at = ? WHERE id = ?`, ...cols.map((c) => v[c] as SqlParam), nowIso(), id);
  } catch (err) {
    throw uniqueViolation(err);
  }
  return getAccount(db, id);
}

/** Deletes the account; transactions, snapshots, positions and account-specific rules cascade. */
export function deleteAccount(db: Db, id: number): { ok: true } {
  const r = run(db, 'DELETE FROM accounts WHERE id = ?', id);
  if (r.changes === 0) throw new HttpError(404, 'Rekening niet gevonden');
  return { ok: true };
}

/** All accounts with their balance as of `today` and data freshness. */
export function listAccountSummaries(db: Db, today: string): AccountSummary[] {
  const rows = all(
    db,
    `SELECT ${ACCOUNT_COLUMNS},
       (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id) AS tx_count,
       (SELECT MAX(t.booking_date) FROM transactions t WHERE t.account_id = a.id) AS last_tx,
       (SELECT MAX(t.booking_date) FROM transactions t WHERE t.account_id = a.id AND t.status = 'booked' AND t.booking_date <= ?) AS last_booked,
       (SELECT MAX(s.date) FROM balance_snapshots s WHERE s.account_id = a.id AND s.date <= ?) AS last_snapshot
     FROM accounts a ${ACCOUNT_ORDER}`,
    today, today,
  );
  const { includeHousing } = readSettings(db);
  return rows.map((r) => {
    const account = rowToAccount(r);
    const bp = balanceOn(db, account.id, today);
    const lastSnapshot = (r.last_snapshot as string | null) ?? null;
    const lastBooked = (r.last_booked as string | null) ?? null;
    // Freshness: investments are valued by snapshots only; other accounts by snapshots or own booked rows
    // (mirrored transfers do not make a savings account fresh).
    const newest = account.type === 'investment' ? lastSnapshot : maxDate(lastSnapshot, lastBooked);
    const noData = bp.asOf === null && bp.cents === 0;
    return {
      ...account,
      countsInNetWorth: account.includeInNetWorth && (includeHousing || !account.isHousing),
      balanceCents: bp.cents,
      balanceDate: bp.asOf,
      balanceSource: noData ? null : bp.source,
      balanceEstimated: bp.estimated,
      lastTransactionDate: (r.last_tx as string | null) ?? null,
      transactionCount: Number(r.tx_count ?? 0),
      staleDays: newest === null ? null : Math.max(0, daysBetween(newest, today)),
    };
  });
}

// ---------- snapshots ----------

export function listSnapshots(db: Db, accountId: number): BalanceSnapshot[] {
  getAccount(db, accountId);
  return all(
    db,
    `SELECT * FROM balance_snapshots WHERE account_id = ? ORDER BY date DESC, ${SNAPSHOT_PRIORITY_SQL}, id DESC`,
    accountId,
  ).map(rowToSnapshot);
}

/** Creates or replaces the manual snapshot of that account on that date. */
export function addManualSnapshot(db: Db, accountId: number, input: SnapshotInput): BalanceSnapshot {
  getAccount(db, accountId);
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Ongeldige invoer');
  if (!isValidDate(input.date)) throw new HttpError(400, 'Ongeldige datum (verwacht JJJJ-MM-DD)');
  const cents = input.balanceCents;
  if (typeof cents !== 'number' || !Number.isSafeInteger(cents)) throw new HttpError(400, 'Ongeldig saldo (verwacht een bedrag in centen)');
  let note: string | null = null;
  if (input.note != null) {
    if (typeof input.note !== 'string') throw new HttpError(400, 'Ongeldige notitie');
    note = input.note.trim() || null;
    if (note && note.length > 500) throw new HttpError(400, 'Notitie is te lang (max. 500 tekens)');
  }
  run(
    db,
    `INSERT INTO balance_snapshots (account_id, date, balance_cents, source, note) VALUES (?, ?, ?, 'manual', ?)
     ON CONFLICT (account_id, date, source) DO UPDATE SET balance_cents = excluded.balance_cents, note = excluded.note`,
    accountId, input.date, cents, note,
  );
  const r = get(db, `SELECT * FROM balance_snapshots WHERE account_id = ? AND date = ? AND source = 'manual'`, accountId, input.date);
  return rowToSnapshot(r!);
}

export function deleteSnapshot(db: Db, id: number): { ok: true } {
  const r = run(db, 'DELETE FROM balance_snapshots WHERE id = ?', id);
  if (r.changes === 0) throw new HttpError(404, 'Saldo niet gevonden');
  return { ok: true };
}

// ---------- validation ----------

/** Column -> value, only for fields present in the input. */
interface ValidatedFields {
  name?: string;
  type?: AccountType;
  institution?: string;
  iban?: string | null;
  card_last4?: string | null;
  portfolio_number?: string | null;
  color?: string | null;
  include_in_net_worth?: number;
  is_housing?: number;
  is_archived?: number;
  sort_order?: number;
  on_budget?: number;
}

/** Uppercase, no spaces. Returns null for empty input. */
export function normalizeIban(v: string): string | null {
  const s = v.replace(/\s+/g, '').toUpperCase();
  return s === '' ? null : s;
}

function validateAccountFields(input: Record<string, unknown>, creating: boolean): ValidatedFields {
  const out: ValidatedFields = {};
  const has = (k: string) => input[k] !== undefined;

  if (creating || has('name')) {
    if (typeof input.name !== 'string' || input.name.trim() === '') throw new HttpError(400, 'Naam is verplicht');
    const name = input.name.trim();
    if (name.length > NAME_MAX) throw new HttpError(400, `Naam is te lang (max. ${NAME_MAX} tekens)`);
    out.name = name;
  }
  if (creating || has('type')) {
    if (typeof input.type !== 'string' || !ACCOUNT_TYPES.includes(input.type as AccountType)) {
      throw new HttpError(400, 'Ongeldig rekeningtype');
    }
    out.type = input.type as AccountType;
  }
  if (has('institution')) {
    if (input.institution !== null && typeof input.institution !== 'string') throw new HttpError(400, 'Ongeldige bank');
    const inst = (input.institution ?? '').trim();
    if (inst.length > NAME_MAX) throw new HttpError(400, `Naam van de bank is te lang (max. ${NAME_MAX} tekens)`);
    out.institution = inst || 'Rabobank';
  }
  if (has('iban')) {
    if (input.iban !== null && typeof input.iban !== 'string') throw new HttpError(400, 'Ongeldig IBAN');
    const iban = input.iban === null ? null : normalizeIban(input.iban);
    // Format check only (no mod-97): synthetic test IBANs must be accepted.
    if (iban !== null && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) throw new HttpError(400, 'Ongeldig IBAN');
    out.iban = iban;
  }
  if (has('cardLast4')) {
    if (input.cardLast4 !== null && typeof input.cardLast4 !== 'string') throw new HttpError(400, 'Laatste 4 cijfers van de kaart zijn ongeldig');
    const last4 = input.cardLast4 === null ? null : input.cardLast4.trim() || null;
    if (last4 !== null && !/^\d{4}$/.test(last4)) throw new HttpError(400, 'Vul de laatste 4 cijfers van de kaart in');
    out.card_last4 = last4;
  }
  if (has('portfolioNumber')) {
    if (input.portfolioNumber !== null && typeof input.portfolioNumber !== 'string') throw new HttpError(400, 'Ongeldig portefeuillenummer');
    const pn = input.portfolioNumber === null ? null : input.portfolioNumber.replace(/\s+/g, '') || null;
    if (pn !== null && pn.length > 40) throw new HttpError(400, 'Ongeldig portefeuillenummer');
    out.portfolio_number = pn;
  }
  if (has('color')) {
    if (input.color !== null && typeof input.color !== 'string') throw new HttpError(400, 'Ongeldige kleur');
    const color = input.color === null ? null : input.color.trim() || null;
    if (color !== null && color.length > 32) throw new HttpError(400, 'Ongeldige kleur');
    out.color = color;
  }
  if (has('includeInNetWorth')) out.include_in_net_worth = boolParam(input.includeInNetWorth, 'Ongeldige waarde voor "meetellen in vermogen"');
  if (has('isHousing')) out.is_housing = boolParam(input.isHousing, 'Ongeldige waarde voor "woning of hypotheek"');
  if (has('isArchived')) out.is_archived = boolParam(input.isArchived, 'Ongeldige waarde voor "gearchiveerd"');
  // Changing it is allowed at any time: the budget is recomputed from the transactions on every read.
  if (has('onBudget')) out.on_budget = boolParam(input.onBudget, 'Ongeldige waarde voor "meetellen in het budget"');
  if (has('sortOrder')) {
    const n = input.sortOrder;
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw new HttpError(400, 'Ongeldige sorteervolgorde');
    out.sort_order = n;
  }
  return out;
}

function boolParam(v: unknown, message: string): number {
  if (v === true || v === 1) return 1;
  if (v === false || v === 0) return 0;
  throw new HttpError(400, message);
}

function checkUnique(db: Db, v: ValidatedFields, selfId: number | null): void {
  const self = selfId ?? -1;
  if (v.iban && get(db, 'SELECT id FROM accounts WHERE iban = ? AND id != ?', v.iban, self)) {
    throw new HttpError(409, 'Er bestaat al een rekening met dit IBAN');
  }
  if (v.card_last4 && get(db, 'SELECT id FROM accounts WHERE card_last4 = ? AND id != ?', v.card_last4, self)) {
    throw new HttpError(409, 'Er bestaat al een creditcard met deze laatste 4 cijfers');
  }
  if (v.portfolio_number && get(db, 'SELECT id FROM accounts WHERE portfolio_number = ? AND id != ?', v.portfolio_number, self)) {
    throw new HttpError(409, 'Er bestaat al een rekening met dit portefeuillenummer');
  }
}

/** Safety net for races: map SQLite UNIQUE violations to a Dutch 409. */
function uniqueViolation(err: unknown): unknown {
  if (err instanceof HttpError) return err;
  if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
    return new HttpError(409, 'Er bestaat al een rekening met dit IBAN, kaartnummer of portefeuillenummer');
  }
  return err;
}

function maxDate(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}
