/* Service worker for Financiën (plain JS, not bundled). scripts/build.ts injects VERSION and PRECACHE.
 *
 * - App shell (index.html, hashed assets, manifest, icons): precached, cache-first, versioned cache.
 * - API cache: versioned by API_SCHEMA (not by app version, so offline data survives an ordinary update).
 * - GET /api/*: network-first; on network failure, a slow network (6 s) or a 502/503/504 from
 *   `tailscale serve` while the server is down, the last cached response is returned with
 *   'X-From-Cache: 1' and 'X-Cached-At'.
 * - Never cached: non-GET requests, /eb/* (bank callback), non-JSON API responses (CSV export).
 * - Navigations: network-first, falling back to the cached index.html (hash routing = one page).
 * - A new version waits until the page sends 'SKIP_WAITING' (the "Nieuwe versie beschikbaar" toast).
 */
const VERSION = '__VERSION__';
const PRECACHE = /*__PRECACHE__*/[];
const SHELL_CACHE = `shell-${VERSION}`;
// Bump API_SCHEMA when a cached API response would no longer fit the client (a field renamed or removed, a shape
// changed); activate then drops the older api-* caches. Adding a field needs no bump (the client is defensive).
const API_SCHEMA = 2;
const API_CACHE = `api-v${API_SCHEMA}`;
const NAV_TIMEOUT_MS = 4000;
const API_TIMEOUT_MS = 6000;
const TIMEOUT = Symbol('timeout');
const API_CACHE_MAX = 200; // entries; oldest are dropped first

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      // cache: 'reload' bypasses the HTTP cache so we never precache a stale index.html
      cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => (k.startsWith('shell-') && k !== SHELL_CACHE) || (k.startsWith('api-') && k !== API_CACHE))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) self.skipWaiting();
  if (data && data.type === 'CLEAR_API_CACHE') event.waitUntil(caches.delete(API_CACHE));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // never touch non-GET
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/eb/')) return; // bank callback must always hit the server

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirstApi(event));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(navigation(req));
    return;
  }
  event.respondWith(cacheFirst(req));
});

function isGatewayDown(res) {
  return res.status === 502 || res.status === 503 || res.status === 504;
}

/**
 * Network-first for GET /api/*. Falls back to the last cached copy when the network fails, when
 * `tailscale serve` answers 502/503/504 (server down), or when no answer arrives within
 * API_TIMEOUT_MS (a dropped Tailscale connection can hang for a minute before failing). After a
 * timeout the network request keeps running and still refreshes the cache.
 */
function networkFirstApi(event) {
  const req = event.request;
  const cachePromise = caches.open(API_CACHE);
  let stored = null;
  const network = fetch(req).then((res) => {
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.includes('application/json')) {
      const copy = res.clone(); // clone before the page starts reading the body
      stored = cachePromise.then((cache) => storeApi(cache, req, copy)).catch(() => {});
    }
    return res;
  });
  // Keep the worker alive until the copy is stored, also when we already answered from the cache.
  event.waitUntil(network.then(() => stored, () => null));

  const fromCache = async () => cachedApi(await cachePromise, req);
  const orGatewayFallback = async (res) => (isGatewayDown(res) ? (await fromCache()) || res : res);

  return (async () => {
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, API_TIMEOUT_MS, TIMEOUT); });
    try {
      const first = await Promise.race([network, timeout]);
      if (first !== TIMEOUT) return orGatewayFallback(first);
      const cached = await fromCache();
      if (cached) return cached;
      return orGatewayFallback(await network);
    } catch (err) {
      const cached = await fromCache();
      if (cached) return cached;
      return new Response(JSON.stringify({ error: 'Geen verbinding met de server' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Offline': '1' },
      });
    } finally {
      clearTimeout(timer);
    }
  })();
}

/** Store a copy stamped with the time it was fetched (shown in the offline banner), then trim. */
async function storeApi(cache, req, res) {
  const body = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  headers.set('X-Cached-At', new Date().toISOString());
  // Delete first so the entry moves to the end of the insertion order used for trimming
  await cache.delete(req);
  await cache.put(req, new Response(body, { status: res.status, statusText: res.statusText, headers }));
  const keys = await cache.keys();
  if (keys.length > API_CACHE_MAX) {
    await Promise.all(keys.slice(0, keys.length - API_CACHE_MAX).map((k) => cache.delete(k)));
  }
}

async function cachedApi(cache, req) {
  const hit = await cache.match(req);
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  headers.set('X-From-Cache', '1');
  return new Response(await hit.arrayBuffer(), { status: hit.status, statusText: hit.statusText, headers });
}

async function navigation(req) {
  try {
    const res = await withTimeout(fetch(req), NAV_TIMEOUT_MS);
    if (isGatewayDown(res)) {
      const shell = await caches.match('/index.html');
      if (shell) return shell;
    }
    return res;
  } catch (err) {
    const shell = await caches.match('/index.html');
    if (shell) return shell;
    return new Response('Offline en nog niet in de cache. Probeer het opnieuw zodra je verbinding hebt.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  const path = new URL(req.url).pathname;
  if (res.ok && (path.startsWith('/assets/') || path.startsWith('/icons/'))) {
    const cache = await caches.open(SHELL_CACHE);
    cache.put(req, res.clone());
  }
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
