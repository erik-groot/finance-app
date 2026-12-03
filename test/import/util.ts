// Fixture helpers for the importer tests. Fixtures are stored as UTF-8; Rabobank CSVs are re-encoded
// as real Latin-1 bytes at test time because that is what the bank delivers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParsedImport } from '../../server/contracts.ts';

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'import');

export const ACCOUNT_CSV = 'CSV_A_NL00RABO0123456789_EUR_20261001_20261031.csv';
export const CARD_CSV = 'RA_CC_9876_20261001_20261031.csv';

/** Raw bytes of a fixture file. */
export function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

/** Fixture text (UTF-8, BOM kept if present). */
export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

/** Encodes text as Latin-1 bytes (every char must be <= U+00FF). */
export function latin1(text: string): Uint8Array {
  for (const ch of text) if (ch.codePointAt(0)! > 0xff) throw new Error(`Not Latin-1: ${ch}`);
  return new Uint8Array(Buffer.from(text, 'latin1'));
}

export function utf8(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'utf8'));
}

/** Parsed output without the raw rows, for structural comparisons. */
export function withoutRaw(p: ParsedImport): unknown {
  return {
    ...p,
    accounts: p.accounts.map((a) => ({
      ...a,
      transactions: a.transactions.map(({ raw: _raw, ...t }) => t),
      trades: a.trades?.map(({ raw: _raw, ...t }) => t),
    })),
  };
}

/** Quotes a CSV field the Rabobank way. */
export function q(v: string): string {
  return `"${v.replace(/"/g, '""')}"`;
}
