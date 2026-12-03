// File import entry point: decode the bytes, recognise the format (header content first, file name
// second) and hand the text to the matching parser. Pure: no database, no network, no clock except
// the default 'today' for holdings files without a date column.
import { ImportError, type ParsedImport } from '../contracts.ts';
import type { ImportFormat } from '../../shared/types.ts';
import { looksLikeCamt053, otherCamtKind, parseCamt053 } from './camt053.ts';
import { findHeaderRow } from './common.ts';
import { detectDelimiter, parseCsv } from './csv.ts';
import { decodeText, describeBinary } from './decode.ts';
import { isRabobankAccountHeader, parseRabobankAccountCsv } from './rabobank-account.ts';
import { isRabobankCreditCardHeader, parseRabobankCreditCardCsv } from './rabobank-creditcard.ts';
import { isInvestmentHoldingsHeader, isInvestmentMutationsHeader, parseRabobankInvestmentCsv } from './rabobank-investment.ts';

export { ImportError };

export interface ParseImportOptions {
  /** Date used for holdings without a date column (default: today in Europe/Amsterdam). */
  today?: string;
}

/** Dutch names for the formats, for messages. */
export const FORMAT_LABELS: Record<ImportFormat, string> = {
  rabobank_account_csv: 'Rabobank-rekeningexport (CSV)',
  rabobank_creditcard_csv: 'Rabobank-creditcardexport (CSV)',
  rabobank_investment_csv: 'Rabo Beleggen-export (CSV)',
  camt053: 'CAMT.053-rekeningafschrift (XML)',
};

const UNKNOWN_FORMAT =
  'Onbekend bestandsformaat. Ondersteund zijn: de Rabobank CSV-export van een betaal- of spaarrekening (CSV_A_…), ' +
  'de Rabobank creditcard-CSV (RA_CC_…), de Rabo Beleggen mutaties- of portefeuille-CSV en CAMT.053 (XML).';

const HEAD = 64 * 1024;
const HEADER_SCAN_ROWS = 10;

function baseName(filename: string): string {
  return (filename ?? '').split(/[\\/]/).pop()?.trim() ?? '';
}

/**
 * Recognises the import format from the (decoded) text, falling back to the file name when the
 * content is not conclusive. Returns null for unknown files.
 */
export function detectFormat(text: string, filename: string): ImportFormat | null {
  const head = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).slice(0, HEAD);

  if (head.trimStart().startsWith('<')) return looksLikeCamt053(head) ? 'camt053' : null;

  // Only the first records are needed; cut at the last line break so no half record is parsed.
  const cut = text.length > HEAD ? head.slice(0, Math.max(head.lastIndexOf('\n'), 0)) || head : head;
  const records = parseCsv(cut, detectDelimiter(cut)).records.slice(0, HEADER_SCAN_ROWS);
  if (findHeaderRow(records, isRabobankCreditCardHeader) >= 0) return 'rabobank_creditcard_csv';
  if (findHeaderRow(records, isRabobankAccountHeader) >= 0) return 'rabobank_account_csv';
  if (findHeaderRow(records, isInvestmentMutationsHeader) >= 0) return 'rabobank_investment_csv';
  if (findHeaderRow(records, isInvestmentHoldingsHeader) >= 0) return 'rabobank_investment_csv';

  // File name fallback: the parser then explains which columns are missing.
  const name = baseName(filename);
  if (/^CSV_[AO]_/i.test(name)) return 'rabobank_account_csv';
  if (/^(RA_CC_|CSV_CC_)/i.test(name)) return 'rabobank_creditcard_csv';
  if (/\.(csv|txt)$/i.test(name) && /(mutaties|beleggen|portefeuille|effecten)/i.test(name)) return 'rabobank_investment_csv';
  return null;
}

/** Parses an uploaded export. Throws ImportError (Dutch message) for unknown or malformed files. */
export function parseImportFile(bytes: Uint8Array, filename: string, opts: ParseImportOptions = {}): ParsedImport {
  if (!bytes || bytes.length === 0) throw new ImportError('Het bestand is leeg.');
  const binary = describeBinary(bytes);
  if (binary) throw new ImportError(binary);
  const { text } = decodeText(bytes);
  if (!text.trim()) throw new ImportError('Het bestand is leeg.');

  const format = detectFormat(text, filename);
  if (!format) {
    const other = otherCamtKind(text);
    if (other) throw new ImportError(`Dit is een ${other}-bestand. Importeer het rekeningafschrift in CAMT.053-formaat.`);
    if (text.trimStart().replace(/^﻿/, '').startsWith('<')) {
      throw new ImportError('Dit XML-bestand is geen CAMT.053-rekeningafschrift (BkToCstmrStmt ontbreekt).');
    }
    throw new ImportError(UNKNOWN_FORMAT);
  }

  let parsed: ParsedImport;
  try {
    switch (format) {
      case 'rabobank_account_csv':
        parsed = parseRabobankAccountCsv(text);
        break;
      case 'rabobank_creditcard_csv':
        parsed = parseRabobankCreditCardCsv(text);
        break;
      case 'rabobank_investment_csv':
        parsed = parseRabobankInvestmentCsv(text, { filename: baseName(filename), today: opts.today });
        break;
      case 'camt053':
        parsed = parseCamt053(text);
        break;
    }
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(
      `Het bestand kon niet worden verwerkt als ${FORMAT_LABELS[format]}. Controleer of het een onbewerkte export van de bank is.`,
      { cause: err },
    );
  }

  // Rows were present but none could be used: report instead of silently importing nothing.
  const produced = parsed.accounts.reduce(
    (n, a) => n + a.transactions.length + (a.trades?.length ?? 0) + (a.positions?.length ?? 0) + a.balances.length,
    0,
  );
  if (produced === 0 && parsed.rowsTotal > 0) {
    const reasons = parsed.warnings.slice(0, 3).join(' ');
    throw new ImportError(`Geen enkele regel uit dit bestand kon worden ingelezen.${reasons ? ` ${reasons}` : ''}`);
  }
  return parsed;
}
