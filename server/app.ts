import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Config } from './config.ts';
import type { Db } from './db/db.ts';
import { authenticate, isAllowedHost } from './http/auth.ts';
import { HttpError, Router, sendJson, type RequestContext } from './http/router.ts';
import { serveStatic } from './http/static.ts';
import { registerRoutes } from './api/index.ts';

export interface AppContext {
  db: Db;
  config: Config;
  /** Replaces the global fetch for calls to outside services (tests). */
  fetchImpl?: typeof fetch;
}

/** Built PWA. DIST_DIR overrides it for dev checks against an alternative build (see scripts/build.ts). */
export const DIST_DIR = process.env.DIST_DIR ? resolve(process.env.DIST_DIR) : resolve(import.meta.dirname, '..', 'dist');

export function createApp(ctx: AppContext): { server: Server; router: Router } {
  const router = new Router();
  registerRoutes(router, ctx);

  const server = createServer((req, res) => {
    handle(req, res, router, ctx).catch((err) => {
      console.error('[http] unhandled', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Interne fout' });
      else res.end();
    });
  });
  return { server, router };
}

async function handle(req: IncomingMessage, res: ServerResponse, router: Router, ctx: AppContext): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const pathname = url.pathname;

  // Security headers for everything
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, version: ctx.config.version });
    return;
  }

  if (!isAllowedHost(req, ctx.config)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Onbekende host');
    return;
  }

  const auth = authenticate(req, ctx.config);
  if (!auth.ok) {
    if (pathname.startsWith('/api/')) sendJson(res, 403, { error: 'Geen toegang', details: auth.reason });
    else {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Geen toegang. Open deze app via Tailscale (tailscale serve).');
    }
    return;
  }

  const m = router.match(req.method ?? 'GET', pathname);
  if (m === 'method-not-allowed') {
    sendJson(res, 405, { error: 'Methode niet toegestaan' });
    return;
  }
  if (m) {
    const rc: RequestContext = { req, res, url, params: m.params, query: url.searchParams, user: { login: auth.login, name: auth.name } };
    try {
      const result = await m.handler(rc);
      if (result !== undefined && !res.headersSent) sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof HttpError) {
        if (!res.headersSent) sendJson(res, err.status, { error: err.message, details: err.details });
      } else {
        console.error(`[http] ${req.method} ${pathname} failed`, err);
        if (!res.headersSent) sendJson(res, 500, { error: err instanceof Error ? err.message : 'Interne fout' });
      }
    }
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Niet gevonden' });
    return;
  }
  if (serveStatic(req, res, DIST_DIR, pathname)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Niet gevonden');
}
