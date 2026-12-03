// CSRF protection for state-changing requests. `tailscale serve` adds the identity headers to every request
// from the user's device, including background requests that a malicious web page makes, so identity alone
// does not prove the request came from this app.
import type { IncomingMessage } from 'node:http';
import type { Config } from '../config.ts';
import { HttpError } from '../http/router.ts';

function header(req: IncomingMessage, name: string): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return s && s.trim() ? s.trim() : null;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Origins this app is served under: PUBLIC_URL, plus whatever host the request was addressed to
 * (Host / X-Forwarded-Host, which `tailscale serve` passes through).
 */
function allowedOrigins(req: IncomingMessage, config: Config): Set<string> {
  const out = new Set<string>();
  if (config.publicUrl) {
    const o = originOf(config.publicUrl);
    if (o) out.add(o);
  }
  for (const h of [header(req, 'host'), header(req, 'x-forwarded-host')]) {
    if (!h) continue;
    for (const host of h.split(',').map((s) => s.trim()).filter(Boolean)) {
      for (const scheme of ['https', 'http']) {
        const o = originOf(`${scheme}://${host}`);
        if (o) out.add(o);
      }
    }
  }
  return out;
}

/**
 * Refuse state-changing requests that a browser marks as coming from another site.
 * - Sec-Fetch-Site (all current browsers): only 'same-origin' and 'none' (user typed/bookmarked) pass.
 * - Otherwise the Origin header must be one of ours.
 * - Requests without either header are not from a browser page (curl, scripts on the tailnet) and pass.
 */
export function assertSameOrigin(req: IncomingMessage, config: Config): void {
  const site = header(req, 'sec-fetch-site');
  if (site) {
    if (site === 'same-origin' || site === 'none') return;
    console.warn(`[http] refused ${req.method} ${req.url}: Sec-Fetch-Site=${site}`);
    throw new HttpError(403, 'Verzoek geweigerd: het komt niet van deze app');
  }
  const origin = header(req, 'origin');
  if (!origin) return;
  if (origin !== 'null' && allowedOrigins(req, config).has(origin)) return;
  console.warn(`[http] refused ${req.method} ${req.url}: Origin=${origin}`);
  throw new HttpError(403, 'Verzoek geweigerd: het komt niet van deze app');
}
