// Bank connection status for the settings page, revoking a connection and manual account mapping.
import type { BankConnection, BankStatus } from '../../shared/types.ts';
import { dateInZone, daysBetween } from '../../shared/dates.ts';
import { all, get, run, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { EnableBankingError, isConsentEnded } from './client.ts';
import { bankConfigured, errorText, getBankClient, nowOf, redirectUrlOf, type BankContext } from './context.ts';
import { AUTH_STATE_MAX_AGE_MS, accountHash } from './flow.ts';
import { sessionAccountIban } from './map.ts';
import { rowToSyncRun } from './sync.ts';
import { nextRunAt } from './time.ts';
import type { EbSessionAccount } from './types.ts';

interface ConnRow {
  id: number;
  aspsp_name: string;
  session_id: string | null;
  status: BankConnection['status'];
  valid_until: string | null;
  accounts_json: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
}

function sessionAccounts(row: { accounts_json: string | null }): EbSessionAccount[] {
  try {
    const list = JSON.parse(row.accounts_json ?? 'null');
    return Array.isArray(list) ? list.filter((a) => a && typeof a.uid === 'string') : [];
  } catch {
    return [];
  }
}

function toConnection(db: Db, row: ConnRow, today: string, timeZone: string): BankConnection {
  let daysLeft: number | null = null;
  if ((row.status === 'active' || row.status === 'expired') && row.valid_until) {
    const end = new Date(row.valid_until);
    if (!Number.isNaN(end.getTime())) daysLeft = row.status === 'expired' ? 0 : Math.max(0, daysBetween(today, dateInZone(end, timeZone)));
  }
  const accounts = sessionAccounts(row).map((a) => {
    const local =
      get<{ id: number }>(db, 'SELECT id FROM accounts WHERE eb_connection_id = ? AND eb_account_uid = ?', row.id, a.uid)
      ?? get<{ id: number }>(db, 'SELECT id FROM accounts WHERE eb_identification_hash = ? ORDER BY id LIMIT 1', accountHash(a));
    const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim() : typeof a.product === 'string' && a.product.trim() ? a.product.trim() : null;
    return { uid: a.uid, iban: sessionAccountIban(a), name, accountId: local?.id ?? null };
  });
  return {
    id: row.id,
    aspspName: row.aspsp_name,
    status: row.status,
    validUntil: row.valid_until,
    daysLeft,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    accounts,
  };
}

function loadConnection(ctx: BankContext, id: number): BankConnection {
  const row = get<ConnRow>(ctx.db, 'SELECT * FROM bank_connections WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Bankkoppeling niet gevonden');
  return toConnection(ctx.db, row, dateInZone(nowOf(ctx), ctx.config.timeZone), ctx.config.timeZone);
}

/** Everything the bank settings page shows. Pending attempts older than 30 minutes are left out. */
export function bankStatus(ctx: BankContext): BankStatus {
  const { db, config } = ctx;
  const now = nowOf(ctx);
  const today = dateInZone(now, config.timeZone);
  const { configured, keyPresent } = bankConfigured(config);
  const staleBefore = new Date(now.getTime() - AUTH_STATE_MAX_AGE_MS).toISOString();
  const rows = all<ConnRow>(
    db,
    `SELECT * FROM bank_connections WHERE NOT (status = 'pending' AND created_at < ?) ORDER BY id DESC`,
    staleBefore,
  );
  const runs = all(db, 'SELECT * FROM sync_runs ORDER BY started_at DESC, id DESC LIMIT 10').map(rowToSyncRun);
  const hasActive = rows.some((r) => r.status === 'active');
  const next = configured && hasActive ? nextRunAt(config.syncTimes, config.timeZone, now) : null;
  return {
    configured,
    appId: config.enableBanking.appId,
    redirectUrl: redirectUrlOf(config),
    keyPresent,
    connections: rows.map((r) => toConnection(db, r, today, config.timeZone)),
    recentRuns: runs,
    nextScheduledSync: next ? next.toISOString() : null,
    scheduledTimes: [...config.syncTimes],
  };
}

/**
 * Disconnect: close the session at Enable Banking (best effort) and mark the connection revoked.
 * The local accounts and their history stay; they are matched again on a later re-link.
 */
export async function revokeConnection(ctx: BankContext, id: number): Promise<void> {
  const { db } = ctx;
  const row = get<ConnRow>(db, 'SELECT * FROM bank_connections WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Bankkoppeling niet gevonden');
  if (row.session_id && (row.status === 'active' || row.status === 'error')) {
    try {
      await getBankClient(ctx).deleteSession(row.session_id);
    } catch (err) {
      // Already gone at the bank (expired / unknown session) is fine; anything else is logged, the local
      // revoke still happens so no further syncs run.
      const gone = isConsentEnded(err) || (err instanceof EnableBankingError && err.status === 404);
      if (!gone) console.warn(`[bank] could not close session for connection ${id}: ${errorText(err)}`);
    }
  }
  const nowIso = nowOf(ctx).toISOString();
  transaction(db, () => {
    run(db, `UPDATE bank_connections SET status = 'revoked', auth_state = NULL, updated_at = ? WHERE id = ?`, nowIso, id);
    run(db, 'UPDATE accounts SET eb_account_uid = NULL, updated_at = ? WHERE eb_connection_id = ?', nowIso, id);
  });
}

/** Manually link a bank account (uid of this connection) to a local account. */
export function mapConnectionAccount(ctx: BankContext, connectionId: number, uid: string, accountId: number): BankConnection {
  const { db } = ctx;
  const row = get<ConnRow>(db, 'SELECT * FROM bank_connections WHERE id = ?', connectionId);
  if (!row) throw new HttpError(404, 'Bankkoppeling niet gevonden');
  const acc = sessionAccounts(row).find((a) => a.uid === uid);
  if (!acc) throw new HttpError(400, 'Deze bankrekening hoort niet bij deze koppeling');
  const target = get<{ id: number; iban: string | null }>(db, 'SELECT id, iban FROM accounts WHERE id = ?', accountId);
  if (!target) throw new HttpError(400, 'Rekening bestaat niet');

  const hash = accountHash(acc);
  const iban = sessionAccountIban(acc);
  const nowIso = nowOf(ctx).toISOString();
  transaction(db, () => {
    // Unlink whichever account had this bank account before.
    run(
      db,
      `UPDATE accounts SET eb_account_uid = NULL, eb_identification_hash = NULL, eb_connection_id = NULL, updated_at = ?
        WHERE id != ? AND (eb_identification_hash = ? OR (eb_connection_id = ? AND eb_account_uid = ?))`,
      nowIso, accountId, hash, connectionId, uid,
    );
    const fillIban = !target.iban && iban && !get(db, 'SELECT 1 AS x FROM accounts WHERE iban = ? AND id != ?', iban, accountId) ? iban : null;
    run(
      db,
      `UPDATE accounts SET eb_connection_id = ?, eb_account_uid = ?, eb_identification_hash = ?, iban = COALESCE(iban, ?), updated_at = ? WHERE id = ?`,
      connectionId, uid, hash, fillIban, nowIso, accountId,
    );
  });
  return loadConnection(ctx, connectionId);
}
