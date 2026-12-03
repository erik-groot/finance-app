// Shared plumbing for the bank module: configuration checks, the (cached) Enable Banking client,
// ASPSP metadata and test seams. Functions take a BankContext, which is an AppContext with optional
// overrides, so the API layer can pass its plain AppContext.
import { constants, accessSync, readFileSync, statSync } from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import type { AppContext } from '../app.ts';
import type { Config } from '../config.ts';
import type { IngestOptions, IngestResult, ParsedAccountData } from '../contracts.ts';
import { getSetting, setSetting, type Db } from '../db/db.ts';
import { HttpError } from '../http/router.ts';
import { EnableBankingClient, EnableBankingError } from './client.ts';
import type { EbAspsp } from './types.ts';

export type IngestFn = (db: Db, data: ParsedAccountData[], opts: IngestOptions) => IngestResult | Promise<IngestResult>;

export interface BankContext extends AppContext {
  /** Use this client instead of building one from the configuration (tests). */
  bankClient?: EnableBankingClient;
  /** fetch used when building a client (tests: a fake Enable Banking). */
  fetchImpl?: typeof fetch;
  /** Clock (tests). */
  now?: () => Date;
  /** Ledger ingest override (tests). Defaults to server/ledger/ingest.ts. */
  ingestImpl?: IngestFn;
  /** How long the bank callback waits for the initial sync before redirecting (default 25 s). */
  callbackWaitMs?: number;
}

export function nowOf(ctx: { now?: () => Date }): Date {
  return ctx.now ? ctx.now() : new Date();
}

export function keyReadable(keyPath: string): boolean {
  try {
    accessSync(keyPath, constants.R_OK);
    return statSync(keyPath).isFile();
  } catch {
    return false;
  }
}

/** Enable Banking is usable when an application id is set and the private key file is readable. */
export function bankConfigured(config: Config): { configured: boolean; keyPresent: boolean } {
  const keyPresent = keyReadable(config.enableBanking.keyPath);
  return { configured: !!config.enableBanking.appId && keyPresent, keyPresent };
}

/** Redirect URL to register in the Enable Banking control panel. */
export function redirectUrlOf(config: Config): string | null {
  return config.publicUrl ? `${config.publicUrl}/eb/callback` : null;
}

export function requireRedirectUrl(config: Config): string {
  const url = redirectUrlOf(config);
  if (!url) {
    throw new HttpError(400,
      'PUBLIC_URL is niet ingesteld in .env. De bank stuurt je na het inloggen terug naar PUBLIC_URL/eb/callback; '
      + 'zet PUBLIC_URL op het Tailscale-adres van deze app (bijvoorbeeld https://mac-mini.tailnet.ts.net:8445) en herstart de app.');
  }
  return url;
}

let cached: { key: string; client: EnableBankingClient } | null = null;

/** The Enable Banking client. Throws a Dutch HttpError(400) when the app id or key is missing or unusable. */
export function getBankClient(ctx: BankContext): EnableBankingClient {
  if (ctx.bankClient) return ctx.bankClient;
  const { appId, keyPath } = ctx.config.enableBanking;
  if (!appId) throw new HttpError(400, 'De bankkoppeling is nog niet ingesteld: vul ENABLE_BANKING_APP_ID in .env in en herstart de app.');
  if (!keyReadable(keyPath)) throw new HttpError(400, 'De privésleutel van Enable Banking is niet gevonden. Zet het .pem-bestand op de plek van ENABLE_BANKING_KEY_PATH.');

  const cacheKey = `${appId}|${keyPath}|${statSync(keyPath).mtimeMs}`;
  if (!ctx.fetchImpl && !ctx.now && cached?.key === cacheKey) return cached.client;

  const pem = readFileSync(keyPath, 'utf8');
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'rsa') throw new Error('not rsa');
  } catch {
    throw new HttpError(400, 'De privésleutel van Enable Banking kan niet worden gelezen. Gebruik het RSA-sleutelbestand (.pem) uit het Enable Banking control panel.');
  }
  const now = ctx.now;
  const client = new EnableBankingClient({
    appId,
    privateKeyPem: pem,
    fetchImpl: ctx.fetchImpl,
    now: now ? () => now().getTime() : undefined,
  });
  // Only the production client is cached (keeps its JWT across calls); test clients are per context.
  if (!ctx.fetchImpl && !now) cached = { key: cacheKey, client };
  return client;
}

/** Short Dutch description of an error for run messages / last_error. */
export function errorText(err: unknown): string {
  if (err instanceof EnableBankingError) return err.message || err.code;
  if (err instanceof Error) return err.message;
  return String(err);
}

// ---------- ASPSP metadata (required PSU headers, maximum consent validity) ----------

export interface AspspInfo {
  name: string;
  country: string;
  maximumConsentValidity: number | null; // seconds
  requiredPsuHeaders: string[] | null;
  psuTypes: string[];
  fetchedAt: string;
}

const ASPSP_INFO_MAX_AGE_MS = 7 * 86_400_000;
const aspspKey = (country: string, name: string) => `eb.aspsp.${country.toUpperCase()}.${name.toLowerCase()}`;

export function saveAspspInfo(db: Db, a: EbAspsp, now: Date): AspspInfo {
  const info: AspspInfo = {
    name: a.name,
    country: a.country || 'NL',
    maximumConsentValidity: typeof a.maximum_consent_validity === 'number' && a.maximum_consent_validity > 0 ? a.maximum_consent_validity : null,
    requiredPsuHeaders: Array.isArray(a.required_psu_headers) ? a.required_psu_headers.filter((h) => typeof h === 'string') : null,
    psuTypes: Array.isArray(a.psu_types) ? a.psu_types : [],
    fetchedAt: now.toISOString(),
  };
  setSetting(db, aspspKey(info.country, info.name), JSON.stringify(info));
  return info;
}

export function loadAspspInfo(db: Db, country: string, name: string): AspspInfo | null {
  const raw = getSetting(db, aspspKey(country, name));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AspspInfo;
  } catch {
    return null;
  }
}

export function findAspsp(list: EbAspsp[], name: string): EbAspsp | null {
  const n = name.trim().toLowerCase();
  return list.find((a) => a && typeof a.name === 'string' && a.name.trim().toLowerCase() === n) ?? null;
}

/** Cached ASPSP info (refreshed weekly). GET /aspsps is an Enable Banking call, not a bank call: no budget. */
export async function aspspInfo(ctx: BankContext, client: EnableBankingClient, name: string, country: string): Promise<AspspInfo | null> {
  const now = nowOf(ctx);
  const stored = loadAspspInfo(ctx.db, country, name);
  if (stored && now.getTime() - Date.parse(stored.fetchedAt) < ASPSP_INFO_MAX_AGE_MS) return stored;
  try {
    const found = findAspsp(await client.getAspsps(country), name);
    return found ? saveAspspInfo(ctx.db, found, now) : stored;
  } catch (err) {
    console.warn(`[bank] could not refresh ASPSP info for ${name}: ${errorText(err)}`);
    return stored;
  }
}

/**
 * PSU headers to send: all of the ASPSP's required headers, or none at all (sending a subset gives
 * 422 PSU_HEADER_NOT_PROVIDED). Without a required list, every non-empty header is sent.
 */
export function filterPsuHeaders(psu: Record<string, string> | null | undefined, required: string[] | null | undefined): Record<string, string> | null {
  if (!psu) return null;
  const entries = Object.entries(psu).filter(([, v]) => typeof v === 'string');
  if (!required || required.length === 0) {
    const out = Object.fromEntries(entries.filter(([, v]) => v !== ''));
    return Object.keys(out).length > 0 ? out : null;
  }
  const out: Record<string, string> = {};
  for (const name of required) {
    const hit = entries.find(([k]) => k.toLowerCase() === name.toLowerCase());
    if (!hit) return null;
    out[hit[0]] = hit[1];
  }
  return out;
}
