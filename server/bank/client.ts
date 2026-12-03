// Thin, typed client for the Enable Banking REST API (https://api.enablebanking.com).
// No retries here: callers (sync.ts) decide what an error means for budgets and connection state.
import { signEnableBankingJwt } from './jwt.ts';
import type {
  EbAspsp, EbAuthResponse, EbBalance, EbSession, EbSessionStatus, EbTransaction, EbTransactionQuery,
  EbTransactionsPage, PsuHeaders,
} from './types.ts';

export const EB_BASE_URL = 'https://api.enablebanking.com';
const TOKEN_TTL_SEC = 3600;
const TOKEN_RENEW_MARGIN_SEC = 300; // renew 5 minutes before expiry
export const MAX_TRANSACTION_PAGES = 200;

/** Error returned by Enable Banking (or the bank behind it). `code` is the textual error code when known. */
export class EnableBankingError extends Error {
  status: number;      // HTTP status, 0 for network errors/timeouts
  code: string;        // e.g. EXPIRED_SESSION, ASPSP_RATE_LIMIT_EXCEEDED, PSU_HEADER_NOT_PROVIDED, HTTP_500
  detail: unknown;
  raw: string;         // response body (truncated), used for defensive classification
  constructor(status: number, code: string, message: string, detail?: unknown, raw = '') {
    super(message);
    this.name = 'EnableBankingError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.raw = raw;
  }
}

/** Normalise 'CONSENT-INVALID' / 'consent_invalid' to 'CONSENT_INVALID'. */
function normCode(s: string): string {
  return s.trim().toUpperCase().replace(/[-\s]+/g, '_');
}

const CODE_LIKE = /^[A-Za-z][A-Za-z0-9_\-]{2,}$/;

/** Parse an error response body defensively ({ message, code, error, detail } or plain text). */
export function parseEbError(status: number, bodyText: string): EnableBankingError {
  const raw = bodyText.slice(0, 2000);
  let body: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch { /* not JSON */ }

  let code: string | null = null;
  for (const v of [body?.error, body?.code]) {
    if (typeof v === 'string' && CODE_LIKE.test(v.trim())) { code = normCode(v); break; }
  }
  if (!code) {
    // Some ASPSP errors only show their code inside the detail/message text.
    const m = /\b(EXPIRED_SESSION|CLOSED_SESSION|REVOKED_SESSION|CONSENT[-_](?:INVALID|EXPIRED)|ASPSP_RATE_LIMIT_EXCEEDED|ACCESS_EXCEEDED|PSU_HEADER_NOT_PROVIDED|PSU_HEADER_INVALID)\b/i.exec(raw);
    code = m ? normCode(m[1]) : `HTTP_${status}`;
  }

  let message = typeof body?.message === 'string' && body.message.trim() ? body.message.trim() : '';
  const detail = body?.detail;
  if (typeof detail === 'string' && detail.trim() && !message.includes(detail.trim())) {
    message = message ? `${message} (${detail.trim()})` : detail.trim();
  }
  if (!message) message = raw.trim() ? raw.trim().slice(0, 200) : `HTTP ${status}`;
  return new EnableBankingError(status, code, message, detail, raw);
}

const EXPIRED_CODES = new Set(['EXPIRED_SESSION', 'CLOSED_SESSION', 'REVOKED_SESSION', 'SESSION_DOES_NOT_EXIST', 'CONSENT_INVALID', 'CONSENT_EXPIRED']);
const RATE_LIMIT_CODES = new Set(['ASPSP_RATE_LIMIT_EXCEEDED', 'ACCESS_EXCEEDED', 'RATE_LIMIT_EXCEEDED']);

/** The consent ended (early): the connection must be re-authorised. */
export function isConsentEnded(err: unknown): boolean {
  if (!(err instanceof EnableBankingError)) return false;
  if (EXPIRED_CODES.has(err.code)) return true;
  return (err.status === 401 || err.status === 403) && /CONSENT[-_ ]?(INVALID|EXPIRED)|EXPIRED_SESSION|REVOKED_SESSION/i.test(err.raw);
}

export function isRateLimited(err: unknown): boolean {
  return err instanceof EnableBankingError && (err.status === 429 || RATE_LIMIT_CODES.has(err.code));
}

export function isPsuHeaderError(err: unknown): boolean {
  return err instanceof EnableBankingError && (err.code.startsWith('PSU_HEADER') || (err.status === 422 && /PSU[-_ ]?HEADER/i.test(err.raw)));
}

export interface EnableBankingClientOptions {
  appId: string;
  privateKeyPem: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Clock in milliseconds (tests). */
  now?: () => number;
  timeoutMs?: number;
}

type Query = Record<string, string | null | undefined>;

export class EnableBankingClient {
  private appId: string;
  private privateKeyPem: string;
  private baseUrl: string;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private timeoutMs: number;
  private token: { jwt: string; exp: number } | null = null;

  constructor(opts: EnableBankingClientOptions) {
    this.appId = opts.appId;
    this.privateKeyPem = opts.privateKeyPem;
    this.baseUrl = (opts.baseUrl ?? EB_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  /** Cached JWT, renewed 5 minutes before it expires. */
  private bearer(): string {
    const nowSec = Math.floor(this.now() / 1000);
    if (!this.token || nowSec >= this.token.exp - TOKEN_RENEW_MARGIN_SEC) {
      this.token = { jwt: signEnableBankingJwt(this.appId, this.privateKeyPem, nowSec, TOKEN_TTL_SEC), exp: nowSec + TOKEN_TTL_SEC };
    }
    return this.token.jwt;
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, opts: { query?: Query; body?: unknown; psu?: PsuHeaders | null } = {}): Promise<T> {
    let url = this.baseUrl + path;
    if (opts.query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.query)) if (v != null && v !== '') qs.set(k, v);
      const s = qs.toString();
      if (s) url += `?${s}`;
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${this.bearer()}`, Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.psu) Object.assign(headers, opts.psu);

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new EnableBankingError(0, timeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        timeout ? 'Enable Banking reageert niet (time-out)' : `Enable Banking is niet bereikbaar: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await res.text();
    if (!res.ok) throw parseEbError(res.status, text);
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new EnableBankingError(res.status, 'INVALID_RESPONSE', 'Onverwacht antwoord van Enable Banking (geen JSON)', undefined, text.slice(0, 2000));
    }
  }

  async getAspsps(country: string): Promise<EbAspsp[]> {
    const r = await this.request<{ aspsps?: EbAspsp[] }>('GET', '/aspsps', { query: { country } });
    return Array.isArray(r.aspsps) ? r.aspsps : [];
  }

  startAuth(p: { aspspName: string; country: string; redirectUrl: string; state: string; validUntil: string; psuType?: 'personal' | 'business' }): Promise<EbAuthResponse> {
    return this.request<EbAuthResponse>('POST', '/auth', {
      body: {
        access: { valid_until: p.validUntil },
        aspsp: { name: p.aspspName, country: p.country },
        state: p.state,
        redirect_url: p.redirectUrl,
        psu_type: p.psuType ?? 'personal',
      },
    });
  }

  createSession(code: string): Promise<EbSession> {
    return this.request<EbSession>('POST', '/sessions', { body: { code } });
  }

  getSession(id: string): Promise<EbSessionStatus> {
    return this.request<EbSessionStatus>('GET', `/sessions/${encodeURIComponent(id)}`);
  }

  async deleteSession(id: string): Promise<void> {
    await this.request<unknown>('DELETE', `/sessions/${encodeURIComponent(id)}`);
  }

  getAccountDetails(uid: string, psu?: PsuHeaders | null): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', `/accounts/${encodeURIComponent(uid)}/details`, { psu });
  }

  async getBalances(uid: string, psu?: PsuHeaders | null): Promise<EbBalance[]> {
    const r = await this.request<{ balances?: EbBalance[] }>('GET', `/accounts/${encodeURIComponent(uid)}/balances`, { psu });
    return Array.isArray(r.balances) ? r.balances : [];
  }

  /** One page of transactions. Use paginateTransactions / getAllTransactions to follow continuation keys. */
  async getTransactions(uid: string, q: EbTransactionQuery, psu?: PsuHeaders | null): Promise<EbTransactionsPage> {
    const r = await this.request<Partial<EbTransactionsPage>>('GET', `/accounts/${encodeURIComponent(uid)}/transactions`, {
      query: {
        date_from: q.dateFrom,
        date_to: q.dateTo,
        strategy: q.strategy,
        transaction_status: q.transactionStatus,
        continuation_key: q.continuationKey,
      },
      psu,
    });
    return { transactions: Array.isArray(r.transactions) ? r.transactions : [], continuation_key: r.continuation_key ?? null };
  }

  /** All pages with the same parameters (no budget control; sync.ts uses paginateTransactions directly). */
  getAllTransactions(uid: string, q: Omit<EbTransactionQuery, 'continuationKey'>, psu?: PsuHeaders | null, maxPages = MAX_TRANSACTION_PAGES): Promise<PaginateResult> {
    return paginateTransactions((key) => this.getTransactions(uid, { ...q, continuationKey: key ?? null }, psu), maxPages);
  }
}

export interface PaginateResult {
  transactions: EbTransaction[];
  pages: number;
  complete: boolean;
  /** Why pagination ended early: fetchPage returned null, a continuation key repeated, or the page cap was hit. */
  stopReason: 'stopped' | 'loop' | 'max_pages' | null;
}

/**
 * Follow continuation keys until none is returned. A page can be empty and still carry a key:
 * keep going with the same parameters. Guards against loops (repeated key) and runaway paging.
 * `fetchPage` may return null to stop early (e.g. the call budget is spent).
 */
export async function paginateTransactions(
  fetchPage: (continuationKey: string | undefined, pageIndex: number) => Promise<EbTransactionsPage | null>,
  maxPages = MAX_TRANSACTION_PAGES,
): Promise<PaginateResult> {
  const transactions: EbTransaction[] = [];
  const seen = new Set<string>();
  let key: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= maxPages) return { transactions, pages: page, complete: false, stopReason: 'max_pages' };
    const res = await fetchPage(key, page);
    if (!res) return { transactions, pages: page, complete: false, stopReason: 'stopped' };
    if (Array.isArray(res.transactions)) transactions.push(...res.transactions);
    const next = typeof res.continuation_key === 'string' && res.continuation_key ? res.continuation_key : null;
    if (!next) return { transactions, pages: page + 1, complete: true, stopReason: null };
    if (seen.has(next)) return { transactions, pages: page + 1, complete: false, stopReason: 'loop' };
    seen.add(next);
    key = next;
  }
}
