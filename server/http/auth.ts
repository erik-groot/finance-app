import type { IncomingMessage } from 'node:http';
import type { Config } from '../config.ts';

export interface AuthResult {
  ok: boolean;
  login: string | null;
  name: string | null;
  reason?: string;
}

/**
 * Authenticate a request coming through `tailscale serve`.
 * - The Node server binds to 127.0.0.1 only; serve proxies tailnet HTTPS traffic to it.
 * - serve sets Tailscale-User-Login / Tailscale-User-Name and strips client-supplied copies.
 * - Tagged devices and Funnel traffic carry no identity headers -> rejected.
 */
export function authenticate(req: IncomingMessage, config: Config): AuthResult {
  const remote = req.socket.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!loopback) return { ok: false, login: null, name: null, reason: 'not-loopback' };

  const login = headerValue(req, 'tailscale-user-login');
  const name = headerValue(req, 'tailscale-user-name');

  if (!login) {
    // Dev mode only for direct local requests, never for traffic proxied by `tailscale serve`.
    if (config.devNoAuth && !req.headers['x-forwarded-for']) return { ok: true, login: null, name: null };
    return { ok: false, login: null, name: null, reason: 'no-tailscale-identity' };
  }
  if (config.allowedLogins.length > 0 && !config.allowedLogins.includes(login.toLowerCase())) {
    return { ok: false, login, name, reason: 'login-not-allowed' };
  }
  return { ok: true, login, name };
}

/**
 * DNS-rebinding guard: only accept requests addressed to this app's own host names. A rebinding page always
 * carries the attacker's host name, so it is refused even though its requests arrive from loopback.
 * Allowed: the PUBLIC_URL host, loopback names (any port), and - when PUBLIC_URL is unset - *.ts.net names
 * (Tailscale controls that DNS, so it cannot point to 127.0.0.1).
 */
export function isAllowedHost(req: IncomingMessage, config: Config): boolean {
  const hosts = [headerValue(req, 'host'), headerValue(req, 'x-forwarded-host')].filter((h): h is string => !!h);
  if (hosts.length === 0) return false;
  let publicHost: string | null = null;
  if (config.publicUrl) {
    try { publicHost = new URL(config.publicUrl).hostname.toLowerCase(); } catch { publicHost = null; }
  }
  return hosts.every((raw) => {
    const name = hostnameOf(raw.split(',')[0].trim().toLowerCase());
    if (name === null) return false;
    if (name === 'localhost' || name === '127.0.0.1' || name === '::1') return true;
    if (publicHost) return name === publicHost;
    return name.endsWith('.ts.net');
  });
}

function hostnameOf(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

function headerValue(req: IncomingMessage, name: string): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return s && s.trim() ? s.trim() : null;
}

/**
 * PSU headers for Enable Banking "user present" calls (not subject to the 4/day unattended limit).
 * Send all of them or none. Returns null when we cannot determine the user's IP.
 */
export function psuHeadersFrom(req: IncomingMessage): Record<string, string> | null {
  const fwd = req.headers['x-forwarded-for'];
  const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  if (!ip) return null;
  const ua = req.headers['user-agent'] ?? 'finance-app';
  return {
    'Psu-Ip-Address': ip,
    'Psu-User-Agent': String(ua).slice(0, 250),
    'Psu-Referer': '',
    'Psu-Accept': String(req.headers['accept'] ?? '*/*'),
    'Psu-Accept-Charset': 'utf-8',
    'Psu-Accept-Encoding': 'gzip, deflate, br',
    'Psu-Accept-Language': String(req.headers['accept-language'] ?? 'nl-NL'),
  };
}
