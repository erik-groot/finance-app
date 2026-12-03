// Own-account transfer detection: transfers between the user's own accounts, credit card settlements
// and savings deposits/withdrawals are marked is_transfer = 1 so they never count as income or expense.
//
// Three detectors, all deterministic (rows are processed in booking_date, id order; ties go to the closest
// date and then the lowest id):
//   1. Counterparty IBAN is one of the user's own accounts. The opposite leg in that account is paired
//      (same absolute amount, opposite sign, within ±OWN_WINDOW_DAYS).
//   2. Credit card settlement: the card's 'Verrekening vorig overzicht' credit (+X) pairs with a betaalrekening
//      debit (-X) 3 days before to 10 days after it that mentions the card. Card rows carry no counterparty
//      IBAN (the card CSV's 'Tegenrekening IBAN' is the funding account), so detector 1 never sees them.
//   3. Savings transfers to a Rabobank savings account that is not (yet) an account in the app,
//      recognised from the description ('Spaarrekening', 'Rabo SpaarRekening', ...).
//
// Category: non-manual rows get 'Eigen rekeningen' or 'Creditcard aflossing' (when those categories exist).
// Manually categorised rows keep their category. A row the user explicitly marked as *not* a transfer
// (category_source = 'manual' and is_transfer = 0) is never flagged again. Split rows (is_split = 1) are
// skipped entirely: a transfer cannot be split (docs/SPLITS.md rule 3), so a split row is neither flagged nor
// used as the opposite leg.
import { addDays, daysBetween } from '../../shared/dates.ts';
import { all, get, transaction, type Db, type SqlParam } from '../db/db.ts';
import { TRANSFER_CATEGORY_CARD, TRANSFER_CATEGORY_OWN } from '../categorize/seed.ts';

export const OWN_WINDOW_DAYS = 4;
export const CARD_WINDOW_BEFORE_DAYS = 3;
export const CARD_WINDOW_AFTER_DAYS = 10;

/** Card-side settlement descriptions (Rabobank creditcard CSV). */
const CARD_SETTLEMENT_RE = /verrekening vorig overzicht|bijschrijving saldo op uw creditcard|overboeking van creditcard naar betaalrekening/i;
/** A betaalrekening row that refers to a credit card in general. */
const MENTIONS_CARD_RE = /credit\s*card|\*{4}|rabo\s*card|card\s*services|gold\s*card|platinum\s*card|mastercard/i;
const MENTIONS_RABO_RE = /\brabo/i;
const SAVINGS_RE = /\b(?:spaarrekening|spaarrek|rabo\s*spaar\w*|bonusspaarrekening|doelsparen|spaardeposito|vermogensspaarrekening|internetsparen|kwartaalsparen|rendementsrekening)\b/i;
/** Savings accounts of children are someone else's money. */
const NOT_OWN_SAVINGS_RE = /jeugd|kinder|junior/i;

interface AccountRow {
  id: number;
  type: string;
  iban: string | null;
  card_last4: string | null;
}

interface TRow {
  id: number;
  account_id: number;
  booking_date: string;
  amount_cents: number;
  description: string | null;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  status: string;
  is_transfer: number;
  transfer_account_id: number | null;
  transfer_pair_id: number | null;
  category_id: number | null;
  category_source: string;
  rule_id: number | null;
  is_split: number;
}

const T_COLUMNS = `t.id, t.account_id, t.booking_date, t.amount_cents, t.description, t.counterparty_name, t.counterparty_iban,
  t.status, t.is_transfer, t.transfer_account_id, t.transfer_pair_id, t.category_id, t.category_source, t.rule_id, t.is_split`;

/** Rows the user explicitly declared "not a transfer", and split rows (never transfers). */
const NOT_USER_REJECTED = `NOT (t.category_source = 'manual' AND t.is_transfer = 0) AND t.is_split = 0`;

interface Ctx {
  db: Db;
  accounts: AccountRow[];
  scope: Set<number> | null;
  categoryIds: Map<string, number | null>;
}

function inScope(ctx: Ctx, ...accountIds: Array<number | null | undefined>): boolean {
  if (!ctx.scope) return true;
  return accountIds.some((id) => id != null && ctx.scope!.has(id));
}

/** Transfer category id by name (a transfer-kind group preferred), cached. */
function transferCategory(ctx: Ctx, name: string): number | null {
  if (!ctx.categoryIds.has(name)) {
    const row = get<{ id: number }>(
      ctx.db,
      `SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id
       WHERE c.name = ? ORDER BY CASE g.kind WHEN 'transfer' THEN 0 ELSE 1 END, c.id LIMIT 1`,
      name,
    );
    ctx.categoryIds.set(name, row?.id ?? null);
  }
  return ctx.categoryIds.get(name) ?? null;
}

function userRejected(row: TRow): boolean {
  return (row.category_source === 'manual' && !row.is_transfer) || row.is_split === 1;
}

/**
 * Flag a row as a transfer. Keeps existing account/pair links when none are given, keeps manual categories.
 * Updates `row` in place. Returns true when the row changed.
 */
function mark(ctx: Ctx, row: TRow, transferAccountId: number | null, pairId: number | null, categoryName: string): boolean {
  if (userRejected(row)) return false;
  const next = {
    is_transfer: 1,
    transfer_account_id: transferAccountId ?? row.transfer_account_id,
    transfer_pair_id: pairId ?? row.transfer_pair_id,
    category_id: row.category_id,
    category_source: row.category_source,
    rule_id: row.rule_id,
  };
  if (row.category_source !== 'manual') {
    const catId = transferCategory(ctx, categoryName);
    next.category_id = catId;
    next.category_source = catId !== null ? 'rule' : 'none';
    next.rule_id = null;
  }
  const same =
    row.is_transfer === 1 && row.transfer_account_id === next.transfer_account_id && row.transfer_pair_id === next.transfer_pair_id &&
    row.category_id === next.category_id && row.category_source === next.category_source && row.rule_id === next.rule_id;
  if (same) return false;
  ctx.db.prepare(
    `UPDATE transactions SET is_transfer = 1, transfer_account_id = ?, transfer_pair_id = ?, category_id = ?, category_source = ?,
       rule_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`,
  ).run(next.transfer_account_id, next.transfer_pair_id, next.category_id, next.category_source, next.rule_id, row.id);
  Object.assign(row, next);
  return true;
}

function loadRow(db: Db, id: number): TRow | undefined {
  return get<TRow>(db, `SELECT ${T_COLUMNS} FROM transactions t WHERE t.id = ?`, id);
}

/**
 * Unpaired booked rows in one of `accountIds` with exactly `amount`, dated within [from, to],
 * ordered by distance to `date` and then id.
 */
function findOpposite(
  ctx: Ctx, accountIds: number[], amount: number, date: string, from: string, to: string, excludeId: number, extra = '', extraParams: SqlParam[] = [],
): TRow[] {
  if (accountIds.length === 0) return [];
  return all<TRow>(
    ctx.db,
    `SELECT ${T_COLUMNS} FROM transactions t
     WHERE t.account_id IN (${accountIds.map(() => '?').join(',')}) AND t.amount_cents = ? AND t.booking_date BETWEEN ? AND ?
       AND t.transfer_pair_id IS NULL AND t.status = 'booked' AND t.id != ? AND ${NOT_USER_REJECTED} ${extra}
     ORDER BY abs(julianday(t.booking_date) - julianday(?)), t.id`,
    ...accountIds, amount, from, to, excludeId, ...extraParams, date,
  );
}

// ---------- 1. counterparty IBAN is an own account ----------

function detectOwnIban(ctx: Ctx): number {
  const byIban = new Map<string, AccountRow>();
  for (const a of ctx.accounts) if (a.iban && a.type !== 'credit_card') byIban.set(a.iban, a);
  if (byIban.size === 0) return 0;
  const ibans = [...byIban.keys()];
  const ibanOf = new Map(ctx.accounts.map((a) => [a.id, a.iban]));

  const rows = all<TRow>(
    ctx.db,
    `SELECT ${T_COLUMNS} FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE t.counterparty_iban IN (${ibans.map(() => '?').join(',')}) AND a.type != 'credit_card' AND ${NOT_USER_REJECTED}
     ORDER BY t.booking_date, t.id`,
    ...ibans,
  );

  let changed = 0;
  for (const listed of rows) {
    const target = byIban.get(listed.counterparty_iban!)!;
    if (target.id === listed.account_id || !inScope(ctx, listed.account_id, target.id)) continue;
    // Re-read: an earlier iteration may have paired this row as the opposite leg.
    const a = loadRow(ctx.db, listed.id);
    if (!a) continue;
    let pairId = a.transfer_pair_id;
    if (pairId === null && a.status === 'booked') {
      const ownIban = ibanOf.get(a.account_id) ?? null;
      const candidates = findOpposite(
        ctx, [target.id], -a.amount_cents, a.booking_date, addDays(a.booking_date, -OWN_WINDOW_DAYS), addDays(a.booking_date, OWN_WINDOW_DAYS), a.id,
        'AND (t.counterparty_iban IS NULL OR t.counterparty_iban = ?)', [ownIban ?? ''],
      );
      const b = candidates[0];
      if (b) {
        pairId = b.id;
        if (mark(ctx, b, a.account_id, a.id, TRANSFER_CATEGORY_OWN)) changed++;
      }
    }
    if (mark(ctx, a, target.id, pairId, TRANSFER_CATEGORY_OWN)) changed++;
  }
  return changed;
}

// ---------- 2. credit card settlements ----------

function mentionsLast4(text: string, last4: string | null): boolean {
  return !!last4 && new RegExp(`(?:^|\\D)${last4}(?:\\D|$)`).test(text);
}

function detectCardSettlements(ctx: Ctx): number {
  const cards = ctx.accounts.filter((a) => a.type === 'credit_card');
  if (cards.length === 0) return 0;
  const bankIds = ctx.accounts.filter((a) => a.type === 'checking' || a.type === 'savings' || a.type === 'other').map((a) => a.id);
  let changed = 0;

  // Card legs, paired with a betaalrekening leg when one exists.
  for (const card of cards) {
    const legs = all<TRow>(
      ctx.db,
      `SELECT ${T_COLUMNS} FROM transactions t WHERE t.account_id = ? AND t.transfer_pair_id IS NULL AND ${NOT_USER_REJECTED}
       ORDER BY t.booking_date, t.id`,
      card.id,
    ).filter((r) => CARD_SETTLEMENT_RE.test(r.description ?? ''));

    for (const c of legs) {
      const candidates = findOpposite(
        ctx, bankIds, -c.amount_cents, c.booking_date,
        addDays(c.booking_date, -CARD_WINDOW_BEFORE_DAYS), addDays(c.booking_date, CARD_WINDOW_AFTER_DAYS), c.id,
      )
        .map((r) => {
          const text = `${r.description ?? ''} ${r.counterparty_name ?? ''}`;
          const score = mentionsLast4(text, card.card_last4) ? 2 : MENTIONS_CARD_RE.test(text) ? 1 : 0;
          return { r, score, days: Math.abs(daysBetween(c.booking_date, r.booking_date)) };
        })
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score || x.days - y.days || x.r.id - y.r.id);
      const b = candidates[0]?.r;
      if (b) {
        if (!inScope(ctx, card.id, b.account_id)) continue;
        if (mark(ctx, b, card.id, c.id, TRANSFER_CATEGORY_CARD)) changed++;
        if (mark(ctx, c, b.account_id, b.id, TRANSFER_CATEGORY_CARD)) changed++;
      } else if (inScope(ctx, card.id)) {
        // The settlement is a transfer even when the paying account is not in the app.
        if (mark(ctx, c, null, null, TRANSFER_CATEGORY_CARD)) changed++;
      }
    }
  }

  // Betaalrekening legs whose card statement has not been imported (yet): flag them when they clearly
  // refer to one of the user's cards. Pairing follows automatically once the card CSV arrives.
  if (bankIds.length === 0) return changed;
  const rows = all<TRow>(
    ctx.db,
    `SELECT ${T_COLUMNS} FROM transactions t
     WHERE t.account_id IN (${bankIds.map(() => '?').join(',')}) AND t.is_transfer = 0 AND t.transfer_pair_id IS NULL AND ${NOT_USER_REJECTED}
     ORDER BY t.booking_date, t.id`,
    ...bankIds,
  );
  for (const r of rows) {
    if (!inScope(ctx, r.account_id)) continue;
    const text = `${r.description ?? ''} ${r.counterparty_name ?? ''}`;
    if (!MENTIONS_CARD_RE.test(text)) continue;
    let card = cards.find((c) => mentionsLast4(text, c.card_last4)) ?? null;
    if (!card && cards.length === 1 && /credit\s*card/i.test(text) && MENTIONS_RABO_RE.test(text)) card = cards[0];
    if (!card) continue;
    if (mark(ctx, r, card.id, null, TRANSFER_CATEGORY_CARD)) changed++;
  }
  return changed;
}

// ---------- 3. savings accounts that are not in the app ----------

function detectSavingsByDescription(ctx: Ctx): number {
  const nonCard = ctx.accounts.filter((a) => a.type !== 'credit_card' && a.type !== 'investment').map((a) => a.id);
  if (nonCard.length === 0) return 0;
  const rows = all<TRow>(
    ctx.db,
    `SELECT ${T_COLUMNS} FROM transactions t
     WHERE t.account_id IN (${nonCard.map(() => '?').join(',')}) AND t.is_transfer = 0 AND ${NOT_USER_REJECTED}
     ORDER BY t.booking_date, t.id`,
    ...nonCard,
  );
  let changed = 0;
  for (const r of rows) {
    if (!inScope(ctx, r.account_id)) continue;
    const text = `${r.description ?? ''} ${r.counterparty_name ?? ''}`;
    if (!SAVINGS_RE.test(text) || NOT_OWN_SAVINGS_RE.test(text)) continue;
    // Only Rabobank savings (or no IBAN at all): an IBAN elsewhere may well be someone else's account.
    if (r.counterparty_iban && !/^NL\d{2}RABO/.test(r.counterparty_iban)) continue;
    if (mark(ctx, r, null, null, TRANSFER_CATEGORY_OWN)) changed++;
  }
  return changed;
}

/**
 * Detect and mark own-account transfers. With `accountIds`, only rows in those accounts (or pointing at
 * them) are considered. Returns the number of transaction rows changed.
 */
export function detectTransfers(db: Db, accountIds?: number[]): number {
  if (accountIds && accountIds.length === 0) return 0;
  return transaction(db, () => {
    const ctx: Ctx = {
      db,
      accounts: all<AccountRow>(db, 'SELECT id, type, iban, card_last4 FROM accounts ORDER BY id'),
      scope: accountIds ? new Set(accountIds) : null,
      categoryIds: new Map(),
    };
    return detectOwnIban(ctx) + detectCardSettlements(ctx) + detectSavingsByDescription(ctx);
  });
}
