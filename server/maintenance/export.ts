// Full transaction export as a Dutch CSV: semicolon-separated, comma decimals, UTF-8 with BOM and CRLF
// line endings, so it opens correctly in Excel and Numbers with Dutch regional settings.
//
// One row per category line (the tx_lines view, docs/SPLITS.md rule 1): a split transaction gives one row per
// line with the line's amount, category and memo (or the transaction's note), marked 'Gesplitst: ja' and with
// the whole amount in 'Transactiebedrag'. Summing 'Bedrag' still gives the account totals.
import type { Db } from '../db/db.ts';

const BOM = '﻿';
const SEP = ';';
const EOL = '\r\n';

const HEADER = [
  'Datum', 'Rentedatum', 'Rekening', 'Rekeningnummer', 'Bedrag', 'Valuta', 'Oorspronkelijk bedrag', 'Oorspronkelijke valuta',
  'Naam', 'Tegenpartij', 'Tegenrekening', 'Omschrijving', 'Categorie', 'Categoriegroep', 'Gesplitst', 'Transactiebedrag',
  'Eigen overboeking', 'Status', 'Bron', 'Incassant-ID', 'Machtigingskenmerk', 'Betalingskenmerk', 'Saldo na transactie',
  'Notitie', 'ID',
];

const STATUS_NL: Record<string, string> = { booked: 'Geboekt', pending: 'In behandeling' };
const SOURCE_NL: Record<string, string> = { csv: 'Import', bank: 'Bankkoppeling', manual: 'Handmatig' };

/** Integer cents as a Dutch decimal without thousands separators: -1234567 -> '-12345,67'. */
export function formatCentsNl(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${euros},${rest}`;
}

/**
 * One CSV field. Text fields that a spreadsheet would read as a formula (=, +, -, @, tab, CR at the start)
 * get a leading apostrophe (CSV injection); amounts are passed with `text = false` so '-12,50' stays a number.
 */
export function csvField(value: string | number | null | undefined, text = true): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[";\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

interface ExportRow {
  id: number;
  booking_date: string;
  value_date: string | null;
  account_name: string;
  account_number: string | null;
  amount_cents: number;
  currency: string;
  original_amount_cents: number | null;
  original_currency: string | null;
  payee: string | null;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  description: string | null;
  category_name: string | null;
  group_name: string | null;
  split_id: number | null;
  transaction_amount_cents: number;
  is_transfer: number;
  status: string;
  source: string;
  creditor_id: string | null;
  mandate_ref: string | null;
  payment_ref: string | null;
  balance_after_cents: number | null;
  notes: string | null;
}

/** All transactions (oldest first; split transactions as one row per line) as a CSV string, including the BOM. */
export function exportTransactionsCsv(db: Db): string {
  const stmt = db.prepare(
    `SELECT t.id, t.booking_date, t.value_date, a.name AS account_name,
       COALESCE(a.iban, CASE WHEN a.card_last4 IS NOT NULL THEN '**** ' || a.card_last4 END, a.portfolio_number) AS account_number,
       t.amount_cents, t.currency, p.original_amount_cents, p.original_currency, t.payee, t.counterparty_name,
       t.counterparty_iban, t.description, c.name AS category_name, g.name AS group_name, t.split_id,
       t.transaction_amount_cents, t.is_transfer, t.status, t.source, t.creditor_id, t.mandate_ref, t.payment_ref,
       p.balance_after_cents, t.notes
     FROM tx_lines t
     JOIN transactions p ON p.id = t.id
     JOIN accounts a ON a.id = t.account_id
     LEFT JOIN transaction_splits s ON s.id = t.split_id
     LEFT JOIN categories c ON c.id = t.category_id
     LEFT JOIN category_groups g ON g.id = c.group_id
     ORDER BY t.booking_date, a.sort_order, a.id, t.sequence, t.id, s.sort_order, t.split_id`,
  );
  const lines: string[] = [HEADER.map((h) => csvField(h)).join(SEP)];
  for (const raw of stmt.iterate()) {
    const r = raw as unknown as ExportRow;
    const payee = r.payee || r.counterparty_name || r.description || '';
    lines.push([
      csvField(r.booking_date, false),
      csvField(r.value_date, false),
      csvField(r.account_name),
      csvField(r.account_number),
      csvField(formatCentsNl(r.amount_cents), false),
      csvField(r.currency),
      csvField(formatCentsNl(r.original_amount_cents), false),
      csvField(r.original_currency),
      csvField(payee),
      csvField(r.counterparty_name),
      csvField(r.counterparty_iban),
      csvField(r.description),
      csvField(r.category_name),
      csvField(r.group_name),
      r.split_id !== null ? 'ja' : 'nee',
      csvField(formatCentsNl(r.transaction_amount_cents), false),
      r.is_transfer ? 'ja' : 'nee',
      STATUS_NL[r.status] ?? r.status,
      SOURCE_NL[r.source] ?? r.source,
      csvField(r.creditor_id),
      csvField(r.mandate_ref),
      csvField(r.payment_ref),
      csvField(formatCentsNl(r.balance_after_cents), false),
      csvField(r.notes),
      String(r.id),
    ].join(SEP));
  }
  return BOM + lines.join(EOL) + EOL;
}
