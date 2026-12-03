// Rabobank creditcard CSV export (RA_CC_<last4>_<from>_<to>.csv, older CSV_CC_<date>_<time>.csv).
// 13 columns, comma-separated, Latin-1. 'Tegenrekening IBAN' is the funding betaalrekening, not a
// counterparty. Amounts keep their sign: negative = the card debt grows, so the running sum is the
// card balance (negative = owed). The file has no balance column.
import { ImportError, type NormalizedTx, type ParsedAccountData, type ParsedImport } from '../contracts.ts';
import { detectDelimiter, isBlankRecord, parseCsv } from './csv.ts';
import { columns, findHeaderRow, nullIfEmpty, parseDate, quote, rowIssues } from './common.ts';
import { isBlank, parseCents, parseDecimalNumber } from './numbers.ts';

const COL = {
  fundingIban: 'tegenrekeningiban',
  currency: 'munt',
  card: 'creditcardnummer',
  product: 'productnaam',
  ref: 'transactiereferentie',
  date: 'datum',
  amount: 'bedrag',
  description: 'omschrijving',
  origAmount: 'oorsprbedrag',
  origCurrency: 'oorsprmunt',
  rate: 'koers',
} as const;

export function isRabobankCreditCardHeader(h: Set<string>): boolean {
  return h.has(COL.card) && h.has(COL.amount) && h.has(COL.date);
}

export interface CardMerchant {
  merchant: string;
  city: string;
  country: string;
  wallet: string | null;
}

/**
 * Splits a fixed-width merchant line: name (25 chars), city (13), ISO-3166 alpha-3 country (3), then
 * optionally whitespace and a wallet ('Apple Pay'). Cities may be truncated and run straight into the
 * country code ('ALPHEN AAN DENLD'). Returns null for free-text lines such as
 * 'Verrekening vorig overzicht' or 'OVERBOEKING VAN CREDITCARD NAAR BETAALREKENING'.
 */
export function parseCardMerchant(text: string): CardMerchant | null {
  const s = text.replace(/\s+$/, '');
  if (s.length < 41) return null;
  const country = s.slice(38, 41);
  if (!/^[A-Z]{3}$/.test(country)) return null;
  const rest = s.slice(41);
  let wallet: string | null = null;
  if (rest) {
    // Whatever follows the country code must be separated by whitespace, otherwise the line is just
    // a long free-text description that happens to have capitals at positions 38-41.
    const m = /^\s+(\S.*)$/.exec(rest);
    if (!m) return null;
    wallet = m[1].trim();
  }
  const merchant = s.slice(0, 25).trim();
  if (!merchant) return null;
  return { merchant, city: s.slice(25, 38).trim(), country, wallet };
}

interface PendingRow {
  tx: NormalizedTx;
  ref: string;
  order: number;
}

export function parseRabobankCreditCardCsv(text: string): ParsedImport {
  const { records, unterminatedQuote } = parseCsv(text, detectDelimiter(text));
  const headerIdx = findHeaderRow(records, isRabobankCreditCardHeader);
  if (headerIdx < 0) {
    throw new ImportError('Geen geldige kopregel gevonden. Dit lijkt geen Rabobank-creditcardexport (CSV) te zijn.');
  }
  const cols = columns(records[headerIdx].fields);
  const issues = rowIssues();
  const warnings: string[] = [];
  const cards = new Map<string, { data: ParsedAccountData; rows: PendingRow[] }>();
  let rowsTotal = 0;
  let paddedCard = false;

  for (let r = headerIdx + 1; r < records.length; r++) {
    const { fields, line } = records[r];
    if (isBlankRecord(fields)) continue;
    rowsTotal++;
    const get = (name: string) => cols.get(fields, name);

    const digits = get(COL.card).replace(/\D/g, '');
    if (!digits) {
      issues.skip(line, 'creditcardnummer ontbreekt');
      continue;
    }
    // Spreadsheet programs drop leading zeros ('0123' -> '123'); restore them.
    if (digits.length < 4) paddedCard = true;
    const last4 = digits.length >= 4 ? digits.slice(-4) : digits.padStart(4, '0');

    const bookingDate = parseDate(get(COL.date));
    if (!bookingDate) {
      issues.skip(line, `ongeldige datum ${quote(get(COL.date))}`);
      continue;
    }
    const amountCents = parseCents(get(COL.amount), ',');
    if (amountCents === null) {
      issues.skip(line, `ongeldig bedrag ${quote(get(COL.amount))}`);
      continue;
    }

    const original = cols.raw(fields, COL.description);
    const description = original.trim();
    const merchant = parseCardMerchant(original);
    const currency = (get(COL.currency) || 'EUR').toUpperCase();
    const ref = get(COL.ref);

    let card = cards.get(last4);
    if (!card) {
      const product = get(COL.product) || 'Rabo Creditcard';
      card = {
        data: {
          ref: { kind: 'card', key: last4, type: 'credit_card', currency, name: `${product} ...${last4}`, iban: null },
          transactions: [],
          balances: [],
        },
        rows: [],
      };
      cards.set(last4, card);
      warnings.push(`Creditcard ...${last4}: deze export bevat geen saldo, dus het openstaande bedrag van vóór de eerste transactie ontbreekt. Leg het openstaande bedrag één keer vast bij de rekening.`);
    }

    const raw: Record<string, unknown> = cols.rowObject(fields);
    if (merchant) raw._merchant = merchant;
    const origAmountRaw = get(COL.origAmount);
    card.rows.push({
      ref,
      order: r,
      tx: {
        externalId: '', // assigned below
        bookingDate,
        valueDate: null,
        amountCents,
        currency,
        originalAmountCents: isBlank(origAmountRaw) ? null : parseCents(origAmountRaw, ','),
        originalCurrency: nullIfEmpty(get(COL.origCurrency))?.toUpperCase() ?? null,
        fxRate: isBlank(get(COL.rate)) ? null : parseDecimalNumber(get(COL.rate), ','),
        description,
        counterpartyName: merchant ? merchant.merchant : null,
        counterpartyIban: null, // 'Tegenrekening IBAN' is the user's own funding account
        creditorId: null,
        mandateRef: null,
        paymentRef: nullIfEmpty(ref),
        bankCode: null,
        balanceAfterCents: null,
        sequence: null,
        status: 'booked',
        raw,
      },
    });
  }

  const accounts: ParsedAccountData[] = [];
  for (const card of cards.values()) {
    assignExternalIds(card.rows);
    card.data.transactions = card.rows.sort((a, b) => a.order - b.order).map((p) => p.tx);
    accounts.push(card.data);
  }

  if (paddedCard) warnings.push('Een creditcardnummer had minder dan 4 cijfers en is aangevuld met voorloopnullen.');
  if (unterminatedQuote) warnings.push('Het bestand eindigt midden in een veld tussen aanhalingstekens; de laatste regel is mogelijk onvolledig.');
  warnings.push(...issues.toWarnings());
  if (rowsTotal === 0) warnings.push('Geen transacties gevonden in dit bestand.');
  return { format: 'rabobank_creditcard_csv', accounts, warnings, rowsTotal };
}

/**
 * externalId = 'cc:<Transactiereferentie>', with '#2', '#3' for later rows sharing a reference.
 * "Later" is decided by (date, amount, description) and only then by file order, so the ids do not
 * depend on whether the export lists rows oldest-first or newest-first. Rows without a reference get
 * 'cch:<date>:<amount>:<description>#n'; rows sharing that key are identical, so order is irrelevant.
 */
function assignExternalIds(rows: PendingRow[]): void {
  const byKey = new Map<string, PendingRow[]>();
  for (const row of rows) {
    const key = row.ref ? `cc:${row.ref}` : `cch:${row.tx.bookingDate}:${row.tx.amountCents}:${row.tx.description}`;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  for (const [key, list] of byKey) {
    // Several different bookings under one reference: give each its own content-based id, so an id never
    // depends on which other rows of that reference happen to be in this export.
    const contentKey = (row: PendingRow) => `${row.tx.bookingDate}:${row.tx.amountCents}:${row.tx.description}`;
    if (key.startsWith('cc:') && new Set(list.map(contentKey)).size > 1) {
      const counts = new Map<string, number>();
      for (const row of [...list].sort((a, b) => a.order - b.order)) {
        const base = `${key}:${row.tx.bookingDate}:${row.tx.amountCents}`;
        const n = (counts.get(base) ?? 0) + 1;
        counts.set(base, n);
        row.tx.externalId = n === 1 ? base : `${base}#${n}`;
      }
      continue;
    }
    list.sort(
      (a, b) =>
        cmp(a.tx.bookingDate, b.tx.bookingDate) ||
        a.tx.amountCents - b.tx.amountCents ||
        cmp(a.tx.description, b.tx.description) ||
        a.order - b.order,
    );
    list.forEach((row, i) => {
      if (key.startsWith('cch:')) row.tx.externalId = `${key}#${i + 1}`;
      else row.tx.externalId = i === 0 ? key : `${key}#${i + 1}`;
    });
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
