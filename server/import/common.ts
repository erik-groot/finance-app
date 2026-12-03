// Helpers shared by the importers: header mapping, dates, IBANs, text cleanup and row warnings.
import { dateInZone, isValidDate } from '../../shared/dates.ts';
import type { CsvRecord } from './csv.ts';

// ---------- Headers ----------

/**
 * Normalises a column header for matching: accents removed (so Latin-1 'initiërende' and a mangled
 * 'initi?rende' both work), lowercase, only [a-z0-9] kept. 'Aantal/Bedrag €' -> 'aantalbedrag',
 * 'IBAN/BBAN' -> 'ibanbban', 'Saldo na trn' -> 'saldonatrn'.
 */
export function normHeader(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export interface Columns {
  /** Original header cells. */
  header: string[];
  /** Index of the first column matching any of the normalised names, or -1. */
  index(...names: string[]): number;
  has(...names: string[]): boolean;
  /** Trimmed cell value of the first matching column ('' when the column or cell is missing). */
  get(fields: string[], ...names: string[]): string;
  /** Untrimmed cell value. */
  raw(fields: string[], ...names: string[]): string;
  /** All column indexes whose normalised name satisfies the predicate, in file order. */
  matching(pred: (norm: string) => boolean): number[];
  /** The row as an object keyed by the original header names (for raw_json). */
  rowObject(fields: string[]): Record<string, string>;
}

export function columns(header: string[]): Columns {
  const norm = header.map(normHeader);
  const first = new Map<string, number>();
  norm.forEach((h, i) => {
    if (h && !first.has(h)) first.set(h, i);
  });
  const index = (...names: string[]) => {
    for (const n of names) {
      const i = first.get(n);
      if (i !== undefined) return i;
    }
    return -1;
  };
  const keys = header.map((h, i) => {
    const k = h.trim();
    return k && norm.indexOf(norm[i]) === i ? k : `kolom_${i + 1}`;
  });
  return {
    header,
    index,
    has: (...names) => index(...names) >= 0,
    get: (fields, ...names) => {
      const i = index(...names);
      return i >= 0 ? (fields[i] ?? '').trim() : '';
    },
    raw: (fields, ...names) => {
      const i = index(...names);
      return i >= 0 ? (fields[i] ?? '') : '';
    },
    matching: (pred) => norm.flatMap((h, i) => (pred(h) ? [i] : [])),
    rowObject: (fields) => {
      const o: Record<string, string> = {};
      const len = Math.max(header.length, fields.length);
      for (let i = 0; i < len; i++) o[keys[i] ?? `kolom_${i + 1}`] = fields[i] ?? '';
      return o;
    },
  };
}

/** Finds the header row among the first `maxScan` records (exports sometimes start with a title line). */
export function findHeaderRow(records: CsvRecord[], pred: (norm: Set<string>) => boolean, maxScan = 10): number {
  for (let i = 0; i < Math.min(records.length, maxScan); i++) {
    if (pred(new Set(records[i].fields.map(normHeader)))) return i;
  }
  return -1;
}

// ---------- Dates ----------

const TZ = 'Europe/Amsterdam';

/**
 * Parses the date formats seen in Dutch bank exports into 'YYYY-MM-DD':
 * YYYY-MM-DD, YYYYMMDD, DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY, YYYY/MM/DD and ISO date-times.
 * A date-time with an explicit offset or 'Z' is converted to the Europe/Amsterdam calendar date.
 */
export function parseDate(input: string): string | null {
  const s = (input ?? '').trim();
  if (!s) return null;
  const pad = (v: string) => v.padStart(2, '0');
  let m: RegExpExecArray | null;
  let out: string | null = null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) out = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) out = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) out = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  else if ((m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(s))) out = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  else if ((m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(s))) {
    if (m[3]) {
      const d = new Date(`${m[1]}T${m[2]}${m[3].length === 5 ? `${m[3].slice(0, 3)}:${m[3].slice(3)}` : m[3]}`);
      out = Number.isNaN(d.getTime()) ? null : dateInZone(d, TZ);
    } else out = m[1];
  }
  return out && isValidDate(out) ? out : null;
}

// ---------- Text / identifiers ----------

/** Trims and collapses internal whitespace. */
export function collapse(s: string): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Uppercase, whitespace removed; null when empty. */
export function normalizeIban(s: string | null | undefined): string | null {
  const v = (s ?? '').replace(/\s+/g, '').toUpperCase();
  return v ? v : null;
}

/** Trimmed value or null when empty. */
export function nullIfEmpty(s: string | null | undefined): string | null {
  const v = (s ?? '').trim();
  return v ? v : null;
}

const NL_BANKS: Record<string, string> = {
  RABO: 'Rabobank', INGB: 'ING', ABNA: 'ABN AMRO', SNSB: 'SNS', ASNB: 'ASN Bank', RBRB: 'RegioBank',
  TRIO: 'Triodos', BUNQ: 'bunq', KNAB: 'Knab', FVLB: 'Van Lanschot', REVO: 'Revolut',
};

/** Suggested account name, e.g. 'Rabobank ...6789'. */
export function accountNameForIban(iban: string, fallbackBank = 'Rekening'): string {
  const bank = /^[A-Z]{2}\d{2}([A-Z]{4})/.exec(iban)?.[1];
  return `${(bank && NL_BANKS[bank]) || fallbackBank} ...${iban.slice(-4)}`;
}

// ---------- Warnings ----------

export interface RowIssues {
  skip(line: number, reason: string): void;
  readonly count: number;
  toWarnings(): string[];
}

/** Collects skipped rows and turns them into a capped list of Dutch warnings. */
export function rowIssues(unit = 'Regel', max = 10): RowIssues {
  const items: string[] = [];
  let count = 0;
  return {
    skip(line, reason) {
      count++;
      if (items.length < max) items.push(`${unit} ${line} overgeslagen: ${reason}.`);
    },
    get count() {
      return count;
    },
    toWarnings() {
      const out = [...items];
      if (count > items.length) out.push(`En nog ${count - items.length} andere regel(s) overgeslagen.`);
      return out;
    },
  };
}

/** Shortens a cell value for a warning message. */
export function quote(v: string): string {
  const s = collapse(v);
  return `"${s.length > 40 ? `${s.slice(0, 40)}…` : s}"`;
}
