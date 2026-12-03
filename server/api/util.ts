// Shared helpers for the HTTP API: input validation (throws HttpError 400 with Dutch messages),
// entity existence checks and small domain validators (IBAN, ISIN, colours).
import type { IncomingMessage } from 'node:http';
import { get, type Db } from '../db/db.ts';
import { HttpError, readJson, type Handler } from '../http/router.ts';
import { isValidDate } from '../../shared/dates.ts';

/** The subset of Router used by the route modules (lets index.ts wrap every handler). */
export interface Routes {
  get(pattern: string, handler: Handler): void;
  post(pattern: string, handler: Handler): void;
  patch(pattern: string, handler: Handler): void;
  put(pattern: string, handler: Handler): void;
  delete(pattern: string, handler: Handler): void;
}

export type Obj = Record<string, unknown>;

/** Largest absolute amount we accept anywhere (100 billion euro, well inside Number.MAX_SAFE_INTEGER). */
export const MAX_CENTS = 10_000_000_000_000;

export function bad(message: string): never {
  throw new HttpError(400, message);
}

export function notFound(): never {
  throw new HttpError(404, 'Niet gevonden');
}

export function conflict(message: string): never {
  throw new HttpError(409, message);
}

/** Read a JSON body and require a plain object. */
export async function readObject(req: IncomingMessage): Promise<Obj> {
  const v = await readJson<unknown>(req);
  if (v === null || typeof v !== 'object' || Array.isArray(v)) bad('Ongeldige invoer: verwacht een JSON-object');
  return v as Obj;
}

/** True when the key is present with a value other than undefined (null counts as present). */
export function has(o: Obj, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined;
}

/** Positive integer route parameter (database id). */
export function idParam(params: Record<string, string>, name = 'id'): number {
  const s = params[name] ?? '';
  if (!/^[1-9]\d{0,14}$/.test(s)) bad('Ongeldig id');
  return Number(s);
}

// ---------- body field validators ----------

export function reqStr(o: Obj, key: string, label: string, max: number, min = 1): string {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (typeof v !== 'string') bad(`${label} moet tekst zijn`);
  const s = v.trim();
  if (s.length < min) bad(min <= 1 ? `${label} is verplicht` : `${label} moet minimaal ${min} tekens bevatten`);
  if (s.length > max) bad(`${label} mag maximaal ${max} tekens bevatten`);
  return s;
}

/** Optional nullable string: undefined when absent, null for null or blank, else the trimmed string. */
export function optNullStr(o: Obj, key: string, label: string, max: number): string | null | undefined {
  if (!has(o, key)) return undefined;
  const v = o[key];
  if (v === null) return null;
  if (typeof v !== 'string') bad(`${label} moet tekst zijn`);
  const s = v.trim();
  if (s.length > max) bad(`${label} mag maximaal ${max} tekens bevatten`);
  return s === '' ? null : s;
}

export function reqInt(o: Obj, key: string, label: string, min: number, max: number): number {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) bad(`${label} moet een geheel getal zijn`);
  if (v < min || v > max) bad(`${label} moet tussen ${min} en ${max} liggen`);
  return v;
}

export function optInt(o: Obj, key: string, label: string, min: number, max: number): number | undefined {
  return has(o, key) ? reqInt(o, key, label, min, max) : undefined;
}

/** Optional nullable id reference: undefined when absent, null for null, else a positive integer. */
export function optNullId(o: Obj, key: string, label: string): number | null | undefined {
  if (!has(o, key)) return undefined;
  if (o[key] === null) return null;
  return reqInt(o, key, label, 1, Number.MAX_SAFE_INTEGER);
}

export function reqNum(o: Obj, key: string, label: string, min: number, max: number, opts: { exclusiveMin?: boolean } = {}): number {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${label} moet een getal zijn`);
  if ((opts.exclusiveMin ? v <= min : v < min) || v > max) {
    bad(opts.exclusiveMin ? `${label} moet groter dan ${min} zijn` : `${label} moet tussen ${min} en ${max} liggen`);
  }
  return v;
}

export function reqBool(o: Obj, key: string, label: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') bad(`${label} moet true of false zijn`);
  return v;
}

export function optBool(o: Obj, key: string, label: string): boolean | undefined {
  return has(o, key) ? reqBool(o, key, label) : undefined;
}

export function reqEnum<T extends string>(o: Obj, key: string, label: string, values: readonly T[]): T {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) bad(`${label} heeft een ongeldige waarde`);
  return v as T;
}

export function optEnum<T extends string>(o: Obj, key: string, label: string, values: readonly T[]): T | undefined {
  return has(o, key) ? reqEnum(o, key, label, values) : undefined;
}

export function reqDate(o: Obj, key: string, label: string): string {
  const v = o[key];
  if (v === undefined || v === null) bad(`${label} is verplicht`);
  if (!isValidDate(v)) bad(`${label} is geen geldige datum (JJJJ-MM-DD)`);
  return v;
}

// ---------- query string validators ----------

export function qInt(q: URLSearchParams, key: string, label: string, min: number, max: number): number | undefined {
  const s = q.get(key);
  if (s === null || s.trim() === '') return undefined;
  if (!/^-?\d{1,15}$/.test(s.trim())) bad(`${label} moet een geheel getal zijn`);
  const n = Number(s);
  if (n < min || n > max) bad(`${label} moet tussen ${min} en ${max} liggen`);
  return n;
}

export function qId(q: URLSearchParams, key: string, label: string): number | undefined {
  return qInt(q, key, label, 1, Number.MAX_SAFE_INTEGER);
}

export function qDate(q: URLSearchParams, key: string, label: string): string | undefined {
  const s = q.get(key);
  if (s === null || s === '') return undefined;
  if (!isValidDate(s)) bad(`${label} is geen geldige datum (JJJJ-MM-DD)`);
  return s;
}

export function qBool(q: URLSearchParams, key: string, label: string): boolean | undefined {
  const s = q.get(key);
  if (s === null || s === '') return undefined;
  if (s === '1' || s === 'true') return true;
  if (s === '0' || s === 'false') return false;
  bad(`${label} moet true of false zijn`);
}

export function qEnum<T extends string>(q: URLSearchParams, key: string, label: string, values: readonly T[]): T | undefined {
  const s = q.get(key);
  if (s === null || s === '') return undefined;
  if (!(values as readonly string[]).includes(s)) bad(`${label} heeft een ongeldige waarde`);
  return s as T;
}

export function qStr(q: URLSearchParams, key: string, label: string, max: number): string | undefined {
  const s = q.get(key);
  if (s === null) return undefined;
  const t = s.trim();
  if (t.length > max) bad(`${label} mag maximaal ${max} tekens bevatten`);
  return t === '' ? undefined : t;
}

/** Validate an optional from/to pair: both valid dates and from <= to. */
export function dateRange(from: string, to: string): void {
  if (from > to) bad('De begindatum ligt na de einddatum');
}

// ---------- existence checks ----------

export type Table =
  | 'accounts' | 'transactions' | 'categories' | 'category_groups' | 'rules'
  | 'balance_snapshots' | 'bank_connections' | 'positions' | 'imports';

export function exists(db: Db, table: Table, id: number): boolean {
  return get(db, `SELECT 1 AS x FROM ${table} WHERE id = ?`, id) !== undefined;
}

/** 404 unless the row exists. */
export function requireRow(db: Db, table: Table, id: number): void {
  if (!exists(db, table, id)) notFound();
}

/** 400 when a referenced row (from the request body) does not exist. */
export function requireRef(db: Db, table: Table, id: number, label: string): void {
  if (!exists(db, table, id)) bad(`${label} bestaat niet`);
}

// ---------- domain validators ----------

/** Uppercase and strip spaces (the canonical form used throughout the database). */
export function normalizeIban(s: string): string {
  return s.replace(/\s+/g, '').toUpperCase();
}

/** Structural check plus the ISO 13616 mod-97 checksum. Expects a normalised IBAN. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** ISIN: 2 letters, 9 alphanumerics, 1 check digit (Luhn over the letter-expanded digits). Expects uppercase. */
export function isValidIsin(isin: string): boolean {
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) return false;
  let digits = '';
  for (const ch of isin) digits += ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** '#rrggbb' or '#rgb'. */
export function isHexColor(s: string): boolean {
  return /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(s);
}

/**
 * Upload filename from the X-Filename header: URI-decoded, path components removed,
 * control characters stripped, capped at 200 characters.
 */
export function uploadFilename(header: string | string[] | undefined): string {
  let raw = (Array.isArray(header) ? header[0] : header) ?? '';
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Not URI-encoded (or malformed): use as-is.
  }
  const base = raw.split(/[/\\]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return clean === '' || clean === '.' || clean === '..' ? 'upload' : clean;
}
