// Market capitalisations of the MSCI World, World Small Cap and Emerging Markets indices from marketcaps.site
// (unofficial; a hobby page that reads the monthly MSCI factsheets and is refreshed daily). It is the page Dutch
// index investors use to split a portfolio of a world fund, a small-cap fund and an emerging-markets fund by
// market weight. Two tables are read:
//   #portfolio-msci  Index | Market cap | 2 funds | 3 funds | No EM            (plain indices)
//   #portfolio-nt    Fund | ESG exclusions | Adjusted market cap | 2 funds | …  (Northern Trust screened funds:
//                    the index minus the share its ESG screens exclude)
// Only the capitalisations are kept; the weights follow from their ratios (shared/allocation.ts).
// Nothing is sent to the site: one plain GET of the page.
import type { MarketBasis, MarketSegment, MarketWeights } from '../../shared/types.ts';

export const MARKETCAPS_URL = 'https://www.marketcaps.site/';
const USER_AGENT = 'finance-app (self-hosted personal finance app; reads the market weights at most once a day)';
const TIMEOUT_MS = 20_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TABLE_IDS: Record<MarketBasis, string> = { msci: 'portfolio-msci', nt: 'portfolio-nt' };

function cellText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#8239;|&#x202f;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[  ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Rows of the first table inside the element with this id; each row is its th/td texts. */
function tableRows(html: string, id: string): string[][] {
  const start = html.search(new RegExp(`id=["']${id}["']`));
  if (start < 0) return [];
  const end = html.indexOf('</table>', start);
  const table = html.slice(start, end < 0 ? undefined : end);
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((row) => [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => cellText(c[1])))
    .filter((cells) => cells.length > 0);
}

/** "MSCI World Small Cap", "Northern Trust Emerging Markets Screened Equity" -> segment. */
function segmentOf(name: string): MarketSegment | null {
  if (/small\s*cap/i.test(name)) return /emerging/i.test(name) ? null : 'world_small_cap';
  if (/emerging/i.test(name)) return 'emerging_markets';
  if (/\bworld\b/i.test(name)) return 'world';
  return null;
}

/** "86,740,061.57" -> 86740061.57 */
function parseCap(s: string): number | null {
  const v = s.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function readCaps(html: string, basis: MarketBasis): Record<MarketSegment, number> {
  const rows = tableRows(html, TABLE_IDS[basis]);
  const label = basis === 'nt' ? 'Northern Trust-fondsen' : 'MSCI-indices';
  if (rows.length < 2) throw new Error(`de tabel met ${label} ontbreekt`);
  const capCol = rows[0].findIndex((h) => /market cap/i.test(h));
  if (capCol < 0) throw new Error(`de kolom met marktkapitalisatie ontbreekt (${label})`);
  const caps: Partial<Record<MarketSegment, number>> = {};
  for (const cells of rows.slice(1)) {
    const segment = segmentOf(cells[0] ?? '');
    const cap = parseCap(cells[capCol] ?? '');
    if (!segment || cap === null) continue;
    if (caps[segment] !== undefined) throw new Error(`dubbele regel in de tabel met ${label}`);
    caps[segment] = cap;
  }
  const { world, emerging_markets, world_small_cap } = caps;
  if (world === undefined || emerging_markets === undefined || world_small_cap === undefined) throw new Error(`niet alle drie de regels gevonden (${label})`);
  // Plausibility: developed large and mid caps are by far the largest part of the market.
  const share = world / (world + emerging_markets + world_small_cap);
  if (share < 0.5 || share > 0.97) throw new Error(`onwaarschijnlijke verhouding (${label})`);
  return { world, emerging_markets, world_small_cap };
}

/** "NOV 30, 2026" -> '2026-11-30', or null. */
function parseDataDate(s: string): string | null {
  const m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(s.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  const d = Number(m[2]);
  const y = Number(m[3]);
  if (month < 1) return null;
  const dt = new Date(Date.UTC(y, month - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The oldest "Last updated" date of the three indices in the #indices table; null when it is not there. */
function readDataDate(html: string): string | null {
  const rows = tableRows(html, 'indices');
  if (rows.length < 2) return null;
  const dateCol = rows[0].findIndex((h) => /last updated/i.test(h));
  if (dateCol < 0) return null;
  const wanted = new Set(['world', 'world small cap', 'emerging markets']);
  const dates: string[] = [];
  for (const cells of rows.slice(1)) {
    const name = (cells[0] ?? '').replace(/[^A-Za-z ]/g, '').trim().toLowerCase(); // drops the tree characters
    if (!wanted.has(name)) continue;
    const date = parseDataDate(cells[dateCol] ?? '');
    if (date) dates.push(date);
  }
  return dates.length === wanted.size ? dates.sort()[0] : null;
}

/** Parse the page. Throws (Dutch message) when the layout is not what we expect: never guess a target. */
export function parseMarketCaps(html: string): Pick<MarketWeights, 'caps' | 'dataDate'> {
  return { caps: { msci: readCaps(html, 'msci'), nt: readCaps(html, 'nt') }, dataDate: readDataDate(html) };
}

/** Fetch and parse the page. Network, HTTP and layout problems throw. */
export async function fetchMarketWeights(fetchImpl: typeof fetch = globalThis.fetch, now: Date = new Date()): Promise<MarketWeights> {
  let res: Response;
  try {
    res = await fetchImpl(MARKETCAPS_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`marketcaps.site is niet bereikbaar: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new Error(`marketcaps.site gaf foutcode ${res.status}`);
  let parsed: Pick<MarketWeights, 'caps' | 'dataDate'>;
  try {
    parsed = parseMarketCaps(await res.text());
  } catch (err) {
    throw new Error(`De pagina van marketcaps.site is anders dan verwacht: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { sourceUrl: MARKETCAPS_URL, fetchedAt: now.toISOString(), ...parsed };
}
