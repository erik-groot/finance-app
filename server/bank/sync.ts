// Bank sync: fetch transactions + balances for the accounts of an Enable Banking connection and hand them
// to the ledger ingest. Handles consent expiry, rate limits, PSU headers and Rabobank's budget of
// 4 unattended (no PSU headers) balance/transaction calls per day, which we count per connection per
// local day across endpoints and pages.
import type { AccountType, SyncRunInfo } from '../../shared/types.ts';
import type { NormalizedTx, ParsedAccountData, ParsedBalance } from '../contracts.ts';
import { addDays, dateInZone } from '../../shared/dates.ts';
import { all, get, getSetting, run, setSetting, type Db } from '../db/db.ts';
import { isConsentEnded, isPsuHeaderError, isRateLimited, paginateTransactions } from './client.ts';
import { aspspInfo, bankConfigured, errorText, filterPsuHeaders, getBankClient, nowOf, type BankContext, type IngestFn } from './context.ts';
import { mapEbTransactions, pickBalance } from './map.ts';
import { slotsRemainingToday } from './time.ts';
import type { EbBalance, EbTransaction, EbTransactionsPage, PsuHeaders } from './types.ts';

export type SyncTrigger = SyncRunInfo['trigger'];

/** Rabobank: unattended balance/transaction calls per day. Conservatively counted per connection. */
export const UNATTENDED_DAILY_LIMIT = 4;
/** Re-fetch this many days before the newest booked transaction (late bookings, pending -> booked). */
export const OVERLAP_DAYS = 7;
/** Rabobank gives continuous access to the last 90 days. */
export const LOOKBACK_DAYS = 90;
/** The one-time full history is only offered shortly after authorisation (auth window + about an hour). */
export const HISTORY_WINDOW_MS = 90 * 60_000;

export const EXPIRED_MESSAGE = 'De toestemming voor de bankkoppeling is verlopen of door de bank ingetrokken. Koppel je rekening opnieuw via Instellingen → Bankkoppeling.';

interface ConnRow {
  id: number;
  aspsp_name: string;
  aspsp_country: string;
  session_id: string | null;
  status: string;
  valid_until: string | null;
  history_fetched: number;
  created_at: string;
}

interface LinkedAccount {
  id: number;
  name: string;
  type: AccountType;
  iban: string | null;
  currency: string;
  uid: string;
  hash: string | null;
}

interface Outcome {
  status: 'ok' | 'error' | 'rate_limited';
  newTransactions: number;
  message: string;
}

// ---------- sync_runs ----------

export function rowToSyncRun(r: Record<string, any>): SyncRunInfo {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? null,
    newTransactions: r.new_transactions ?? 0,
    message: r.message ?? null,
  };
}

function loadRun(db: Db, id: number): SyncRunInfo | null {
  const r = get(db, 'SELECT * FROM sync_runs WHERE id = ?', id);
  return r ? rowToSyncRun(r) : null;
}

// ---------- unattended call budget ----------

const budgetKey = (connectionId: number) => `eb.unattended.${connectionId}`;

/** Unattended calls already made today (local date `day`) for this connection. */
export function unattendedCallsUsed(db: Db, connectionId: number, day: string): number {
  const raw = getSetting(db, budgetKey(connectionId));
  if (!raw) return 0;
  try {
    const v = JSON.parse(raw) as { day?: string; count?: number };
    return v.day === day && typeof v.count === 'number' ? v.count : 0;
  } catch {
    return 0;
  }
}

function addUnattendedCall(db: Db, connectionId: number, day: string): void {
  const count = unattendedCallsUsed(db, connectionId, day) + 1;
  setSetting(db, budgetKey(connectionId), JSON.stringify({ day, count }));
}

/**
 * How many unattended calls this run may make. Scheduled runs keep one call per account for every later
 * slot today, but always get at least one call per account while budget remains. Manual and initial runs
 * may use whatever is left (the user asked for it).
 */
export function unattendedAllowance(trigger: SyncTrigger, remaining: number, accountCount: number, laterSlotsToday: number): number {
  if (remaining <= 0) return 0;
  if (trigger !== 'scheduled') return remaining;
  const perSlot = Math.max(1, accountCount);
  return Math.max(Math.min(remaining, perSlot), remaining - laterSlotsToday * perSlot);
}

// ---------- error backoff (scheduled runs only) ----------

const backoffKey = (connectionId: number) => `eb.backoff.${connectionId}`;

export function backoffUntil(db: Db, connectionId: number): Date | null {
  const raw = getSetting(db, backoffKey(connectionId));
  if (!raw) return null;
  try {
    const until = Date.parse((JSON.parse(raw) as { until?: string }).until ?? '');
    return Number.isNaN(until) ? null : new Date(until);
  } catch {
    return null;
  }
}

/** After n consecutive errors, scheduled runs wait 2^(n-1) hours (max 24 h) before trying again. */
function registerFailure(db: Db, connectionId: number, now: Date): void {
  let failures = 0;
  try { failures = (JSON.parse(getSetting(db, backoffKey(connectionId)) ?? '{}') as { failures?: number }).failures ?? 0; } catch { /* reset */ }
  failures += 1;
  const hours = Math.min(24, 2 ** (failures - 1));
  setSetting(db, backoffKey(connectionId), JSON.stringify({ failures, until: new Date(now.getTime() + hours * 3_600_000).toISOString() }));
}

function clearBackoff(db: Db, connectionId: number): void {
  setSetting(db, backoffKey(connectionId), null);
}

// ---------- helpers ----------

/** date_from for a regular sync: newest booked date minus the overlap, but never beyond the 90-day window. */
export function syncDateFrom(db: Db, accountId: number, today: string): string {
  const floor = addDays(today, -(LOOKBACK_DAYS - 1));
  // Only bank rows move the window: CSV or manual rows say nothing about what the bank feed already delivered.
  const last = get<{ d: string | null }>(db, `SELECT MAX(booking_date) AS d FROM transactions WHERE account_id = ? AND status = 'booked' AND source = 'bank'`, accountId)?.d;
  let from = last ? addDays(last > today ? today : last, -OVERLAP_DAYS) : floor;
  // A previous partial fetch leaves a resume point so its unfetched days are asked for again.
  const resume = getSetting(db, resumeKey(accountId));
  if (resume && resume < from) from = resume;
  return from < floor ? floor : from;
}

const resumeKey = (accountId: number) => `eb.resumeFrom.${accountId}`;

/** Remember (keep the oldest) or clear the date a partial fetch for this account has to restart from. */
function updateResumePoint(db: Db, accountId: number, dateFrom: string, complete: boolean): void {
  if (complete) { setSetting(db, resumeKey(accountId), null); return; }
  const cur = getSetting(db, resumeKey(accountId));
  if (!cur || dateFrom < cur) setSetting(db, resumeKey(accountId), dateFrom);
}

/**
 * Rabobank can return accounts without an IBAN. Derive the own IBAN from fetched transactions (debtor on
 * outgoing, creditor on incoming). When an account created from CSV imports already holds that IBAN, move the
 * bank link there (and drop the empty auto-created account), so both feeds land in one account and dedup works.
 * Returns the account to ingest into.
 */
export function adoptIbanFromTransactions(db: Db, a: LinkedAccount, txs: EbTransaction[]): LinkedAccount {
  if (a.iban) return a;
  const seen = new Set<string>();
  let evidence = 0;
  for (const t of txs) {
    const own = t.credit_debit_indicator === 'DBIT' ? t.debtor_account : t.credit_debit_indicator === 'CRDT' ? t.creditor_account : null;
    const iban = typeof own?.iban === 'string' ? own.iban.replace(/\s+/g, '').toUpperCase() : '';
    if (/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(iban)) { seen.add(iban); evidence++; }
  }
  if (seen.size !== 1 || evidence < 2) return a; // need agreeing evidence from at least two rows
  const iban = [...seen][0];
  const holder = get<{ id: number; name: string; eb_identification_hash: string | null }>(db, 'SELECT id, name, eb_identification_hash FROM accounts WHERE iban = ?', iban);
  if (!holder) {
    run(db, `UPDATE accounts SET iban = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`, iban, a.id);
    return { ...a, iban };
  }
  if (holder.id === a.id || (holder.eb_identification_hash && holder.eb_identification_hash !== a.hash)) return a;
  run(
    db,
    `UPDATE accounts SET eb_connection_id = (SELECT eb_connection_id FROM accounts WHERE id = ?), eb_account_uid = ?, eb_identification_hash = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    a.id, a.uid, a.hash, holder.id,
  );
  run(db, `UPDATE accounts SET eb_connection_id = NULL, eb_account_uid = NULL, eb_identification_hash = NULL WHERE id = ?`, a.id);
  const empty = !get(db, 'SELECT 1 AS x FROM transactions WHERE account_id = ? LIMIT 1', a.id) && !get(db, 'SELECT 1 AS x FROM balance_snapshots WHERE account_id = ? LIMIT 1', a.id);
  if (empty) run(db, 'DELETE FROM accounts WHERE id = ?', a.id);
  return { ...a, id: holder.id, name: holder.name, iban };
}

/**
 * A balance dated today reflects the bookings up to the moment it was fetched, but snapshots mean "end of day".
 * Store it as yesterday's close instead: subtract today's booked rows from this batch (fetched just before).
 */
export function toEndOfDayBalance(b: ParsedBalance, txs: NormalizedTx[], today: string): ParsedBalance {
  if (b.date < today) return b;
  const todays = txs.filter((t) => t.status === 'booked' && t.bookingDate >= today).reduce((s, t) => s + t.amountCents, 0);
  return { date: addDays(today, -1), balanceCents: b.balanceCents - todays };
}

function linkedAccounts(db: Db, connectionId: number): LinkedAccount[] {
  return all<LinkedAccount>(
    db,
    `SELECT id, name, type, iban, currency, eb_account_uid AS uid, eb_identification_hash AS hash
       FROM accounts WHERE eb_connection_id = ? AND eb_account_uid IS NOT NULL ORDER BY id`,
    connectionId,
  );
}

export function markConnectionExpired(db: Db, connectionId: number, message: string, now: Date): void {
  run(db, `UPDATE bank_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE id = ?`, message, now.toISOString(), connectionId);
}

function countText(n: number): string {
  if (n === 0) return 'Geen nieuwe transacties.';
  return n === 1 ? '1 nieuwe transactie.' : `${n} nieuwe transacties.`;
}

async function defaultIngest(): Promise<IngestFn> {
  // Loaded on first use so the bank module can be loaded (and tested) without the ledger.
  const mod = await import('../ledger/ingest.ts');
  return mod.ingest;
}

const BUDGET_SPENT = Symbol('budget-spent');

// ---------- sync ----------

const running = new Map<number, number>(); // connection id -> sync_runs.id of the run in progress

/**
 * Sync one connection and record a sync_runs row. Never throws for bank or ingest errors: the outcome is
 * in the returned run. A second call while a run for the same connection is in progress returns that run.
 */
export async function syncConnection(ctx: BankContext, connectionId: number, trigger: SyncTrigger, psu?: Record<string, string> | null): Promise<SyncRunInfo> {
  const { db } = ctx;
  const inProgress = running.get(connectionId);
  if (inProgress !== undefined) {
    const r = loadRun(db, inProgress);
    if (r) return r;
  }
  const startedAt = nowOf(ctx).toISOString();
  // A 'running' row that is not in progress here was cut off by a crash or restart.
  run(db, `UPDATE sync_runs SET status = 'error', finished_at = ?, message = 'Onderbroken (de app is herstart).' WHERE connection_id = ? AND status = 'running'`, startedAt, connectionId);
  const runId = run(db, `INSERT INTO sync_runs (connection_id, trigger, status, started_at) VALUES (?, ?, 'running', ?)`, connectionId, trigger, startedAt).lastInsertRowid;
  running.set(connectionId, runId);

  let outcome: Outcome;
  try {
    outcome = await performSync(ctx, connectionId, trigger, psu ?? null);
  } catch (err) {
    console.error('[bank] sync failed unexpectedly', err);
    outcome = { status: 'error', newTransactions: 0, message: `Onverwachte fout: ${errorText(err)}` };
  } finally {
    running.delete(connectionId);
  }
  run(
    db,
    `UPDATE sync_runs SET status = ?, finished_at = ?, new_transactions = ?, message = ? WHERE id = ?`,
    outcome.status, nowOf(ctx).toISOString(), outcome.newTransactions, outcome.message, runId,
  );
  if (outcome.status !== 'ok') console.warn(`[bank] sync ${connectionId} (${trigger}): ${outcome.status}: ${outcome.message}`);
  return loadRun(db, runId)!;
}

async function performSync(ctx: BankContext, connectionId: number, trigger: SyncTrigger, psuIn: PsuHeaders | null): Promise<Outcome> {
  const { db, config } = ctx;
  const now = nowOf(ctx);
  const today = dateInZone(now, config.timeZone);
  const fail = (message: string): Outcome => ({ status: 'error', newTransactions: 0, message });

  const conn = get<ConnRow>(db, 'SELECT * FROM bank_connections WHERE id = ?', connectionId);
  if (!conn) return fail('Bankkoppeling niet gevonden.');
  if (conn.status !== 'active' || !conn.session_id) return fail('Deze bankkoppeling is niet actief.');
  if (conn.valid_until && Date.parse(conn.valid_until) <= now.getTime()) {
    markConnectionExpired(db, conn.id, EXPIRED_MESSAGE, now);
    return fail(EXPIRED_MESSAGE);
  }

  let client;
  try {
    client = getBankClient(ctx);
  } catch (err) {
    return fail(errorText(err));
  }
  const accounts = linkedAccounts(db, conn.id);
  if (accounts.length === 0) return fail('Er zijn geen rekeningen aan deze bankkoppeling gekoppeld.');

  // User present: send the ASPSP's required PSU headers (all or none).
  let psu: PsuHeaders | null = null;
  if (psuIn) {
    const info = await aspspInfo(ctx, client, conn.aspsp_name, conn.aspsp_country);
    psu = filterPsuHeaders(psuIn, info?.requiredPsuHeaders);
  }

  const remaining = Math.max(0, UNATTENDED_DAILY_LIMIT - unattendedCallsUsed(db, conn.id, today));
  let allowance = unattendedAllowance(trigger, remaining, accounts.length, slotsRemainingToday(config.syncTimes, config.timeZone, now));
  if (!psu && allowance <= 0) {
    return {
      status: 'rate_limited',
      newTransactions: 0,
      message: `Daglimiet bereikt: de bank staat ${UNATTENDED_DAILY_LIMIT} automatische verzoeken per dag toe. Morgen wordt weer gesynchroniseerd, of ververs handmatig in de app.`,
    };
  }

  const notes: string[] = [];
  let psuRejected = false;
  let budgetHit = false;

  /** One balance/transaction call: user-present when possible, otherwise against the daily budget. */
  const call = async <T>(fn: (headers: PsuHeaders | null) => Promise<T>): Promise<T | typeof BUDGET_SPENT> => {
    if (psu) {
      try {
        return await fn(psu);
      } catch (err) {
        if (!isPsuHeaderError(err)) throw err;
        psu = null; // the rest of this run is unattended
        psuRejected = true;
      }
    }
    // Re-read the counter: another run may have spent calls in the meantime.
    if (allowance <= 0 || unattendedCallsUsed(db, conn.id, today) >= UNATTENDED_DAILY_LIMIT) {
      budgetHit = true;
      return BUDGET_SPENT;
    }
    allowance--;
    addUnattendedCall(db, conn.id, today); // counted before the call: failed calls count at the bank too
    return await fn(null);
  };

  const longest = trigger === 'initial' || (!conn.history_fetched && now.getTime() - Date.parse(conn.created_at) < HISTORY_WINDOW_MS);
  let failure: unknown = null;

  // 1. Transactions for every account (most important, so they get the budget first).
  const fetched = new Map<number, { txs: EbTransaction[]; complete: boolean }>();
  for (const a of accounts) {
    const collected: EbTransaction[] = []; // outside the paginator so partial data survives an error
    const query = longest ? { strategy: 'longest' as const } : { strategy: 'default' as const, dateFrom: syncDateFrom(db, a.id, today) };
    try {
      const res = await paginateTransactions(async (key): Promise<EbTransactionsPage | null> => {
        const page = await call((h) => client.getTransactions(a.uid, { ...query, continuationKey: key ?? null }, h));
        if (page === BUDGET_SPENT) return null;
        collected.push(...page.transactions);
        return page;
      });
      fetched.set(a.id, { txs: collected, complete: res.complete });
      updateResumePoint(db, a.id, query.strategy === 'default' ? query.dateFrom : addDays(today, -(LOOKBACK_DAYS - 1)), res.complete);
      if (res.stopReason === 'loop') notes.push(`Ophalen van ${a.name} gestopt: de bank gaf steeds dezelfde vervolgpagina.`);
      if (res.stopReason === 'max_pages') notes.push(`Ophalen van ${a.name} gestopt na het maximale aantal pagina's.`);
    } catch (err) {
      if (collected.length > 0) {
        fetched.set(a.id, { txs: collected, complete: false });
        updateResumePoint(db, a.id, query.strategy === 'default' ? query.dateFrom : addDays(today, -(LOOKBACK_DAYS - 1)), false);
      }
      failure = err;
      break;
    }
    if (budgetHit) break;
  }

  // 2. Balances, with whatever budget is left.
  const balances = new Map<number, ParsedBalance>();
  if (!failure && !budgetHit) {
    for (const a of accounts) {
      if (!fetched.has(a.id)) continue;
      let res: EbBalance[] | typeof BUDGET_SPENT;
      try {
        res = await call((h) => client.getBalances(a.uid, h));
      } catch (err) {
        failure = err;
        break;
      }
      if (res === BUDGET_SPENT) break;
      const b = pickBalance(res, today, config.timeZone);
      if (b) balances.set(a.id, b);
    }
  }
  if (psuRejected) notes.push('De bank accepteerde de meegestuurde apparaatgegevens niet; er is zonder opgehaald (telt mee voor de daglimiet).');

  // 3. Store what we have, also when a later call failed.
  let newTransactions = 0;
  const data: ParsedAccountData[] = [];
  for (const orig of accounts) {
    const f = fetched.get(orig.id);
    if (!f) continue;
    if (f.txs.length === 0 && !f.complete && !balances.has(orig.id)) continue; // nothing usable fetched
    const a = adoptIbanFromTransactions(db, orig, f.txs);
    const mapped = mapEbTransactions(f.txs, a.iban);
    notes.push(...mapped.warnings);
    const txs: NormalizedTx[] = mapped.transactions;
    const b = balances.get(orig.id);
    data.push({
      ref: { kind: 'eb', key: a.hash ?? `uid:${a.uid}`, iban: a.iban, type: a.type, currency: a.currency, name: a.name },
      transactions: txs,
      // Only convert with a complete fetch: today's rows must all be in the batch.
      balances: b && f.complete ? [toEndOfDayBalance(b, txs, today)] : [],
      pendingComplete: f.complete,
    });
  }
  if (data.length > 0) {
    try {
      const ingestFn = ctx.ingestImpl ?? (await defaultIngest());
      const result = await ingestFn(db, data, { source: 'bank', connectionId: conn.id });
      newTransactions = result.rowsNew;
      notes.push(...result.warnings.slice(0, 3));
    } catch (err) {
      console.error('[bank] ingest failed', err);
      const message = `Opslaan van de banktransacties is mislukt: ${errorText(err)}`;
      run(db, 'UPDATE bank_connections SET last_error = ?, updated_at = ? WHERE id = ?', message, now.toISOString(), conn.id);
      return fail(message);
    }
  }

  if (failure) {
    if (isConsentEnded(failure)) {
      markConnectionExpired(db, conn.id, EXPIRED_MESSAGE, now);
      return { status: 'error', newTransactions, message: EXPIRED_MESSAGE };
    }
    if (isRateLimited(failure)) {
      const message = 'De bank weigert tijdelijk meer verzoeken (limiet bereikt). Bij de volgende geplande synchronisatie wordt het opnieuw geprobeerd.';
      run(db, 'UPDATE bank_connections SET last_error = ?, updated_at = ? WHERE id = ?', message, now.toISOString(), conn.id);
      return { status: 'rate_limited', newTransactions, message };
    }
    registerFailure(db, conn.id, now);
    const message = `Synchroniseren mislukt: ${errorText(failure)}`;
    run(db, 'UPDATE bank_connections SET last_error = ?, updated_at = ? WHERE id = ?', message, now.toISOString(), conn.id);
    return { status: 'error', newTransactions, message: [message, ...notes].join(' ') };
  }

  clearBackoff(db, conn.id);
  const allComplete = accounts.every((a) => fetched.get(a.id)?.complete === true);
  const historyDone = longest && allComplete;
  if (budgetHit && !allComplete) {
    const message = `${countText(newTransactions)} Niet alle transacties zijn opgehaald: de daglimiet van automatische verzoeken is bereikt.`;
    run(db, `UPDATE bank_connections SET last_sync_at = ?, last_error = ?, updated_at = ? WHERE id = ?`, now.toISOString(), message, now.toISOString(), conn.id);
    return { status: 'rate_limited', newTransactions, message };
  }
  run(
    db,
    `UPDATE bank_connections SET last_sync_at = ?, last_error = NULL, history_fetched = MAX(history_fetched, ?), updated_at = ? WHERE id = ?`,
    now.toISOString(), historyDone ? 1 : 0, now.toISOString(), conn.id,
  );
  return { status: 'ok', newTransactions, message: [countText(newTransactions), ...notes].join(' ') };
}

/**
 * Sync every active connection, one after another. Scheduled runs skip connections that are backing off
 * after errors. Returns one run per connection that was attempted.
 */
export async function syncAll(ctx: BankContext, trigger: SyncTrigger, psu?: Record<string, string> | null): Promise<SyncRunInfo[]> {
  const { db } = ctx;
  if (!ctx.bankClient && !bankConfigured(ctx.config).configured) return [];
  const now = nowOf(ctx);
  const conns = all<{ id: number }>(db, `SELECT id FROM bank_connections WHERE status = 'active' ORDER BY id`);
  const runs: SyncRunInfo[] = [];
  for (const c of conns) {
    if (trigger === 'scheduled') {
      const until = backoffUntil(db, c.id);
      if (until && until.getTime() > now.getTime()) {
        console.log(`[bank] connection ${c.id}: backing off after errors until ${until.toISOString()}`);
        continue;
      }
    }
    runs.push(await syncConnection(ctx, c.id, trigger, psu ?? null));
  }
  return runs;
}
