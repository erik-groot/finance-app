import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

/**
 * Serve the built PWA from `root` (dist/). Hashed assets under /assets/ are immutable;
 * index.html, sw.js and the manifest are never cached so updates roll out immediately.
 * Unknown non-file paths fall back to index.html (hash routing makes this rare).
 */
export function serveStatic(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const absRoot = resolve(root);
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(absRoot, rel));
  if (!file.startsWith(absRoot + sep) && file !== absRoot) return false;

  let target = file;
  if (!existsSync(target) || !statSync(target).isFile()) {
    if (extname(rel)) return false; // missing asset -> 404 by caller
    target = join(absRoot, 'index.html');
    if (!existsSync(target)) return false;
  }

  const ext = extname(target);
  const name = target.slice(absRoot.length).replaceAll(sep, '/');
  const immutable = name.startsWith('/assets/');
  const headers: Record<string, string | number> = {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': statSync(target).size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  if (name === '/sw.js') headers['Service-Worker-Allowed'] = '/';
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return true; }
  createReadStream(target).pipe(res);
  return true;
}
