// Behaviour of the hand-written service worker (web/sw.js), run in a node:vm sandbox with an
// in-memory Cache API and a mocked fetch. No network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

const ORIGIN = 'https://finance.test';
const API = 'api-v2'; // web/sw.js API_SCHEMA
const SW_SOURCE = readFileSync(resolve(import.meta.dirname, '..', '..', 'web', 'sw.js'), 'utf8');

type ReqLike = string | { url: string; method?: string; mode?: string };
type FetchFn = (req: ReqLike) => Promise<Response>;
type Listener = (event: unknown) => void;

const keyOf = (r: ReqLike) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;

class MemCache {
  entries = new Map<string, { req: ReqLike; res: Response }>();
  fetchFn: () => FetchFn;
  constructor(fetchFn: () => FetchFn) { this.fetchFn = fetchFn; }
  async match(r: ReqLike): Promise<Response | undefined> {
    const e = this.entries.get(keyOf(r));
    return e ? e.res.clone() : undefined;
  }
  async put(r: ReqLike, res: Response): Promise<void> {
    const k = keyOf(r);
    this.entries.delete(k);
    this.entries.set(k, { req: r, res });
  }
  async addAll(reqs: ReqLike[]): Promise<void> {
    for (const r of reqs) await this.put(r, await this.fetchFn()(r));
  }
  async delete(r: ReqLike): Promise<boolean> {
    return this.entries.delete(keyOf(r));
  }
  async keys(): Promise<Array<{ url: string }>> {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
  async text(r: ReqLike): Promise<string | null> {
    const hit = await this.match(r);
    return hit ? hit.text() : null;
  }
}

class MemCacheStorage {
  caches = new Map<string, MemCache>();
  fetchFn: () => FetchFn;
  constructor(fetchFn: () => FetchFn) { this.fetchFn = fetchFn; }
  async open(name: string): Promise<MemCache> {
    let c = this.caches.get(name);
    if (!c) {
      c = new MemCache(this.fetchFn);
      this.caches.set(name, c);
    }
    return c;
  }
  async keys(): Promise<string[]> { return [...this.caches.keys()]; }
  async delete(name: string): Promise<boolean> { return this.caches.delete(name); }
  async match(r: ReqLike): Promise<Response | undefined> {
    for (const c of this.caches.values()) {
      const hit = await c.match(r);
      if (hit) return hit;
    }
    return undefined;
  }
}

interface Sw {
  listeners: Record<string, Listener>;
  caches: MemCacheStorage;
  setFetch: (f: FetchFn) => void;
  fetchCalls: string[];
  skipped: () => boolean;
}

const VERSION = 'test123';
const PRECACHE = ['/index.html', '/manifest.webmanifest', '/assets/app-ABC.js', '/assets/app-DEF.css'];

/** Load the worker with the placeholders filled in, as scripts/build.ts does. */
function loadSw(): Sw {
  const listeners: Record<string, Listener> = {};
  let fetchImpl: FetchFn = async () => { throw new TypeError('Failed to fetch'); };
  const fetchCalls: string[] = [];
  const fetchFn: FetchFn = (req) => {
    fetchCalls.push(keyOf(req));
    return fetchImpl(req);
  };
  const caches = new MemCacheStorage(() => fetchFn);
  let skipped = false;
  // Relative URLs need a base outside a real worker.
  class SwRequest extends Request {
    constructor(input: string | URL | Request, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, ORIGIN) : input, init);
    }
  }
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, fn: Listener) => { listeners[type] = fn; },
    clients: { claim: async () => {} },
    skipWaiting: () => { skipped = true; },
  };
  const source = SW_SOURCE
    .replace("'__VERSION__'", JSON.stringify(VERSION))
    .replace('/*__PRECACHE__*/[]', JSON.stringify(PRECACHE));
  const context = vm.createContext({
    self, caches, fetch: fetchFn, Response, Headers, Request: SwRequest, URL, console,
    // Compress the worker's timeouts (4-6 s) so the tests stay fast.
    setTimeout: (fn: (...a: unknown[]) => void, ms: number, ...args: unknown[]) => setTimeout(fn, Math.min(ms, 25), ...args),
    clearTimeout,
  });
  vm.runInContext(source, context, { filename: 'sw.js' });
  return { listeners, caches, setFetch: (f) => { fetchImpl = f; }, fetchCalls, skipped: () => skipped };
}

interface DispatchResult { res: Response | null; responded: boolean }

async function dispatchFetch(sw: Sw, req: { url: string; method?: string; mode?: string }): Promise<DispatchResult> {
  let responded: Promise<Response> | null = null;
  const waits: Array<Promise<unknown>> = [];
  const event = {
    request: { method: 'GET', mode: 'cors', ...req, url: keyOf(req.url) },
    respondWith: (p: Response | Promise<Response>) => { responded = Promise.resolve(p); },
    waitUntil: (p: Promise<unknown>) => { waits.push(p); },
  };
  sw.listeners.fetch(event);
  const res = responded ? await responded : null;
  await Promise.all(waits);
  return { res, responded: responded !== null };
}

async function lifecycle(sw: Sw, type: 'install' | 'activate'): Promise<void> {
  const waits: Array<Promise<unknown>> = [];
  sw.listeners[type]({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

test('install precaches the app shell into a versioned cache; activate drops old shells and old API schemas', async () => {
  const sw = loadSw();
  sw.setFetch(async (r) => new Response(`body of ${keyOf(r)}`));
  await lifecycle(sw, 'install');
  const shell = await sw.caches.open(`shell-${VERSION}`);
  assert.deepEqual((await shell.keys()).map((k) => new URL(k.url).pathname).sort(), [...PRECACHE].sort());

  await sw.caches.open('shell-oldversion');
  await sw.caches.open('api-v1');
  await sw.caches.open(API);
  await lifecycle(sw, 'activate');
  assert.deepEqual((await sw.caches.keys()).sort(), [API, `shell-${VERSION}`]);
});

test('GET /api: network first, and a fresh JSON copy is stored with X-Cached-At', async () => {
  const sw = loadSw();
  sw.setFetch(async () => json({ total: 1 }));
  const { res } = await dispatchFetch(sw, { url: '/api/dashboard' });
  assert.ok(res);
  assert.deepEqual(await res.json(), { total: 1 });
  assert.equal(res.headers.get('X-From-Cache'), null);
  const api = await sw.caches.open(API);
  const stored = await api.match('/api/dashboard');
  assert.ok(stored);
  assert.ok(stored.headers.get('X-Cached-At'), 'stored copy is stamped');
});

test('GET /api offline: the last cached copy is served with X-From-Cache: 1', async () => {
  const sw = loadSw();
  sw.setFetch(async () => json({ total: 42 }));
  await dispatchFetch(sw, { url: '/api/dashboard' });

  sw.setFetch(async () => { throw new TypeError('Failed to fetch'); });
  const { res } = await dispatchFetch(sw, { url: '/api/dashboard' });
  assert.ok(res);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-From-Cache'), '1');
  assert.ok(res.headers.get('X-Cached-At'));
  assert.deepEqual(await res.json(), { total: 42 });
});

test('GET /api while the server is down behind tailscale serve (502) falls back to the cache', async () => {
  const sw = loadSw();
  sw.setFetch(async () => json({ v: 'old' }));
  await dispatchFetch(sw, { url: '/api/accounts' });
  sw.setFetch(async () => new Response('Bad Gateway', { status: 502 }));
  const { res } = await dispatchFetch(sw, { url: '/api/accounts' });
  assert.ok(res);
  assert.equal(res.headers.get('X-From-Cache'), '1');
  assert.deepEqual(await res.json(), { v: 'old' });

  // Without a cached copy the 502 goes through unchanged.
  const other = await dispatchFetch(sw, { url: '/api/rules' });
  assert.equal(other.res?.status, 502);
});

test('GET /api offline without a cached copy: 503 JSON with a Dutch error and X-Offline', async () => {
  const sw = loadSw();
  const { res } = await dispatchFetch(sw, { url: '/api/transactions?limit=100' });
  assert.ok(res);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('X-Offline'), '1');
  const body = (await res.json()) as { error: string };
  assert.match(body.error, /Geen verbinding/);
});

test('GET /api on a hanging network: the cache answers after the timeout and the late response still refreshes it', async () => {
  const sw = loadSw();
  sw.setFetch(async () => json({ n: 1 }));
  await dispatchFetch(sw, { url: '/api/dashboard' });

  let release: (r: Response) => void = () => {};
  sw.setFetch(() => new Promise<Response>((r) => { release = r; }));
  let responded: Promise<Response> | null = null;
  const waits: Array<Promise<unknown>> = [];
  sw.listeners.fetch({
    request: { method: 'GET', mode: 'cors', url: `${ORIGIN}/api/dashboard` },
    respondWith: (p: Promise<Response>) => { responded = p; },
    waitUntil: (p: Promise<unknown>) => { waits.push(p); },
  });
  assert.ok(responded);
  const res = await (responded as Promise<Response>);
  assert.equal(res.headers.get('X-From-Cache'), '1');
  assert.deepEqual(await res.json(), { n: 1 });

  release(json({ n: 2 }));
  await Promise.all(waits);
  const api = await sw.caches.open(API);
  assert.equal(await api.text('/api/dashboard'), JSON.stringify({ n: 2 }));
});

test('never cached: non-GET requests, the bank callback and non-JSON API responses', async () => {
  const sw = loadSw();
  sw.setFetch(async () => json({ ok: true }));
  const post = await dispatchFetch(sw, { url: '/api/import', method: 'POST' });
  assert.equal(post.responded, false, 'POST is left to the browser');
  const callback = await dispatchFetch(sw, { url: '/eb/callback?code=x&state=y' });
  assert.equal(callback.responded, false, '/eb/callback is left to the browser');

  sw.setFetch(async () => new Response('a;b\n1;2\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8' } }));
  const csv = await dispatchFetch(sw, { url: '/api/export/transactions.csv' });
  assert.equal(await csv.res?.text(), 'a;b\n1;2\n');
  const api = await sw.caches.open(API);
  assert.equal(await api.match('/api/export/transactions.csv'), undefined);

  const foreign = await dispatchFetch(sw, { url: 'https://example.com/x.js' });
  assert.equal(foreign.responded, false, 'cross-origin requests are not intercepted');
});

test('navigations fall back to the cached index.html when offline or when the gateway is down', async () => {
  const sw = loadSw();
  sw.setFetch(async (r) => new Response(`shell:${new URL(keyOf(r)).pathname}`, { headers: { 'Content-Type': 'text/html' } }));
  await lifecycle(sw, 'install');

  sw.setFetch(async () => new Response('<live>', { headers: { 'Content-Type': 'text/html' } }));
  assert.equal(await (await dispatchFetch(sw, { url: '/', mode: 'navigate' })).res?.text(), '<live>');

  sw.setFetch(async () => { throw new TypeError('offline'); });
  assert.equal(await (await dispatchFetch(sw, { url: '/', mode: 'navigate' })).res?.text(), 'shell:/index.html');

  sw.setFetch(async () => new Response('Bad Gateway', { status: 504 }));
  assert.equal(await (await dispatchFetch(sw, { url: '/', mode: 'navigate' })).res?.text(), 'shell:/index.html');
});

test('static assets are cache-first; new icons/assets are added to the shell cache', async () => {
  const sw = loadSw();
  sw.setFetch(async (r) => new Response(`v1:${new URL(keyOf(r)).pathname}`));
  await lifecycle(sw, 'install');

  sw.setFetch(async () => { throw new TypeError('offline'); });
  sw.fetchCalls.length = 0;
  const hit = await dispatchFetch(sw, { url: '/assets/app-ABC.js' });
  assert.equal(await hit.res?.text(), 'v1:/assets/app-ABC.js');
  assert.equal(sw.fetchCalls.length, 0, 'served without touching the network');

  sw.setFetch(async () => new Response('png-bytes'));
  await dispatchFetch(sw, { url: '/icons/extra.png' });
  const shell = await sw.caches.open(`shell-${VERSION}`);
  assert.equal(await shell.text('/icons/extra.png'), 'png-bytes');
});

test("a waiting worker activates on the page's SKIP_WAITING message (object or string form)", () => {
  const a = loadSw();
  a.listeners.message({ data: { type: 'SKIP_WAITING' }, waitUntil: () => {} });
  assert.equal(a.skipped(), true);
  const b = loadSw();
  b.listeners.message({ data: 'SKIP_WAITING', waitUntil: () => {} });
  assert.equal(b.skipped(), true);
  const c = loadSw();
  c.listeners.message({ data: { type: 'SOMETHING_ELSE' }, waitUntil: () => {} });
  assert.equal(c.skipped(), false);
});
