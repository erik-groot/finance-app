// Global UI state as signals: route, privacy mode, offline status, toasts, confirm dialog, SW update.
import { signal } from '@preact/signals';
import { todayLocal } from '../../shared/dates.ts';
import { parseHash, type Route } from './lib/route.ts';
import { pushToast, type Toast } from './lib/toast-list.ts';

// ---------- small storage helpers (private mode / blocked storage must never break the app) ----------

export function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function lsSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* storage unavailable */ }
}
export function lsGetJson<T>(key: string, fallback: T): T {
  const raw = lsGet(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

// ---------- router ----------

export const route = signal<Route>(parseHash(location.hash));

export function startRouter(): void {
  window.addEventListener('hashchange', () => {
    const prev = route.value;
    const next = parseHash(location.hash);
    route.value = next;
    if (next.path !== prev.path) window.scrollTo({ top: 0 });
  });
}

/** Go to a hash route ('#/transactions?x=1'). `replace` keeps the history entry (filter changes). */
export function navigate(hash: string, opts: { replace?: boolean } = {}): void {
  const h = hash.startsWith('#') ? hash : `#${hash}`;
  if (h === location.hash) return;
  if (opts.replace) {
    history.replaceState(history.state, '', h);
    route.value = parseHash(h);
  } else {
    location.hash = h;
  }
}

// ---------- today (refreshed when the app comes back to the foreground) ----------

export const today = signal<string>(todayLocal());

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    const t = todayLocal();
    if (t !== today.value) today.value = t;
  }
});

// ---------- privacy mode ----------

const LS_HIDE = 'fin.hideAmounts';
export const hideAmounts = signal<boolean>(lsGet(LS_HIDE) === '1');

/** Apply locally (class + cache). The server copy is synced by the caller. */
export function setHideAmountsLocal(v: boolean): void {
  hideAmounts.value = v;
  lsSet(LS_HIDE, v ? '1' : '0');
  document.documentElement.classList.toggle('privacy', v);
}

// ---------- glass appearance (Instellingen › Weergave › Glas) ----------

export type GlassMode = 'helder' | 'getint' | 'uit';
export const GLASS_MODES: GlassMode[] = ['helder', 'getint', 'uit'];
const LS_GLASS = 'fin.glass';
const asGlassMode = (v: string | null | undefined): GlassMode => (v === 'getint' || v === 'uit' ? v : 'helder');

/** Per-device glass mode. index.html sets <html data-glass> from the same key before first paint. */
export const glassMode = signal<GlassMode>(asGlassMode(lsGet(LS_GLASS)));

export function setGlassMode(mode: GlassMode): void {
  const m = asGlassMode(mode);
  glassMode.value = m;
  lsSet(LS_GLASS, m);
  document.documentElement.dataset.glass = m;
}

// ---------- offline / cached data ----------

/** Set when the last API response came from the service worker cache. */
export const offline = signal<{ cachedAt: string | null } | null>(null);

// ---------- toasts ----------

export type { Toast } from './lib/toast-list.ts';
export const toasts = signal<Toast[]>([]);
let toastSeq = 0;

/** Shows a toast. `tag` groups toasts that share one undo history: only the newest one keeps its action. */
export function toast(text: string, kind: Toast['kind'] = 'info', opts: { action?: Toast['action']; ms?: number; tag?: string } = {}): void {
  const id = ++toastSeq;
  toasts.value = pushToast(toasts.value, { id, text, kind, action: opts.action, tag: opts.tag });
  const ms = opts.ms ?? (kind === 'error' ? 6000 : 3500);
  if (ms > 0) setTimeout(() => dismissToast(id), ms);
}
export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

// ---------- confirm dialog ----------

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}
export const confirmRequest = signal<ConfirmRequest | null>(null);

export function confirmDialog(opts: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    confirmRequest.value?.resolve(false);
    confirmRequest.value = { ...opts, resolve };
  });
}

// ---------- service worker update ----------

export const updateReady = signal<ServiceWorker | null>(null);
