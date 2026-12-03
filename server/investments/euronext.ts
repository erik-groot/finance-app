// End-of-day prices from Euronext's (unofficial) historical CSV download.
// Response: a few preamble lines, then a ';'-separated header (Date;Open;High;Low;Last;...), dd/mm/yyyy
// dates and sometimes an unlabeled trailing vwap value. A fund that is not listed returns only the header.

export const DEFAULT_MIC = 'XAMS'; // Euronext Amsterdam
const BASE = 'https://live.euronext.com/en/ajax/AwlHistoricalPrice/getFullDownloadAjax';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const TIMEOUT_MS = 30_000;

export interface PricePoint { date: string; close: number }

export function euronextUrl(isin: string, mic: string, from: string, to: string): string {
  const qs = new URLSearchParams({
    format: 'csv', decimal_separator: '.', date_form: 'd/m/Y', op: '', adjusted: 'Y', base100: '', startdate: from, enddate: to,
  });
  return `${BASE}/${encodeURIComponent(`${isin}-${mic}`)}?${qs.toString()}`;
}

function unquote(cell: string): string {
  let s = cell.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).replace(/""/g, '"');
  return s.trim();
}

/** Split a ';'-separated line, honouring double quotes. */
function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '""'; i++; continue; }
      quoted = !quoted;
      cur += ch;
    } else if (ch === ';' && !quoted) {
      out.push(unquote(cur));
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(unquote(cur));
  return out;
}

/** dd/mm/yyyy (also dd-mm-yyyy, dd.mm.yyyy and yyyy-mm-dd) -> YYYY-MM-DD, or null. */
function parseDate(s: string): string | null {
  let y: number, m: number, d: number;
  let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (match) {
    d = Number(match[1]); m = Number(match[2]); y = Number(match[3]);
  } else {
    match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!match) return null;
    y = Number(match[1]); m = Number(match[2]); d = Number(match[3]);
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Price with '.' decimals as requested; tolerates thousands separators and a decimal comma. */
export function parsePrice(raw: string): number | null {
  let s = raw.replace(/[\s '€]/g, '');
  if (!s || s === '-') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) { /* plain */ }
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  else return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Parse the CSV body. Returns prices sorted by date (one per date). No header = no data. */
export function parseEuronextCsv(text: string): PricePoint[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let header = -1;
  let dateCol = -1;
  let closeCol = -1;
  for (let i = 0; i < lines.length && header < 0; i++) {
    const cells = splitLine(lines[i]).map((c) => c.toLowerCase());
    const di = cells.findIndex((c) => c === 'date');
    if (di < 0) continue;
    let ci = cells.findIndex((c) => c === 'last' || c === 'close' || c === 'last/close' || c === 'closing price');
    if (ci < 0) ci = cells.findIndex((c) => /^(last|close)\b/.test(c) || c.includes('close'));
    if (ci < 0) continue;
    header = i; dateCol = di; closeCol = ci;
  }
  if (header < 0) return [];

  const byDate = new Map<string, number>();
  for (let i = header + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = splitLine(lines[i]); // rows may carry an extra unlabeled vwap cell: ignored, we index by header
    const date = parseDate(cells[dateCol] ?? '');
    const close = parsePrice(cells[closeCol] ?? '');
    if (!date || close === null || close <= 0) continue;
    byDate.set(date, close);
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, close]) => ({ date, close }));
}

/**
 * Fetch end-of-day closes for an ISIN on a Euronext market (MIC, default XAMS) between two dates.
 * An empty array means Euronext has no data for it (not listed there); network/HTTP problems throw.
 */
export async function fetchEuronextHistory(
  isin: string,
  mic: string,
  from: string,
  to: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PricePoint[]> {
  const code = isin.trim().toUpperCase();
  const market = (mic || DEFAULT_MIC).trim().toUpperCase();
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code)) throw new Error(`Ongeldig ISIN: ${isin}`);
  if (!/^[A-Z0-9]{4}$/.test(market)) throw new Error(`Ongeldige beurscode (MIC): ${mic}`);

  let res: Response;
  try {
    res = await fetchImpl(euronextUrl(code, market, from, to), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Euronext is niet bereikbaar (${code}): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new Error(`Euronext gaf foutcode ${res.status} voor ${code} (${market})`);
  const text = await res.text();
  const points = parseEuronextCsv(text);
  if (points.length === 0 && /<html|<!doctype/i.test(text.slice(0, 500))) {
    throw new Error(`Onverwacht antwoord van Euronext voor ${code} (${market})`);
  }
  return points.filter((p) => p.date >= from && p.date <= to);
}
