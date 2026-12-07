// Net asset values of investment funds from the FT Markets historical-prices page (unofficial).
// Used as a fallback for funds that are not listed on Euronext: Dutch FGR index funds, for example, are
// bought at their daily NAV through the bank and have no exchange quote. The page holds a table of the
// last ~30 days: Date | Open | High | Low | Close | Volume, with dates like "Thursday, December 03, 2026".
// Only the ISIN and the currency are sent.
import { parsePrice, type PricePoint } from './euronext.ts';

const BASE = 'https://markets.ft.com/data/funds/tearsheet/historical';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const TIMEOUT_MS = 30_000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function ftFundUrl(isin: string, currency: string): string {
  return `${BASE}?${new URLSearchParams({ s: `${isin}:${currency}` }).toString()}`;
}

function cellText(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** "Thursday, December 03, 2026" (or "Thu, Dec 03, 2026") -> YYYY-MM-DD, or null. */
function parseLongDate(s: string): string | null {
  const match = /([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})/.exec(s);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const m = MONTHS.findIndex((full) => full === name || (name.length === 3 && full.startsWith(name))) + 1;
  const d = Number(match[2]);
  const y = Number(match[3]);
  if (m < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Parse the historical-prices table. Returns prices sorted by date (one per date). No table = no data. */
export function parseFtHistory(html: string): PricePoint[] {
  const start = html.indexOf('mod-tearsheet-historical-prices__results');
  if (start < 0) return [];
  const end = html.indexOf('</table>', start);
  const table = html.slice(start, end < 0 ? undefined : end);

  const headers = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((h) => cellText(h[1]).toLowerCase());
  let closeCol = headers.indexOf('close');
  if (closeCol < 0) closeCol = 4;

  const byDate = new Map<string, number>();
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => cellText(c[1]));
    if (cells.length <= closeCol) continue;
    const date = parseLongDate(cells[0]);
    const close = parsePrice(cells[closeCol]);
    if (!date || close === null || close <= 0) continue;
    byDate.set(date, close);
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, close]) => ({ date, close }));
}

/**
 * Fetch recent NAVs of a fund by ISIN and currency, limited to [from, to].
 * An empty array means FT does not know the fund (or has no price in the range); network/HTTP problems throw.
 */
export async function fetchFtFundHistory(
  isin: string,
  currency: string,
  from: string,
  to: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PricePoint[]> {
  const code = isin.trim().toUpperCase();
  const cur = (currency || 'EUR').trim().toUpperCase();
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code)) throw new Error(`Ongeldig ISIN: ${isin}`);
  if (!/^[A-Z]{3}$/.test(cur)) throw new Error(`Ongeldige valuta: ${currency}`);

  let res: Response;
  try {
    res = await fetchImpl(ftFundUrl(code, cur), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`FT Markets is niet bereikbaar (${code}): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`FT Markets gaf foutcode ${res.status} voor ${code}`);
  return parseFtHistory(await res.text()).filter((p) => p.date >= from && p.date <= to);
}
