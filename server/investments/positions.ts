// Investment positions, securities, prices and computed account values.
// quantity is units, or nominal EUR for 'percent_of_nominal' products (Rabobank Certificaten), whose
// price is a percentage of nominal: value = nominal × price / 100.
import type { AppContext } from '../app.ts';
import type { ParsedTrade } from '../contracts.ts';
import type { Position } from '../../shared/types.ts';
import { addDays, dateInZone, isValidDate } from '../../shared/dates.ts';
import { all, get, run, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { DEFAULT_MIC, fetchEuronextHistory } from './euronext.ts';
import { fetchFtFundHistory } from './ft.ts';

export type QuoteKind = Position['quoteKind'];
export type PriceSource = Position['priceSource'];

/** Rabobank Certificaten: quoted as a percentage of the nominal value. */
export const RABO_CERTIFICATEN_ISIN = 'XS1002121454';
const PRICE_LOOKBACK_DAYS = 10;
const QTY_EPSILON = 1e-6;

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

function normIsin(isin: string): string {
  const v = String(isin ?? '').replace(/\s+/g, '').toUpperCase();
  if (!ISIN_RE.test(v)) throw new HttpError(400, `Ongeldig ISIN: ${isin}`);
  return v;
}

function normMic(mic: string | null | undefined): string | null {
  if (mic == null) return null;
  const v = mic.trim().toUpperCase();
  if (!v) return null;
  if (!/^[A-Z0-9]{4}$/.test(v)) throw new HttpError(400, 'Beurs (MIC) moet 4 tekens zijn, bijvoorbeeld XAMS');
  return v;
}

/** Value in cents of a holding at a price (rounded to whole cents). */
export function positionValueCents(quantity: number, price: number, quoteKind: QuoteKind): number {
  // percent_of_nominal: nominal EUR × price% / 100 EUR = nominal × price cents.
  const cents = quoteKind === 'percent_of_nominal' ? quantity * price : quantity * price * 100;
  return Math.round(cents);
}

// ---------- securities ----------

interface SecurityRow { id: number; isin: string; name: string | null; mic: string | null; currency: string; price_source: PriceSource; quote_kind: QuoteKind }

export interface SecurityInput {
  isin: string;
  name?: string | null;
  mic?: string | null;
  quoteKind?: QuoteKind;
  priceSource?: PriceSource;
}

/**
 * Find or create a security. With `fillOnly`, existing values are only filled in, never replaced (used
 * for names from trade imports, which vary). The Rabobank Certificaten ISIN is always percent_of_nominal.
 */
export function ensureSecurity(db: Db, input: SecurityInput, opts: { fillOnly?: boolean } = {}): number {
  const isin = normIsin(input.isin);
  const forced: QuoteKind | undefined = isin === RABO_CERTIFICATEN_ISIN ? 'percent_of_nominal' : undefined;
  const quoteKind = forced ?? input.quoteKind;
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 200) : null;
  const mic = input.mic === undefined ? undefined : normMic(input.mic);

  const existing = get<SecurityRow>(db, 'SELECT * FROM securities WHERE isin = ?', isin);
  if (!existing) {
    return run(
      db,
      'INSERT INTO securities (isin, name, mic, price_source, quote_kind) VALUES (?, ?, ?, ?, ?)',
      isin, name, mic ?? null, input.priceSource ?? 'euronext', quoteKind ?? 'unit',
    ).lastInsertRowid;
  }
  const next = { ...existing };
  if (name && (!opts.fillOnly || !existing.name)) next.name = name;
  if (!opts.fillOnly) {
    if (mic !== undefined) next.mic = mic;
    if (input.priceSource) next.price_source = input.priceSource;
    if (quoteKind) next.quote_kind = quoteKind;
  } else if (forced) {
    next.quote_kind = forced;
  }
  if (next.name !== existing.name || next.mic !== existing.mic || next.price_source !== existing.price_source || next.quote_kind !== existing.quote_kind) {
    run(db, 'UPDATE securities SET name = ?, mic = ?, price_source = ?, quote_kind = ? WHERE id = ?', next.name, next.mic, next.price_source, next.quote_kind, existing.id);
  }
  return existing.id;
}

// ---------- positions ----------

const POSITION_SELECT = `SELECT p.id, p.account_id, p.quantity, p.as_of, p.source, s.id AS security_id, s.isin, s.name, s.quote_kind, s.price_source,
    lp.price AS last_price, lp.date AS last_price_date
  FROM positions p
  JOIN securities s ON s.id = p.security_id
  LEFT JOIN prices lp ON lp.security_id = s.id AND lp.date = (SELECT MAX(date) FROM prices WHERE security_id = s.id)`;

function rowToPosition(r: Record<string, any>): Position {
  const lastPrice = r.last_price ?? null;
  return {
    id: r.id,
    accountId: r.account_id,
    isin: r.isin,
    name: r.name ?? null,
    quantity: r.quantity,
    quoteKind: r.quote_kind,
    priceSource: r.price_source,
    lastPrice,
    lastPriceDate: r.last_price_date ?? null,
    valueCents: lastPrice === null ? null : positionValueCents(r.quantity, lastPrice, r.quote_kind),
    asOf: r.as_of,
  };
}

export function listPositions(db: Db, accountId?: number): Position[] {
  const where = accountId === undefined ? '' : ' WHERE p.account_id = ?';
  const params = accountId === undefined ? [] : [accountId];
  return all(db, `${POSITION_SELECT}${where} ORDER BY p.account_id, COALESCE(s.name, s.isin), s.isin`, ...params).map(rowToPosition);
}

function getPosition(db: Db, id: number): Position {
  const r = get(db, `${POSITION_SELECT} WHERE p.id = ?`, id);
  if (!r) throw new HttpError(404, 'Positie niet gevonden');
  return rowToPosition(r);
}

function today(): string {
  return dateInZone(new Date());
}

function checkQuantity(quantity: number): number {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) {
    throw new HttpError(400, 'Aantal moet een getal van 0 of meer zijn');
  }
  return quantity;
}

export interface PositionInput {
  accountId: number;
  isin: string;
  name?: string | null;
  quantity: number;
  /** Defaults to today. */
  asOf?: string;
  /** Defaults to 'manual'. */
  source?: 'manual' | 'csv';
  quoteKind?: QuoteKind;
  priceSource?: PriceSource;
  mic?: string | null;
}

/** Create or replace the position of a security in an account (one position per account and ISIN). */
export function upsertPosition(db: Db, input: PositionInput): Position {
  const quantity = checkQuantity(input.quantity);
  const asOf = input.asOf ?? today();
  if (!isValidDate(asOf)) throw new HttpError(400, 'Ongeldige datum');
  if (!get(db, 'SELECT 1 AS x FROM accounts WHERE id = ?', input.accountId)) throw new HttpError(400, 'Rekening bestaat niet');
  return transaction(db, () => {
    const securityId = ensureSecurity(db, {
      isin: input.isin, name: input.name, mic: input.mic, quoteKind: input.quoteKind, priceSource: input.priceSource,
    }, { fillOnly: input.source === 'csv' });
    run(
      db,
      `INSERT INTO positions (account_id, security_id, quantity, as_of, source) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id, security_id) DO UPDATE SET quantity = excluded.quantity, as_of = excluded.as_of, source = excluded.source`,
      input.accountId, securityId, quantity, asOf, input.source ?? 'manual',
    );
    const id = get<{ id: number }>(db, 'SELECT id FROM positions WHERE account_id = ? AND security_id = ?', input.accountId, securityId)!.id;
    return getPosition(db, id);
  });
}

/** Manual edit: a changed quantity makes the position manual (trade imports no longer overwrite it). */
export function updatePosition(db: Db, id: number, patch: { quantity?: number; name?: string | null }): Position {
  const pos = get<{ id: number; security_id: number }>(db, 'SELECT id, security_id FROM positions WHERE id = ?', id);
  if (!pos) throw new HttpError(404, 'Positie niet gevonden');
  transaction(db, () => {
    if (patch.quantity !== undefined) {
      run(db, `UPDATE positions SET quantity = ?, as_of = ?, source = 'manual' WHERE id = ?`, checkQuantity(patch.quantity), today(), id);
    }
    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 200) : null;
      run(db, 'UPDATE securities SET name = ? WHERE id = ?', name, pos.security_id);
    }
  });
  return getPosition(db, id);
}

export function deletePosition(db: Db, id: number): void {
  run(db, 'DELETE FROM positions WHERE id = ?', id);
}

// ---------- prices ----------

/** Store a manual price and refresh the computed value of accounts holding that security. */
export function setManualPrice(db: Db, isin: string, date: string, price: number): void {
  if (!isValidDate(date)) throw new HttpError(400, 'Ongeldige datum');
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new HttpError(400, 'Koers moet groter dan 0 zijn');
  transaction(db, () => {
    const securityId = ensureSecurity(db, { isin }, { fillOnly: true });
    run(
      db,
      `INSERT INTO prices (security_id, date, price, source) VALUES (?, ?, ?, 'manual')
       ON CONFLICT(security_id, date) DO UPDATE SET price = excluded.price, source = 'manual'`,
      securityId, date, price,
    );
    const accountIds = all<{ account_id: number }>(db, 'SELECT DISTINCT account_id FROM positions WHERE security_id = ?', securityId).map((r) => r.account_id);
    writeComputedSnapshots(db, today(), accountIds);
  });
}

/** Store fetched prices; never overwrites a manual price for the same date. Returns rows written. */
function storePrices(db: Db, securityId: number, points: Array<{ date: string; close: number }>, source: string): number {
  let n = 0;
  for (const p of points) {
    n += run(
      db,
      `INSERT INTO prices (security_id, date, price, source) VALUES (?, ?, ?, ?)
       ON CONFLICT(security_id, date) DO UPDATE SET price = excluded.price, source = excluded.source
       WHERE prices.source != 'manual' AND prices.price != excluded.price`,
      securityId, p.date, p.close, source,
    ).changes;
  }
  return n;
}

// ---------- computed snapshots ----------

/**
 * Per account with positions: write a 'computed' balance snapshot = Σ quantity × latest price, but only when
 * every non-zero position has a price. The snapshot date is the newest information used (latest price date
 * or position date), never after `today`, so stale prices stay visible as a stale value.
 */
export function writeComputedSnapshots(db: Db, todayDate: string, accountIds?: number[]): { written: number; errors: string[] } {
  const errors: string[] = [];
  let written = 0;
  const ids = accountIds ?? all<{ account_id: number }>(db, 'SELECT DISTINCT account_id FROM positions ORDER BY account_id').map((r) => r.account_id);
  for (const accountId of ids) {
    const positions = listPositions(db, accountId).filter((p) => p.quantity > QTY_EPSILON);
    const allRows = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM positions WHERE account_id = ?', accountId)!.n;
    if (allRows === 0) continue;
    const missing = positions.filter((p) => p.lastPrice === null);
    if (missing.length > 0) {
      const acc = get<{ name: string }>(db, 'SELECT name FROM accounts WHERE id = ?', accountId);
      const list = missing.map((p) => (p.name ? `${p.name} (${p.isin})` : p.isin)).join(', ');
      errors.push(`Geen koers voor ${list}: de waarde van ${acc?.name ?? 'de beleggingsrekening'} is niet bijgewerkt. Voer een koers handmatig in.`);
      continue;
    }
    let total = 0;
    let date = '';
    for (const p of positions) {
      total += p.valueCents ?? 0;
      if (p.lastPriceDate && p.lastPriceDate > date) date = p.lastPriceDate;
      if (p.asOf > date) date = p.asOf;
    }
    if (!date || date > todayDate) date = todayDate;
    run(
      db,
      `INSERT INTO balance_snapshots (account_id, date, balance_cents, source, note) VALUES (?, ?, ?, 'computed', ?)
       ON CONFLICT(account_id, date, source) DO UPDATE SET balance_cents = excluded.balance_cents, note = excluded.note`,
      accountId, date, total, 'Berekend uit posities en koersen',
    );
    written++;
  }
  return { written, errors };
}

/**
 * Fetch the last 10 days of prices for every automatically priced security held in a position, then write
 * computed snapshots for the investment accounts. Euronext is asked first; a security it has no quotes for
 * (an unlisted fund that trades at its NAV) is looked up at FT Markets. `updated` = securities that
 * received prices.
 */
export async function refreshPrices(ctx: AppContext & { fetchImpl?: typeof fetch; now?: () => Date }): Promise<{ updated: number; errors: string[] }> {
  const { db, config } = ctx;
  const todayDate = dateInZone(ctx.now ? ctx.now() : new Date(), config.timeZone);
  const from = addDays(todayDate, -PRICE_LOOKBACK_DAYS);
  const errors: string[] = [];
  let updated = 0;

  const securities = all<SecurityRow>(
    db,
    `SELECT DISTINCT s.* FROM securities s JOIN positions p ON p.security_id = s.id
      WHERE s.price_source = 'euronext' AND p.quantity > ? ORDER BY s.isin`,
    QTY_EPSILON,
  );
  for (const s of securities) {
    const mic = s.mic ?? DEFAULT_MIC;
    const label = s.name ? `${s.name} (${s.isin})` : s.isin;
    try {
      let source = 'euronext';
      let points = await fetchEuronextHistory(s.isin, mic, from, todayDate, ctx.fetchImpl);
      if (points.length === 0) {
        source = 'ft';
        points = await fetchFtFundHistory(s.isin, s.currency || 'EUR', from, todayDate, ctx.fetchImpl);
      }
      if (points.length === 0) {
        errors.push(`Geen koersen gevonden voor ${label} op ${mic} en ook niet bij FT Markets. Controleer de beurs (MIC) of voer de koers handmatig in.`);
        continue;
      }
      storePrices(db, s.id, points, source);
      updated++;
    } catch (err) {
      errors.push(`Koers ophalen mislukt voor ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const snapshots = writeComputedSnapshots(db, todayDate);
  errors.push(...snapshots.errors);
  return { updated, errors };
}

// ---------- trades ----------

export interface ApplyTradesResult {
  inserted: number;
  duplicates: number;
  /** Positions created, changed or removed by the recompute. */
  positionsChanged: number;
}

/**
 * Store investment trades idempotently (unique external_id per account). When new trades arrived and the
 * account has no manual positions, positions are recomputed per ISIN as Σ buys − Σ sells over all stored
 * trades. A holdings import dated after a security's last trade is kept, and a negative total (the trades do
 * not cover the full history) leaves the position alone.
 */
export function applyTrades(db: Db, accountId: number, trades: ParsedTrade[], importId?: number | null): ApplyTradesResult {
  return transaction(db, () => {
    let inserted = 0;
    let duplicates = 0;
    for (const t of trades) {
      if (!t || !t.externalId || !isValidDate(t.date)) continue;
      let securityId: number | null = null;
      if (t.isin && ISIN_RE.test(t.isin.trim().toUpperCase())) securityId = ensureSecurity(db, { isin: t.isin, name: t.securityName ?? null }, { fillOnly: true });
      const quantity = typeof t.quantity === 'number' && Number.isFinite(t.quantity) ? t.quantity : null;
      const price = typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : null;
      const amount = typeof t.amountCents === 'number' && Number.isSafeInteger(t.amountCents) ? t.amountCents : null;
      let raw: string | null = null;
      try { raw = t.raw === undefined ? null : JSON.stringify(t.raw); } catch { raw = null; }
      const changes = run(
        db,
        `INSERT INTO investment_trades (account_id, security_id, date, kind, quantity, price, amount_cents, description, external_id, import_id, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, external_id) DO NOTHING`,
        accountId, securityId, t.date, t.kind, quantity, price, amount, t.description ?? null, t.externalId, importId ?? null, raw,
      ).changes;
      if (changes > 0) inserted++;
      else duplicates++;
    }
    const positionsChanged = inserted > 0 ? recomputePositionsFromTrades(db, accountId) : 0;
    return { inserted, duplicates, positionsChanged };
  });
}

function recomputePositionsFromTrades(db: Db, accountId: number): number {
  if (get(db, `SELECT 1 AS x FROM positions WHERE account_id = ? AND source = 'manual' LIMIT 1`, accountId)) return 0;
  const rows = all<{ security_id: number; qty: number; last_date: string }>(
    db,
    `SELECT security_id,
            SUM(CASE kind WHEN 'buy' THEN ABS(quantity) ELSE -ABS(quantity) END) AS qty,
            MAX(date) AS last_date
       FROM investment_trades
      WHERE account_id = ? AND security_id IS NOT NULL AND kind IN ('buy', 'sell') AND quantity IS NOT NULL
      GROUP BY security_id`,
    accountId,
  );
  let changed = 0;
  for (const r of rows) {
    const existing = get<{ id: number; quantity: number; as_of: string; source: string }>(
      db, 'SELECT id, quantity, as_of, source FROM positions WHERE account_id = ? AND security_id = ?', accountId, r.security_id,
    );
    if (existing && existing.as_of > r.last_date) continue; // a newer holdings overview wins
    const qty = Number(r.qty.toFixed(8)); // strip float noise from summing fractional units
    if (qty < -QTY_EPSILON) continue;     // more sold than bought: history incomplete, do not guess
    if (Math.abs(qty) <= QTY_EPSILON) {
      if (existing) { run(db, 'DELETE FROM positions WHERE id = ?', existing.id); changed++; }
      continue;
    }
    if (existing && existing.quantity === qty && existing.as_of === r.last_date) continue;
    run(
      db,
      `INSERT INTO positions (account_id, security_id, quantity, as_of, source) VALUES (?, ?, ?, ?, 'csv')
       ON CONFLICT(account_id, security_id) DO UPDATE SET quantity = excluded.quantity, as_of = excluded.as_of, source = 'csv'`,
      accountId, r.security_id, qty, r.last_date,
    );
    changed++;
  }
  return changed;
}
