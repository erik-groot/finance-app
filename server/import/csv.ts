// RFC 4180 CSV parsing, tolerant of what banks actually produce: ',' or ';' delimiters, quoted and
// unquoted fields, "" escapes, newlines inside quoted fields, CRLF / LF / CR line endings, rows with
// fewer columns than the header (truncated trailing empty columns) and a missing final newline.

export type Delimiter = ',' | ';' | '\t';

export interface CsvRecord {
  fields: string[];
  /** 1-based line number where the record starts (for user-facing warnings). */
  line: number;
}

export interface CsvParseResult {
  records: CsvRecord[];
  /** True when the input ended inside a quoted field (malformed or truncated file). */
  unterminatedQuote: boolean;
}

/** Counts each candidate delimiter outside double quotes in one line. */
function countDelimiters(line: string): Record<Delimiter, number> {
  const counts: Record<Delimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const c of line) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === ',' || c === ';' || c === '\t')) counts[c]++;
  }
  return counts;
}

/**
 * Picks the delimiter from the first line that has at least two delimiters (i.e. looks like a header
 * with three or more columns), so short preamble lines are skipped. Header names do not contain
 * decimal commas, so a ';' file with amounts like "12,50" is still detected as ';'. Two-column files
 * fall back to the first line with any delimiter.
 */
export function detectDelimiter(text: string): Delimiter {
  const lines = text.slice(0, 64 * 1024).split(/\r\n|\n|\r/, 20);
  let fallback: Delimiter | null = null;
  for (const line of lines) {
    const c = countDelimiters(line);
    const best = (Object.keys(c) as Delimiter[]).reduce((a, b) => (c[b] > c[a] ? b : a), ',');
    if (c[best] >= 2) return best;
    if (c[best] === 1 && !fallback) fallback = best;
  }
  return fallback ?? ',';
}

export function parseCsv(text: string, delimiter: Delimiter = detectDelimiter(text)): CsvParseResult {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false; // current field started with a quote
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  const n = text.length;

  const endRecord = () => {
    fields.push(field);
    // Skip completely empty lines (no content, no quotes).
    if (!(fields.length === 1 && fields[0] === '' && !quoted)) records.push({ fields, line: recordLine });
    fields = [];
    field = '';
    quoted = false;
  };

  let i = 0;
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
      field += c;
      i++;
      continue;
    }
    // An opening quote is only special at the start of a field (spaces before it are dropped).
    if (c === '"' && !quoted && field.trim() === '') {
      field = '';
      inQuotes = true;
      quoted = true;
      i++;
      continue;
    }
    if (c === delimiter) {
      fields.push(field);
      field = '';
      quoted = false;
      i++;
      continue;
    }
    if (c === '\n' || c === '\r') {
      endRecord();
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      line++;
      recordLine = line;
      continue;
    }
    // Anything else (including a stray quote inside an unquoted field, or text after a closing quote)
    // is taken literally.
    field += c;
    i++;
  }
  if (field !== '' || fields.length > 0 || quoted) endRecord();
  return { records, unterminatedQuote: inQuotes };
}

/** True when every field is empty or whitespace. */
export function isBlankRecord(fields: string[]): boolean {
  return fields.every((f) => f.trim() === '');
}
