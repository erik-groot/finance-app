// Typed fetch wrapper for the same-origin JSON API, plus a tiny signal-backed query cache.
//
// - Errors throw ApiError with the server's Dutch message ({ error }).
// - Responses served by the service worker from its cache carry 'X-From-Cache: 1'; that flips the
//   global `offline` signal so the shell can show "Offline: laatst bijgewerkt …".
// - useQuery() caches by path (instant back-navigation) and revalidates whenever `dataVersion`
//   changes. Every mutation bumps `dataVersion`, so all mounted views refresh after a change.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Settings } from '../../shared/types.ts';
import { offline, setHideAmountsLocal } from './state.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;                     // JSON body
  raw?: BodyInit;                     // raw body (file upload)
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

const OFFLINE_MESSAGE = 'Geen verbinding met de server. Controleer je internetverbinding of Tailscale.';

function defaultMessage(status: number): string {
  if (status === 401 || status === 403) return 'Geen toegang. Open de app via Tailscale.';
  if (status === 404) return 'Niet gevonden';
  if (status === 413) return 'Het bestand is te groot';
  if (status === 502 || status === 503 || status === 504) return 'De server is niet bereikbaar. Probeer het zo opnieuw.';
  if (status >= 500) return 'Er ging iets mis op de server';
  return `Verzoek mislukt (${status})`;
}

function noteResponse(res: Response, method: string): void {
  if (method !== 'GET') return;
  if (res.headers.get('X-From-Cache') === '1') offline.value = { cachedAt: res.headers.get('X-Cached-At') };
  else if (res.headers.get('X-Offline') === '1') offline.value = offline.value ?? { cachedAt: null };
  else if (offline.value) offline.value = null;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) body = opts.raw;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'include', cache: 'no-store', signal: opts.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (method === 'GET') offline.value = offline.value ?? { cachedAt: null };
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  noteResponse(res, method);
  if (!res.ok) {
    let message = defaultMessage(res.status);
    try {
      const j = (await res.json()) as { error?: unknown };
      if (j && typeof j.error === 'string' && j.error) message = j.error;
    } catch { /* not JSON */ }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return (await res.json()) as T;
  return (await res.text()) as unknown as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Er ging iets mis';
}

// ---------- invalidation ----------

/** Bumped after every mutation; mounted queries revalidate when it changes. */
export const dataVersion = signal(0);

export function invalidate(): void {
  dataVersion.value++;
}

/** POST/PATCH/DELETE helper that invalidates all queries on success. */
export async function mutate<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const out = await request<T>(path, { method, body });
  invalidate();
  return out;
}

/** Build '/api/x?a=1&b=2', dropping undefined/null/'' values. */
export function apiPath(path: string, query: Record<string, string | number | boolean | null | undefined> = {}): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    qs.set(k, v === true ? '1' : String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

// ---------- query hook ----------

const cache = new Map<string, unknown>();
const CACHE_MAX = 80;

function remember(path: string, data: unknown): void {
  cache.delete(path);
  cache.set(path, data);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

export function peekCache<T>(path: string): T | undefined {
  return cache.get(path) as T | undefined;
}

/** Optimistically replace a cached value (e.g. after a PATCH) without waiting for revalidation. */
export function setCache<T>(path: string, update: (prev: T | undefined) => T | undefined): void {
  const next = update(cache.get(path) as T | undefined);
  if (next === undefined) cache.delete(path);
  else remember(path, next);
}

export interface QueryState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  /** True while `data` belongs to a previous path (kept on screen, dimmed, while the new one loads). */
  stale: boolean;
  reload: () => void;
}

interface InternalState<T> { path: string | null; data: T | undefined; dataPath: string | null; error: string | null; loading: boolean }

/**
 * Fetch JSON for `path` (null = skip). Keeps showing the previous data while a new path loads
 * (`keepPrevious`, default true) so charts hold their frame instead of flashing a skeleton.
 */
export function useQuery<T>(path: string | null, opts: { keepPrevious?: boolean; live?: boolean } = {}): QueryState<T> {
  const keepPrevious = opts.keepPrevious !== false;
  const version = opts.live === false ? 0 : dataVersion.value; // reading .value subscribes this component
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<InternalState<T>>(() => {
    const cached = path ? (cache.get(path) as T | undefined) : undefined;
    return { path, data: cached, dataPath: cached !== undefined ? path : null, error: null, loading: !!path };
  });
  const seq = useRef(0);

  useEffect(() => {
    if (!path) {
      setState({ path, data: undefined, dataPath: null, error: null, loading: false });
      return;
    }
    const mySeq = ++seq.current;
    const ctrl = new AbortController();
    setState((s) => {
      const cached = cache.get(path) as T | undefined;
      if (cached !== undefined) return { path, data: cached, dataPath: path, error: null, loading: true };
      if (keepPrevious && s.data !== undefined) return { ...s, path, error: null, loading: true };
      return { path, data: undefined, dataPath: null, error: null, loading: true };
    });
    request<T>(path, { signal: ctrl.signal })
      .then((data) => {
        if (mySeq !== seq.current) return;
        remember(path, data);
        setState({ path, data, dataPath: path, error: null, loading: false });
      })
      .catch((err: unknown) => {
        if (mySeq !== seq.current || (err instanceof DOMException && err.name === 'AbortError')) return;
        setState((s) => ({ ...s, path, error: errorMessage(err), loading: false }));
      });
    return () => ctrl.abort();
  }, [path, version, nonce]);

  const samePath = state.path === path;
  return {
    data: samePath || keepPrevious ? state.data : undefined,
    error: samePath ? state.error : null,
    loading: samePath ? state.loading : !!path,
    stale: state.dataPath !== path,
    reload: () => setNonce((n) => n + 1),
  };
}

// ---------- settings ----------

export const settings = signal<Settings | null>(null);

export async function loadSettings(): Promise<void> {
  try {
    const s = await request<Settings>('/api/settings');
    settings.value = s;
    setHideAmountsLocal(s.hideAmounts);
  } catch { /* offline: keep the cached local preference */ }
}

/** The switch "Huis en hypotheek meetellen"; every net-worth figure depends on it, so all queries reload. */
export async function setIncludeHousing(next: boolean): Promise<void> {
  settings.value = await mutate<Settings>('PATCH', '/api/settings', { includeHousing: next });
}

export async function toggleHideAmounts(): Promise<void> {
  const next = !document.documentElement.classList.contains('privacy');
  setHideAmountsLocal(next);
  try {
    settings.value = await request<Settings>('/api/settings', { method: 'PATCH', body: { hideAmounts: next } });
  } catch { /* the local preference still applies; it syncs on the next change */ }
}
