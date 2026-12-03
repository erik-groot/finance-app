// Rabobank betaalrekening / spaarrekening CSV export (CSV_A_<IBAN>_EUR_<from>_<to>.csv).
// Comma-separated, all fields quoted, usually Latin-1. Columns are mapped by name, never by position.
import { createHash } from 'node:crypto';
import { ImportError, type NormalizedTx, type ParsedAccountData, type ParsedBalance, type ParsedImport } from '../contracts.ts';
import { detectDelimiter, isBlankRecord, parseCsv } from './csv.ts';
import { accountNameForIban, collapse, columns, findHeaderRow, normHeader, normalizeIban, nullIfEmpty, parseDate, quote, rowIssues } from './common.ts';
import { isBlank, parseCents, parseDecimalNumber } from './numbers.ts';

/** Normalised header names (see normHeader). */
const COL = {
  iban: 'ibanbban',
  currency: 'munt',
  seq: 'volgnr',
  date: 'datum',
  valueDate: 'rentedatum',
  amount: 'bedrag',
  balance: 'saldonatrn',
  cpIban: 'tegenrekeningibanbban',
  cpName: 'naamtegenpartij',
  ultimateName: 'naamuiteindelijkepartij',
  code: 'code',
  txRef: 'transactiereferentie',
  mandate: 'machtigingskenmerk',
  creditor: 'incassantid',
  paymentRef: 'betalingskenmerk',
  origAmount: 'oorsprbedrag',
  origCurrency: 'oorsprmunt',
  rate: 'koers',
} as const;

/** Header test used by format detection. */
export function isRabobankAccountHeader(h: Set<string>): boolean {
  return h.has(COL.iban) && h.has(COL.amount) && (h.has(COL.seq) || h.has(COL.balance));
}

interface Group {
  data: ParsedAccountData;
  seen: Map<string, string>; // externalId -> row signature (in-file duplicate detection)
  occurrences: Map<string, number>; // fallback-id base -> count
  lastBalance: Map<string, { seq: bigint | null; order: number; cents: number }>;
}

export function parseRabobankAccountCsv(text: string): ParsedImport {
  const { records, unterminatedQuote } = parseCsv(text, detectDelimiter(text));
  const headerIdx = findHeaderRow(records, isRabobankAccountHeader);
  if (headerIdx < 0) {
    throw new ImportError('Geen geldige kopregel gevonden. Dit lijkt geen Rabobank-rekeningexport (CSV) te zijn.');
  }
  const cols = columns(records[headerIdx].fields);
  const missing = [
    [COL.iban, 'IBAN/BBAN'],
    [COL.date, 'Datum'],
    [COL.amount, 'Bedrag'],
  ].filter(([n]) => !cols.has(n)).map(([, label]) => `"${label}"`);
  if (missing.length) {
    throw new ImportError(`Deze Rabobank-export mist de kolom(men) ${missing.join(', ')}.`);
  }
  // Omschrijving-1..3 in numeric order, wherever they are in the file.
  const descNo = (i: number) => Number(/\d+$/.exec(normHeader(cols.header[i]))?.[0] ?? 0);
  const descCols = cols.matching((h) => /^omschrijving\d*$/.test(h)).sort((a, b) => descNo(a) - descNo(b));
  const hasSeq = cols.has(COL.seq);

  const issues = rowIssues();
  const warnings: string[] = [];
  const groups = new Map<string, Group>();
  let rowsTotal = 0;
  let duplicates = 0;
  let badBalances = 0;
  let missingSeq = 0;

  for (let r = headerIdx + 1; r < records.length; r++) {
    const { fields, line } = records[r];
    if (isBlankRecord(fields)) continue;
    rowsTotal++;
    const get = (name: string) => cols.get(fields, name);

    const iban = normalizeIban(get(COL.iban));
    if (!iban) {
      issues.skip(line, 'rekeningnummer (IBAN/BBAN) ontbreekt');
      continue;
    }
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
    // Volgnr is zero-padded ('000000000000007299'); the id uses it as an integer. A non-numeric value
    // is still a bank-assigned key; an empty one falls back to a content id.
    let seq: bigint | null = null;
    let seqKey: string | null = null;
    if (hasSeq) {
      const v = get(COL.seq).replace(/\s+/g, '');
      if (/^\d+$/.test(v)) {
        seq = BigInt(v);
        seqKey = seq.toString();
      } else if (v) seqKey = v;
      else missingSeq++;
    }

    let balanceAfterCents: number | null = null;
    if (!isBlank(get(COL.balance))) {
      balanceAfterCents = parseCents(get(COL.balance), ',');
      if (balanceAfterCents === null) badBalances++;
    }

    const description = collapse(descCols.map((i) => fields[i] ?? '').join(' '));
    const counterpartyName = nullIfEmpty(collapse(get(COL.cpName))) ?? nullIfEmpty(collapse(get(COL.ultimateName)));
    const counterpartyIban = normalizeIban(get(COL.cpIban));
    const currency = (get(COL.currency) || 'EUR').toUpperCase();

    let group = groups.get(iban);
    if (!group) {
      group = {
        data: {
          ref: { kind: 'iban', key: iban, type: 'checking', currency, name: accountNameForIban(iban, 'Rabobank'), iban },
          transactions: [],
          balances: [],
        },
        seen: new Map(),
        occurrences: new Map(),
        lastBalance: new Map(),
      };
      groups.set(iban, group);
    }

    let externalId: string;
    if (seqKey !== null) {
      externalId = `rabo:${iban}:${seqKey}`;
    } else {
      // No Volgnr (unusual export): content-based id, numbered per identical row.
      const digest = createHash('sha256').update(`${description}|${counterpartyName ?? ''}|${counterpartyIban ?? ''}`).digest('hex').slice(0, 12);
      const base = `raboh:${iban}:${bookingDate}:${amountCents}:${digest}`;
      const n = (group.occurrences.get(base) ?? 0) + 1;
      group.occurrences.set(base, n);
      externalId = `${base}#${n}`;
    }

    // The same Volgnr twice (e.g. two overlapping exports pasted together): keep the first.
    const signature = fields.join('\u0001');
    const prev = group.seen.get(externalId);
    if (prev !== undefined) {
      if (prev === signature) duplicates++;
      else issues.skip(line, `volgnummer ${seqKey} komt al eerder in het bestand voor met andere gegevens`);
      continue;
    }
    group.seen.set(externalId, signature);

    const origAmountRaw = get(COL.origAmount);
    const tx: NormalizedTx = {
      externalId,
      bookingDate,
      valueDate: parseDate(get(COL.valueDate)),
      amountCents,
      currency,
      originalAmountCents: isBlank(origAmountRaw) ? null : parseCents(origAmountRaw, ','),
      originalCurrency: nullIfEmpty(get(COL.origCurrency))?.toUpperCase() ?? null,
      fxRate: isBlank(get(COL.rate)) ? null : parseDecimalNumber(get(COL.rate), ','),
      description,
      counterpartyName,
      counterpartyIban,
      creditorId: nullIfEmpty(get(COL.creditor)),
      mandateRef: nullIfEmpty(get(COL.mandate)),
      paymentRef: nullIfEmpty(get(COL.paymentRef)) ?? nullIfEmpty(get(COL.txRef)),
      bankCode: nullIfEmpty(get(COL.code))?.toLowerCase() ?? null,
      balanceAfterCents,
      sequence: seq !== null && seq <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(seq) : null,
      status: 'booked',
      raw: cols.rowObject(fields),
    };
    group.data.transactions.push(tx);

    // End-of-day balance = 'Saldo na trn' of the row with the highest Volgnr on that date
    // (file order breaks ties / stands in when there is no Volgnr).
    if (balanceAfterCents !== null) {
      const cur = group.lastBalance.get(bookingDate);
      const later = !cur || (seq !== null && cur.seq !== null ? seq > cur.seq : r > cur.order);
      if (later) group.lastBalance.set(bookingDate, { seq, order: r, cents: balanceAfterCents });
    }
  }

  const accounts: ParsedAccountData[] = [];
  for (const g of groups.values()) {
    const balances: ParsedBalance[] = [...g.lastBalance.entries()]
      .map(([date, b]) => ({ date, balanceCents: b.cents }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    g.data.balances = balances;
    if (looksLikeSavings(g.data.transactions)) {
      g.data.ref.type = 'savings';
      g.data.ref.name = g.data.ref.name?.replace(/^Rabobank/, 'Rabo Spaarrekening');
    }
    accounts.push(g.data);
  }

  if (!hasSeq) warnings.push('Het bestand heeft geen kolom "Volgnr"; dubbele regels worden herkend op datum, bedrag en omschrijving.');
  if (missingSeq > 0) warnings.push(`${missingSeq} regel(s) zonder volgnummer; dubbele regels worden daar herkend op datum, bedrag en omschrijving.`);
  if (duplicates > 0) warnings.push(`${duplicates} dubbele regel(s) in het bestand genegeerd (zelfde volgnummer).`);
  if (badBalances > 0) warnings.push(`${badBalances} regel(s) met een ongeldig "Saldo na trn"; het saldo van die regels is niet gebruikt.`);
  if (unterminatedQuote) warnings.push('Het bestand eindigt midden in een veld tussen aanhalingstekens; de laatste regel is mogelijk onvolledig.');
  warnings.push(...issues.toWarnings());
  if (rowsTotal === 0) warnings.push('Geen transacties gevonden in dit bestand.');

  return { format: 'rabobank_account_csv', accounts, warnings, rowsTotal };
}

/** Rabobank codes for card payments, direct debits, iDEAL, cash and similar: never seen on a savings account. */
const PAYMENT_CODES = new Set(['bc', 'ba', 'bea', 'gea', 'ga', 'id', 'ei', 'ac', 'db', 'df']);

/**
 * A spaarrekening only moves money to and from one or two fixed counter accounts plus interest. A betaalrekening
 * always has card payments, direct debits or iDEAL. Used only to pick the type of a NEW account; the user can
 * change it in the app.
 */
export function looksLikeSavings(txs: NormalizedTx[]): boolean {
  if (txs.length === 0) return false;
  if (txs.some((t) => PAYMENT_CODES.has((t.bankCode ?? '').toLowerCase()))) return false;
  const counterparties = new Set(txs.map((t) => t.counterpartyIban).filter((x): x is string => !!x));
  if (counterparties.size > 2) return false;
  return txs.some((t) => /\b(rente|spaar)/i.test(t.description) || t.counterpartyIban !== null);
}
