// Linking a bank through Enable Banking: start the authorisation, handle the browser callback,
// link the bank's accounts to local accounts and run the initial (full history) sync.
import { randomBytes } from 'node:crypto';
import type { AccountType } from '../../shared/types.ts';
import { all, get, run, transaction, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { errorText, findAspsp, getBankClient, nowOf, requireRedirectUrl, saveAspspInfo, type BankContext } from './context.ts';
import { sessionAccountIban } from './map.ts';
import { syncConnection } from './sync.ts';
import type { EbSessionAccount } from './types.ts';

/** The state of a pending authorisation is only accepted this long. */
export const AUTH_STATE_MAX_AGE_MS = 30 * 60_000;
const MAX_CONSENT_SEC = 180 * 86_400;
const DEFAULT_CONSENT_SEC = 90 * 86_400; // when the ASPSP does not state a maximum
const CONSENT_SAFETY_SEC = 3600;

/** valid_until: now + min(ASPSP maximum, 180 days) − 1 hour, as an ISO string. */
export function consentValidUntil(now: Date, maximumConsentValiditySec: number | null | undefined): string {
  const max = typeof maximumConsentValiditySec === 'number' && maximumConsentValiditySec > 0 ? maximumConsentValiditySec : DEFAULT_CONSENT_SEC;
  const sec = Math.max(CONSENT_SAFETY_SEC, Math.min(max, MAX_CONSENT_SEC) - CONSENT_SAFETY_SEC);
  return new Date(now.getTime() + sec * 1000).toISOString();
}

/**
 * Create a pending connection and ask Enable Banking for the bank's authorisation URL. The user opens
 * that URL in a real browser, accepts the Enable Banking terms and approves in the bank app.
 */
export async function startBankAuth(ctx: BankContext, aspspName = 'Rabobank'): Promise<{ url: string }> {
  const { db } = ctx;
  const client = getBankClient(ctx);
  const redirectUrl = requireRedirectUrl(ctx.config);
  const now = nowOf(ctx);

  let aspsps;
  try {
    aspsps = await client.getAspsps('NL');
  } catch (err) {
    throw new HttpError(502, `De lijst met banken kon niet worden opgehaald bij Enable Banking: ${errorText(err)}`);
  }
  const aspsp = findAspsp(aspsps, aspspName);
  if (!aspsp) throw new HttpError(400, `${aspspName} is niet gevonden bij Enable Banking (Nederland).`);
  const info = saveAspspInfo(db, aspsp, now);

  const state = randomBytes(32).toString('hex');
  const validUntil = consentValidUntil(now, info.maximumConsentValidity);
  const psuType = info.psuTypes.length > 0 && !info.psuTypes.includes('personal') ? info.psuTypes[0] : 'personal';
  const nowIso = now.toISOString();

  // Abandoned attempts are useless once their state has expired.
  run(db, `DELETE FROM bank_connections WHERE status = 'pending' AND created_at < ?`, new Date(now.getTime() - AUTH_STATE_MAX_AGE_MS).toISOString());
  const id = run(
    db,
    `INSERT INTO bank_connections (aspsp_name, aspsp_country, status, auth_state, valid_until, created_at, updated_at)
     VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
    aspsp.name, info.country, state, validUntil, nowIso, nowIso,
  ).lastInsertRowid;

  try {
    const auth = await client.startAuth({ aspspName: aspsp.name, country: info.country, redirectUrl, state, validUntil, psuType: psuType === 'business' ? 'business' : 'personal' });
    if (typeof auth?.url !== 'string' || !/^https:\/\//i.test(auth.url)) throw new Error('geen geldige autorisatie-URL ontvangen');
    return { url: auth.url };
  } catch (err) {
    run(db, 'DELETE FROM bank_connections WHERE id = ?', id);
    throw new HttpError(502, `Enable Banking kon het koppelen niet starten: ${errorText(err)}`);
  }
}

interface PendingRow { id: number; aspsp_name: string; created_at: string; valid_until: string | null }

/**
 * The bank redirected back with ?code=&state=. Validates the state (single use, at most 30 minutes old),
 * creates the session, links accounts and runs the initial sync (full history). Waits up to
 * `ctx.callbackWaitMs` (25 s) for that sync; a longer sync continues in the background.
 * `psu`: PSU headers of the callback request (the user is present), see psuHeadersFrom().
 */
export async function handleBankCallback(ctx: BankContext, code: string, state: string, psu?: Record<string, string> | null): Promise<{ connectionId: number }> {
  const { db } = ctx;
  const now = nowOf(ctx);
  if (!code || !state) throw new HttpError(400, 'Ongeldige terugkoppeling van de bank. Probeer opnieuw te koppelen.');

  const conn = get<PendingRow>(db, `SELECT id, aspsp_name, created_at, valid_until FROM bank_connections WHERE status = 'pending' AND auth_state = ?`, state);
  if (!conn) throw new HttpError(400, 'Deze koppelpoging is onbekend of al gebruikt. Start het koppelen opnieuw vanuit de app.');
  // The state is single use.
  run(db, 'UPDATE bank_connections SET auth_state = NULL, updated_at = ? WHERE id = ?', now.toISOString(), conn.id);

  const markError = (message: string) =>
    run(db, `UPDATE bank_connections SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`, message, nowOf(ctx).toISOString(), conn.id);

  const age = now.getTime() - Date.parse(conn.created_at);
  if (!(age >= 0 && age <= AUTH_STATE_MAX_AGE_MS)) {
    markError('Koppelpoging verlopen');
    throw new HttpError(400, 'Deze koppelpoging is verlopen (langer dan 30 minuten geleden gestart). Start het koppelen opnieuw.');
  }

  const client = getBankClient(ctx);
  let session;
  try {
    session = await client.createSession(code);
  } catch (err) {
    const message = `Koppelen mislukt: ${errorText(err)}`;
    markError(message);
    throw new HttpError(502, message);
  }
  if (!session || typeof session.session_id !== 'string' || !session.session_id || !Array.isArray(session.accounts)) {
    const message = 'Koppelen mislukt: onverwacht antwoord van Enable Banking.';
    markError(message);
    throw new HttpError(502, message);
  }
  const accounts = session.accounts.filter((a) => a && typeof a.uid === 'string' && a.uid);
  const sessionId = session.session_id;
  const validUntil = session.access?.valid_until || conn.valid_until;

  const superseded = transaction(db, () => {
    run(
      db,
      `UPDATE bank_connections SET session_id = ?, status = 'active', valid_until = ?, accounts_json = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
      sessionId, validUntil, JSON.stringify(accounts), now.toISOString(), conn.id,
    );
    linkSessionAccounts(db, conn.id, accounts, conn.aspsp_name, now);
    return supersedeConnections(db, conn.id, conn.aspsp_name, accounts.map(accountHash), now);
  });

  // Close the sessions we replaced (best effort; they are already revoked locally).
  await Promise.allSettled(superseded.map(async (sid) => {
    try {
      await client.deleteSession(sid);
    } catch (err) {
      console.warn(`[bank] could not close replaced session: ${errorText(err)}`);
    }
  }));

  const sync = syncConnection(ctx, conn.id, 'initial', psu ?? null).catch((err) => {
    console.error('[bank] initial sync failed', err);
    return null;
  });
  const waitMs = ctx.callbackWaitMs ?? 25_000;
  if (Number.isFinite(waitMs)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([sync, new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, waitMs)); })]);
    clearTimeout(timer);
  } else {
    await sync;
  }
  return { connectionId: conn.id };
}

export function accountHash(a: EbSessionAccount): string {
  return typeof a.identification_hash === 'string' && a.identification_hash ? a.identification_hash : `uid:${a.uid}`;
}

function accountType(a: EbSessionAccount): AccountType {
  switch ((a.cash_account_type ?? '').toUpperCase()) {
    case 'SVGS': return 'savings';
    case 'CARD': return 'credit_card';
    case 'LOAN': return 'loan';
    default: return 'checking';
  }
}

const TYPE_LABEL: Partial<Record<AccountType, string>> = { checking: 'Betaalrekening', savings: 'Spaarrekening', credit_card: 'Creditcard', loan: 'Lening' };

/** 'Rabo Betaalrekening ...1234' (the IBAN's last four digits). */
export function defaultAccountName(a: EbSessionAccount, iban: string | null, institution: string): string {
  const label = TYPE_LABEL[accountType(a)] ?? 'Rekening';
  const prefix = institution.toLowerCase() === 'rabobank' ? `Rabo ${label}` : `${institution} ${label.toLowerCase()}`;
  if (iban) return `${prefix} ...${iban.slice(-4)}`;
  const product = typeof a.product === 'string' ? a.product.trim() : '';
  return product ? `${prefix} (${product.slice(0, 60)})` : prefix;
}

/**
 * Link the session's accounts to local accounts: by identification_hash (stable across re-consents), then
 * by IBAN, else create a new account. Stores eb_connection_id, eb_account_uid and eb_identification_hash.
 */
export function linkSessionAccounts(db: Db, connectionId: number, accounts: EbSessionAccount[], institution: string, now: Date): number[] {
  const ids: number[] = [];
  const nowIso = now.toISOString();
  for (const a of accounts) {
    const hash = accountHash(a);
    const iban = sessionAccountIban(a);
    let local = get<{ id: number; iban: string | null }>(db, 'SELECT id, iban FROM accounts WHERE eb_identification_hash = ? ORDER BY id LIMIT 1', hash);
    if (!local && iban) local = get<{ id: number; iban: string | null }>(db, 'SELECT id, iban FROM accounts WHERE iban = ?', iban);
    if (!local) {
      const id = run(
        db,
        `INSERT INTO accounts (name, type, institution, iban, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        defaultAccountName(a, iban, institution), accountType(a), institution, iban, (a.currency || 'EUR').toUpperCase(), nowIso, nowIso,
      ).lastInsertRowid;
      local = { id, iban };
    }
    // One local account per bank account.
    run(db, `UPDATE accounts SET eb_identification_hash = NULL, eb_account_uid = NULL WHERE eb_identification_hash = ? AND id != ?`, hash, local.id);
    const fillIban = !local.iban && iban && !get(db, 'SELECT 1 AS x FROM accounts WHERE iban = ? AND id != ?', iban, local.id) ? iban : null;
    run(
      db,
      `UPDATE accounts SET eb_connection_id = ?, eb_account_uid = ?, eb_identification_hash = ?, iban = COALESCE(iban, ?), updated_at = ? WHERE id = ?`,
      connectionId, a.uid, hash, fillIban, nowIso, local.id,
    );
    ids.push(local.id);
  }
  return ids;
}

/**
 * Re-authorising gives a new session. Older active connections of the same bank that cover any of the same
 * accounts are marked revoked. Returns their session ids so they can be closed at Enable Banking.
 */
function supersedeConnections(db: Db, newId: number, aspspName: string, hashes: string[], now: Date): string[] {
  const wanted = new Set(hashes);
  const out: string[] = [];
  const olds = all<{ id: number; session_id: string | null; accounts_json: string | null }>(
    db,
    `SELECT id, session_id, accounts_json FROM bank_connections WHERE id != ? AND status = 'active' AND aspsp_name = ?`,
    newId, aspspName,
  );
  for (const old of olds) {
    let overlaps = true; // unknown accounts: assume it is the same login
    try {
      const list = JSON.parse(old.accounts_json ?? 'null') as EbSessionAccount[] | null;
      if (Array.isArray(list) && list.length > 0) overlaps = list.some((a) => a && wanted.has(accountHash(a)));
    } catch { /* keep assumption */ }
    if (!overlaps) continue;
    run(db, `UPDATE bank_connections SET status = 'revoked', auth_state = NULL, updated_at = ? WHERE id = ?`, now.toISOString(), old.id);
    if (old.session_id) out.push(old.session_id);
  }
  return out;
}
