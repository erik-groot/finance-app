// Rabo Zelf Beleggen exports.
// 1) 'Mutaties' (transactions): ';'-separated, UTF-8 with BOM, dd-mm-yyyy dates, decimal comma, trailing
//    empty columns truncated per row. Since January 2023 there is one extra column with an unknown name
//    before 'ISIN code', so everything is mapped by (normalised) header name and unknown columns are
//    ignored. Output: trades only (the cash side settles on the betaalrekening).
// 2) Holdings / portfolio overview with unknown exact headers: an ISIN column plus a quantity column.
//    Output: positions.
import { todayLocal } from '../../shared/dates.ts';
import { ImportError, type ParsedAccountData, type ParsedImport, type ParsedPosition, type ParsedTrade } from '../contracts.ts';
import { detectDelimiter, isBlankRecord, parseCsv, type CsvRecord } from './csv.ts';
import { collapse, columns, findHeaderRow, nullIfEmpty, parseDate, quote, rowIssues, type Columns } from './common.ts';
import { canonicalDecimal, isBlank, parseCents, parseDecimalNumber, parseDecimalParts, partsToCents } from './numbers.ts';

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const ISIN_COLS = ['isincode', 'isin'];
const PORTFOLIO_COLS = ['portefeuille', 'portefeuillenummer', 'portefeuillenr'];

export function isInvestmentMutationsHeader(h: Set<string>): boolean {
  return (
    h.has('opdracht') &&
    (h.has('portefeuille') || ISIN_COLS.some((c) => h.has(c))) &&
    (h.has('mutatiebedrag') || h.has('aantalbedrag') || h.has('waarde'))
  );
}

function isQuantityHeader(h: string): boolean {
  return /^(aantal|nominaal|stuks)/.test(h);
}

export function isInvestmentHoldingsHeader(h: Set<string>): boolean {
  return ISIN_COLS.some((c) => h.has(c)) && [...h].some(isQuantityHeader);
}

export interface InvestmentParseOptions {
  filename?: string;
  /** Date for holdings without a date column (default: today in Europe/Amsterdam). */
  today?: string;
}

/** Maps a Rabobank 'Opdracht' to a trade kind. */
export function tradeKind(opdracht: string): ParsedTrade['kind'] {
  const o = opdracht.toLowerCase().trim();
  if (o.startsWith('verkoop')) return 'sell';
  if (/^(koop|aankoop|inschrijving|emissie)/.test(o)) return 'buy';
  if (o.includes('dividendbelasting') || o.includes('bronbelasting')) return 'fee';
  if (o.includes('dividend')) return 'dividend';
  if (o.includes('rente') || o.includes('coupon')) return 'interest';
  if (/(tarie|kosten|service|provisie|bewaarloon|fee)/.test(o)) return 'fee';
  return 'other';
}

/** Cash effect sign by kind, for files where amounts are unsigned. */
function signByKind(kind: ParsedTrade['kind'], cents: number): number {
  if (kind === 'buy' || kind === 'fee') return -Math.abs(cents);
  if (kind === 'sell' || kind === 'dividend' || kind === 'interest') return Math.abs(cents);
  return cents;
}

/** Portfolio numbers are compared digits-only when they consist of digits and separators. */
function normalizePortfolio(s: string): string | null {
  const v = s.replace(/\s+/g, '');
  if (!v) return null;
  return /^[\d.\-]+$/.test(v) ? v.replace(/\D/g, '') : v;
}

function portfolioRef(key: string): ParsedAccountData['ref'] {
  return { kind: 'portfolio', key, type: 'investment', currency: 'EUR', name: `Rabo Beleggen ...${key.slice(-4)}` };
}

export function parseRabobankInvestmentCsv(text: string, opts: InvestmentParseOptions = {}): ParsedImport {
  const { records } = parseCsv(text, detectDelimiter(text));
  const mutIdx = findHeaderRow(records, isInvestmentMutationsHeader);
  if (mutIdx >= 0) return parseMutations(records, mutIdx, opts);
  const holdIdx = findHeaderRow(records, isInvestmentHoldingsHeader);
  if (holdIdx >= 0) return parseHoldings(records, holdIdx, opts);
  throw new ImportError(
    'Geen geldige kopregel gevonden. Verwacht een Rabo Beleggen mutatie-export (met de kolommen "Opdracht" en "Datum") of een portefeuilleoverzicht (met de kolommen "ISIN" en "Aantal").',
  );
}

/** Portfolio number from a title line above the header or from the file name. */
function fallbackPortfolio(records: CsvRecord[], headerIdx: number, filename: string | undefined): string | null {
  const preamble = records.slice(0, headerIdx).map((r) => r.fields.join(' ')).join(' ');
  const m = /portefeuille\D{0,20}?(\d[\d.\s]{4,}\d)/i.exec(preamble);
  if (m) return normalizePortfolio(m[1]);
  const f = /(\d{6,})/.exec(filename ?? '');
  return f ? f[1] : null;
}

interface MutationRow {
  line: number;
  portfolio: string;
  date: string;
  opdracht: string;
  kind: ParsedTrade['kind'];
  isin: string | null;
  title: string | null;
  quantityKey: string;
  quantity: number | null;
  price: number | null;
  mutation: number | null;
  value: number | null;
  cashFromQuantity: number | null;
  raw: Record<string, string>;
}

function parseMutations(records: CsvRecord[], headerIdx: number, opts: InvestmentParseOptions): ParsedImport {
  const cols = columns(records[headerIdx].fields);
  const missing = [
    ['datum', 'Datum'],
    ['opdracht', 'Opdracht'],
  ].filter(([n]) => !cols.has(n)).map(([, l]) => `"${l}"`);
  if (missing.length) throw new ImportError(`Deze beleggingsexport mist de kolom(men) ${missing.join(', ')}.`);

  const fallback = cols.has(...PORTFOLIO_COLS) ? null : fallbackPortfolio(records, headerIdx, opts.filename);
  const issues = rowIssues();
  const warnings: string[] = [];
  const rows: MutationRow[] = [];
  const badIsinLines: number[] = [];
  let rowsTotal = 0;

  for (let r = headerIdx + 1; r < records.length; r++) {
    const { fields, line } = records[r];
    if (isBlankRecord(fields)) continue;
    rowsTotal++;
    const get = (...names: string[]) => cols.get(fields, ...names);

    const portfolio = normalizePortfolio(get(...PORTFOLIO_COLS)) ?? fallback;
    if (!portfolio) {
      issues.skip(line, 'portefeuillenummer ontbreekt');
      continue;
    }
    const date = parseDate(get('datum'));
    if (!date) {
      issues.skip(line, `ongeldige datum ${quote(get('datum'))}`);
      continue;
    }
    const opdracht = collapse(get('opdracht'));
    if (!opdracht) {
      issues.skip(line, 'soort opdracht ontbreekt');
      continue;
    }
    const kind = tradeKind(opdracht);
    const isinRaw = get(...ISIN_COLS).replace(/\s+/g, '').toUpperCase();
    const qRaw = get('aantalbedrag', 'aantal');
    const qParts = parseDecimalParts(qRaw, ',');
    if (!isBlank(qRaw) && !qParts) {
      issues.skip(line, `ongeldig aantal/bedrag ${quote(qRaw)}`);
      continue;
    }
    const mutRaw = get('mutatiebedrag');
    const mutation = isBlank(mutRaw) ? null : parseCents(mutRaw, ',');
    if (!isBlank(mutRaw) && mutation === null) {
      issues.skip(line, `ongeldig mutatiebedrag ${quote(mutRaw)}`);
      continue;
    }
    const valRaw = get('waarde');
    const value = isBlank(valRaw) ? null : parseCents(valRaw, ',');

    const qNumber = qParts ? Math.abs(Number(`${qParts.int}.${qParts.frac || '0'}`)) : null;
    rows.push({
      line,
      portfolio,
      date,
      opdracht,
      kind,
      isin: isinRaw || null,
      title: nullIfEmpty(collapse(get('titel', 'naam', 'fonds'))),
      quantityKey: qParts ? canonicalDecimal(qParts) : '',
      // 'Aantal/Bedrag' is a quantity (nominal amount for Rabobank Certificaten) for buys and sells,
      // and a cash amount for dividends, fees and interest.
      quantity: kind === 'buy' || kind === 'sell' ? qNumber : null,
      price: isBlank(get('koers')) ? null : parseDecimalNumber(get('koers'), ','),
      mutation,
      value,
      cashFromQuantity: qParts && kind !== 'buy' && kind !== 'sell' ? partsToCents(qParts) : null,
      raw: cols.rowObject(fields),
    });
    if (isinRaw && !ISIN_RE.test(isinRaw)) badIsinLines.push(line);
  }

  // Some exports write 'Mutatie-bedrag' without a sign. If no amount in the whole file is negative
  // while there are buys or fees, treat the column as unsigned and derive the sign from the kind.
  const unsigned =
    !rows.some((r) => r.mutation !== null && r.mutation < 0) &&
    rows.some((r) => (r.kind === 'buy' || r.kind === 'fee') && r.mutation !== null && r.mutation > 0);
  if (unsigned) warnings.push('De kolom "Mutatie-bedrag" bevat geen negatieve bedragen; het teken is afgeleid uit het soort opdracht.');

  const groups = new Map<string, ParsedAccountData>();
  const occurrences = new Map<string, number>();
  for (const row of rows) {
    let amountCents: number | null;
    if (row.mutation !== null) amountCents = unsigned ? signByKind(row.kind, row.mutation) : row.mutation;
    else if (row.value !== null) amountCents = signByKind(row.kind, row.value);
    else if (row.cashFromQuantity !== null) amountCents = signByKind(row.kind, row.cashFromQuantity);
    else amountCents = null;

    // Identical rows share a base key and are numbered; their order does not matter.
    const amountKey = row.mutation ?? row.value ?? '';
    const base = `inv:${row.portfolio}:${row.date}:${row.isin ?? ''}:${row.opdracht.toLowerCase()}:${row.quantityKey}:${amountKey}`;
    const n = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, n);

    let group = groups.get(row.portfolio);
    if (!group) {
      group = { ref: portfolioRef(row.portfolio), transactions: [], balances: [], trades: [] };
      groups.set(row.portfolio, group);
    }
    group.trades!.push({
      externalId: `${base}#${n}`,
      date: row.date,
      kind: row.kind,
      isin: row.isin,
      securityName: row.title,
      quantity: row.quantity,
      price: row.price,
      amountCents,
      // Cash rows repeat the order type as title ('Tarieven en services'); do not say it twice.
      description: row.title && row.title.toLowerCase() !== row.opdracht.toLowerCase() ? `${row.opdracht} ${row.title}` : row.opdracht,
      raw: row.raw,
    });
  }

  if (fallback && rows.length) warnings.push(`Geen kolom "Portefeuille" gevonden; portefeuillenummer ${fallback} gebruikt.`);
  if (badIsinLines.length) {
    const shown = badIsinLines.slice(0, 10).join(', ');
    warnings.push(`Ongeldig ogende ISIN op regel ${shown}${badIsinLines.length > 10 ? ' en verder' : ''}; deze regels zijn wel geïmporteerd.`);
  }
  warnings.push(...issues.toWarnings());
  if (rowsTotal === 0) warnings.push('Geen mutaties gevonden in dit bestand.');
  return { format: 'rabobank_investment_csv', accounts: [...groups.values()], warnings, rowsTotal };
}

const VALUE_COLS = ['waardeineur', 'waardeeur', 'waardeineuro', 'marktwaardeineur', 'marktwaarde', 'actuelewaarde', 'waarde'];
const NAME_COLS = ['naam', 'titel', 'fonds', 'fondsnaam', 'naamfonds', 'omschrijving', 'product', 'productnaam', 'instrument', 'effect', 'effectnaam'];
const DATE_COLS = ['datum', 'koersdatum', 'peildatum', 'waardedatum', 'positiedatum'];

function firstIndex(cols: Columns, names: string[], fallback?: (h: string) => boolean): number {
  const i = cols.index(...names);
  if (i >= 0 || !fallback) return i;
  return cols.matching(fallback)[0] ?? -1;
}

function parseHoldings(records: CsvRecord[], headerIdx: number, opts: InvestmentParseOptions): ParsedImport {
  const cols = columns(records[headerIdx].fields);
  const today = opts.today ?? todayLocal('Europe/Amsterdam');
  const isinIdx = firstIndex(cols, ISIN_COLS);
  const qtyIdx = firstIndex(cols, [], isQuantityHeader);
  const valueIdx = firstIndex(cols, VALUE_COLS, (h) => /^(markt)?waarde/.test(h) && !/(datum|verander|ontwikkel|resultaat|procent)/.test(h));
  const nameIdx = firstIndex(cols, NAME_COLS);
  const dateIdx = firstIndex(cols, DATE_COLS);
  const portfolioIdx = firstIndex(cols, PORTFOLIO_COLS);
  const fallback = portfolioIdx >= 0 ? null : fallbackPortfolio(records, headerIdx, opts.filename);
  const cell = (fields: string[], i: number) => (i >= 0 ? (fields[i] ?? '').trim() : '');

  const issues = rowIssues();
  const warnings: string[] = ['Het formaat van dit portefeuilleoverzicht is nieuw voor de app. Controleer de geïmporteerde posities.'];
  const groups = new Map<string, { positions: Map<string, ParsedPosition>; allValued: boolean }>();
  let rowsTotal = 0;
  let noIsin = 0;
  let merged = 0;

  for (let r = headerIdx + 1; r < records.length; r++) {
    const { fields, line } = records[r];
    if (isBlankRecord(fields)) continue;
    rowsTotal++;
    const isin = cell(fields, isinIdx).replace(/\s+/g, '').toUpperCase();
    if (!ISIN_RE.test(isin)) {
      // Totals, cash lines and sub-headings have no ISIN.
      noIsin++;
      continue;
    }
    const qRaw = cell(fields, qtyIdx);
    const quantity = parseDecimalNumber(qRaw, ',');
    if (quantity === null) {
      issues.skip(line, `ongeldig aantal ${quote(qRaw)}`);
      continue;
    }
    const vRaw = cell(fields, valueIdx);
    const valueCents = isBlank(vRaw) ? null : parseCents(vRaw, ',');
    const date = (dateIdx >= 0 ? parseDate(cell(fields, dateIdx)) : null) ?? today;
    const portfolio = normalizePortfolio(cell(fields, portfolioIdx)) ?? fallback ?? 'onbekend';

    let group = groups.get(portfolio);
    if (!group) {
      group = { positions: new Map(), allValued: true };
      groups.set(portfolio, group);
    }
    if (valueCents === null) group.allValued = false;
    const existing = group.positions.get(isin);
    if (existing) {
      // The same security on several lines (e.g. lots): add them up.
      merged++;
      existing.quantity += quantity;
      existing.valueCents = existing.valueCents != null && valueCents != null ? existing.valueCents + valueCents : null;
      if (date > existing.date) existing.date = date;
    } else {
      group.positions.set(isin, { isin, name: nullIfEmpty(collapse(cell(fields, nameIdx))), quantity, date, valueCents });
    }
  }

  const accounts: ParsedAccountData[] = [];
  for (const [portfolio, g] of groups) {
    const positions = [...g.positions.values()];
    // When every line states its value, the total is the portfolio value on the newest date.
    const balances =
      g.allValued && positions.length
        ? [{ date: positions.reduce((d, p) => (p.date > d ? p.date : d), positions[0].date), balanceCents: positions.reduce((s, p) => s + (p.valueCents ?? 0), 0) }]
        : [];
    accounts.push({ ref: portfolioRef(portfolio), transactions: [], balances, trades: [], positions });
  }

  if (groups.has('onbekend')) warnings.push('Geen portefeuillenummer gevonden; de posities staan onder portefeuille "onbekend".');
  else if (fallback && groups.size) warnings.push(`Geen kolom "Portefeuille" gevonden; portefeuillenummer ${fallback} gebruikt.`);
  if (dateIdx < 0 && groups.size) warnings.push(`Geen datumkolom gevonden; de posities zijn vastgelegd op ${today}.`);
  if (noIsin) warnings.push(`${noIsin} regel(s) zonder geldige ISIN overgeslagen (bijvoorbeeld totalen of liquide middelen).`);
  if (merged) warnings.push(`${merged} extra regel(s) voor een ISIN die al voorkwam zijn bij elkaar opgeteld.`);
  warnings.push(...issues.toWarnings());
  if (!groups.size) warnings.push('Geen posities gevonden in dit bestand.');
  return { format: 'rabobank_investment_csv', accounts, warnings, rowsTotal };
}
