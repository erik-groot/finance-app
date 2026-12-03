// Enable Banking -> ledger mapping: transactions to NormalizedTx, balances to an end-of-day ParsedBalance.
import { createHash } from 'node:crypto';
import type { NormalizedTx, ParsedBalance } from '../contracts.ts';
import type { TxStatus } from '../../shared/types.ts';
import { addDays, dateInZone, isValidDate, todayLocal } from '../../shared/dates.ts';
import type { EbAccountIdentification, EbBalance, EbGenericIdentification, EbSessionAccount, EbTransaction } from './types.ts';

const IBAN_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;

/**
 * Exact decimal string -> integer cents, using string arithmetic only ('12.34' -> 1234, '-0.5' -> -50).
 * More than two decimals are rounded half away from zero. Returns null for anything that is not a plain number.
 */
export function parseAmountCents(input: unknown): number | null {
  if (input == null) return null;
  const s = String(input).trim();
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const intDigits = m[2] ?? '';
  const frac = m[3] ?? '';
  if (intDigits === '' && frac === '') return null;
  const int = intDigits.replace(/^0+(?=\d)/, '') || '0';
  if (int.length > 13) return null; // > 10^13 EUR: not a real amount, and beyond safe integer cents
  let cents = Number(int) * 100 + Number((frac + '00').slice(0, 2));
  if (frac.length > 2 && frac.charCodeAt(2) >= 53 /* '5' */) cents += 1;
  return m[1] === '-' && cents !== 0 ? -cents : cents;
}

export function normalizeIban(s: string | null | undefined): string | null {
  if (!s) return null;
  const v = String(s).replace(/[\s ]/g, '').toUpperCase();
  return IBAN_RE.test(v) ? v : null;
}

function ibanFromGeneric(g: EbGenericIdentification | null | undefined): string | null {
  if (!g || typeof g.identification !== 'string') return null;
  const scheme = (g.scheme_name ?? '').toUpperCase();
  if (scheme && scheme !== 'IBAN') return null;
  return normalizeIban(g.identification);
}

/** IBAN of an account identification. Rabobank quirk: `iban` and `other` can both be null. */
export function ibanOf(acct: EbAccountIdentification | null | undefined): string | null {
  if (!acct) return null;
  return normalizeIban(acct.iban) ?? ibanFromGeneric(acct.other);
}

/** IBAN of a session account (account_id, then all_account_ids). */
export function sessionAccountIban(a: EbSessionAccount): string | null {
  const direct = ibanOf(a.account_id);
  if (direct) return direct;
  for (const g of a.all_account_ids ?? []) {
    const v = ibanFromGeneric(g);
    if (v) return v;
  }
  return null;
}

function dateOnly(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const d = v.trim().slice(0, 10);
  return isValidDate(d) ? d : null;
}

function clean(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s : null;
}

/** 'booked' / 'pending', or null for transactions that never happened (cancelled / rejected). */
export function ebStatus(t: EbTransaction): TxStatus | null {
  const s = (t.status ?? '').trim().toUpperCase();
  if (s === 'CNCL' || s === 'RJCT') return null;
  if (s === 'PDNG' || s === 'HOLD' || s === 'SCHD') return 'pending';
  return 'booked'; // BOOK, OTHR, or missing
}

/** Remittance lines joined with a space (fallback: note, then the bank transaction code description). */
export function ebDescription(t: EbTransaction): string {
  const remit = Array.isArray(t.remittance_information)
    ? t.remittance_information.filter((x): x is string => typeof x === 'string').join(' ')
    : '';
  return clean(remit) ?? clean(t.note) ?? clean(t.bank_transaction_code?.description) ?? '';
}

// SEPA creditor identifier (incassant ID), e.g. NL98ZZZ999999999999, when the bank puts it in the remittance text.
const CREDITOR_ID_RE = /\b(?:incassant(?:\s*id)?|creditor\s*id)\s*:?\s*([A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{4,28})\b/i;
const MANDATE_RE = /\b(?:kenmerk\s+machtiging|machtigingskenmerk|machtiging(?:\s*id)?|mandate\s*(?:id|ref(?:erence)?))\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-_./+]{0,34})/i;

interface Direction {
  cents: number;
  counterpartyName: string | null;
  counterpartyIban: string | null;
}

function direction(t: EbTransaction, accountIban: string | null): Direction {
  const raw = parseAmountCents(t.transaction_amount?.amount);
  if (raw === null) throw new Error(`Ongeldig bedrag in banktransactie: ${JSON.stringify(t.transaction_amount?.amount ?? null)}`);
  const indicator = (t.credit_debit_indicator ?? '').trim().toUpperCase();
  const outgoing = indicator === 'DBIT' || (indicator !== 'CRDT' && raw < 0);
  const cents = outgoing ? -Math.abs(raw) : Math.abs(raw);

  // Debit: the counterparty is the creditor. Credit: the debtor.
  let party = outgoing ? t.creditor : t.debtor;
  let acct = outgoing ? t.creditor_account : t.debtor_account;
  const own = normalizeIban(accountIban);
  const otherAcct = outgoing ? t.debtor_account : t.creditor_account;
  // Some banks fill the sides the other way around: if the "counterparty" is our own IBAN, use the other side.
  if (own && ibanOf(acct) === own && ibanOf(otherAcct) && ibanOf(otherAcct) !== own) {
    party = outgoing ? t.debtor : t.creditor;
    acct = otherAcct;
  }
  return { cents, counterpartyName: clean(party?.name), counterpartyIban: ibanOf(acct) };
}

/** Stable identity of a transaction without an entry_reference (occurrence index added separately). */
function tupleKey(bookingDate: string, d: Direction, description: string): string {
  return [bookingDate, String(d.cents), d.counterpartyIban ?? '', d.counterpartyName ?? '', description].join('|');
}

function hashId(tuple: string, occurrence: number): string {
  return createHash('sha256').update(`${tuple}|${occurrence}`).digest('hex').slice(0, 32);
}

function bookingDateOf(t: EbTransaction): string {
  const d = dateOnly(t.booking_date) ?? dateOnly(t.value_date) ?? dateOnly(t.transaction_date);
  if (!d) throw new Error('Banktransactie zonder geldige datum');
  return d;
}

/**
 * Map one Enable Banking transaction. Sign from credit_debit_indicator (DBIT = money out), counterparty from
 * the opposite side. externalId: booked `eb:<entry_reference>`; without entry_reference `ebh:<hash>`;
 * pending `ebp:<hash>`. `occurrence` disambiguates identical transactions (two equal coffees on one day);
 * use mapEbTransactions to compute it for a batch.
 */
export function mapEbTransaction(t: EbTransaction, accountIban: string | null, occurrence = 0): NormalizedTx {
  const status = ebStatus(t) ?? 'pending';
  const bookingDate = bookingDateOf(t);
  const d = direction(t, accountIban);
  const description = ebDescription(t);
  const entryRef = clean(t.entry_reference);

  let externalId: string;
  if (status === 'booked' && entryRef) externalId = `eb:${entryRef}`;
  else externalId = `${status === 'booked' ? 'ebh' : 'ebp'}:${hashId(tupleKey(bookingDate, d, description), occurrence)}`;

  const currency = clean(t.transaction_amount?.currency)?.toUpperCase() ?? 'EUR';
  let originalAmountCents: number | null = null;
  let originalCurrency: string | null = null;
  let fxRate: number | null = null;
  const fx = t.exchange_rate;
  if (fx) {
    const instructed = fx.instructed_amount;
    const instructedCents = parseAmountCents(instructed?.amount);
    const instructedCurrency = clean(instructed?.currency)?.toUpperCase() ?? null;
    if (instructedCents !== null && instructedCurrency && instructedCurrency !== currency) {
      originalAmountCents = Math.sign(d.cents || 1) * Math.abs(instructedCents);
      originalCurrency = instructedCurrency;
    }
    const rate = Number(fx.exchange_rate);
    if (fx.exchange_rate != null && Number.isFinite(rate) && rate > 0) fxRate = rate;
  }

  const remitText = description;
  const paymentRef = clean(t.reference_number);
  const code = [clean(t.bank_transaction_code?.code), clean(t.bank_transaction_code?.sub_code)].filter(Boolean).join('-');

  return {
    externalId,
    bookingDate,
    valueDate: dateOnly(t.value_date),
    amountCents: d.cents,
    currency,
    originalAmountCents,
    originalCurrency,
    fxRate,
    description,
    counterpartyName: d.counterpartyName,
    counterpartyIban: d.counterpartyIban,
    creditorId: CREDITOR_ID_RE.exec(remitText)?.[1]?.toUpperCase() ?? null,
    mandateRef: MANDATE_RE.exec(remitText)?.[1] ?? null,
    paymentRef: paymentRef && paymentRef.toUpperCase() !== 'NOTPROVIDED' ? paymentRef : null,
    bankCode: code || null,
    balanceAfterCents: parseAmountCents(t.balance_after_transaction?.amount),
    sequence: null,
    status,
    raw: t,
  };
}

export interface MapBatchResult {
  transactions: NormalizedTx[];
  /** Dutch, user-facing notes about skipped rows. */
  warnings: string[];
  skipped: number;
}

/**
 * Map a batch (all pages of one account). Drops cancelled/rejected rows and exact duplicates (same
 * entry_reference twice), and numbers identical hash-identified rows so each keeps its own stable id.
 */
export function mapEbTransactions(list: EbTransaction[], accountIban: string | null): MapBatchResult {
  const out: NormalizedTx[] = [];
  const warnings: string[] = [];
  const seenIds = new Set<string>();
  const occurrences = new Map<string, number>();
  let skipped = 0;
  let invalid = 0;

  for (const t of list) {
    if (!t || typeof t !== 'object') { invalid++; continue; }
    const status = ebStatus(t);
    if (status === null) { skipped++; continue; }
    try {
      let occurrence = 0;
      if (status === 'pending' || !clean(t.entry_reference)) {
        const key = `${status}|${tupleKey(bookingDateOf(t), direction(t, accountIban), ebDescription(t))}`;
        occurrence = occurrences.get(key) ?? 0;
        occurrences.set(key, occurrence + 1);
      }
      const tx = mapEbTransaction(t, accountIban, occurrence);
      if (seenIds.has(tx.externalId)) { skipped++; continue; }
      seenIds.add(tx.externalId);
      out.push(tx);
    } catch {
      invalid++;
    }
  }
  if (invalid > 0) warnings.push(`${invalid} ${invalid === 1 ? 'banktransactie is' : 'banktransacties zijn'} overgeslagen (onleesbaar bedrag of datum).`);
  return { transactions: out, warnings, skipped: skipped + invalid };
}

// Booked balances first: "available" balances can include an overdraft limit, "expected" includes pending items.
const BALANCE_PRIORITY = ['CLBD', 'ITBD', 'XPCD', 'ITAV', 'CLAV', 'OPBD', 'PRCD', 'FWAV', 'INFO'];

/**
 * Pick the most useful balance as an end-of-day snapshot: CLBD, then ITBD, XPCD, ITAV, CLAV, OPBD.
 * The date is the balance's reference date (or the date of its last change, or today). An opening balance
 * (OPBD) is the closing balance of the day before. Dates are never after `today`.
 */
export function pickBalance(balances: EbBalance[] | null | undefined, today: string = todayLocal(), timeZone?: string): ParsedBalance | null {
  if (!Array.isArray(balances)) return null;
  const usable = balances
    .filter((b) => b && typeof b === 'object')
    .map((b) => ({ b, cents: parseAmountCents(b.balance_amount?.amount), type: String(b.balance_type ?? '').toUpperCase() }))
    .filter((x): x is { b: EbBalance; cents: number; type: string } => x.cents !== null);
  if (usable.length === 0) return null;
  const rank = (type: string) => {
    const i = BALANCE_PRIORITY.indexOf(type);
    return i < 0 ? BALANCE_PRIORITY.length : i;
  };
  const best = usable.reduce((a, c) => (rank(c.type) < rank(a.type) ? c : a));

  let date = dateOnly(best.b.reference_date);
  if (!date && best.b.last_change_date_time) {
    const t = new Date(best.b.last_change_date_time);
    if (!Number.isNaN(t.getTime())) date = timeZone ? dateInZone(t, timeZone) : dateInZone(t);
  }
  if (!date) date = today;
  if (best.type === 'OPBD') date = addDays(date, -1);
  if (date > today) date = today;
  return { date, balanceCents: best.cents };
}
