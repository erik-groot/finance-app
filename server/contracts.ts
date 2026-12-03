// Internal contracts between server modules (importers / bank sync -> ledger ingest).
import type { AccountType, ImportFormat, TxStatus } from '../shared/types.ts';

/** Identifies which account a batch of parsed data belongs to. */
export interface AccountRef {
  kind: 'iban' | 'card' | 'portfolio' | 'eb';
  /** IBAN (uppercase, no spaces) | card last 4 digits | portfolio number | Enable Banking identification_hash */
  key: string;
  type: AccountType;
  currency: string;
  /** Suggested display name for a newly created account (Dutch), e.g. 'Rabo Betaalrekening ...1234' */
  name?: string;
  /** IBAN when known (also for kind 'eb' and 'card' = funding account is NOT this) */
  iban?: string | null;
}

/** A transaction normalised from any source (CSV, CAMT.053, Enable Banking). */
export interface NormalizedTx {
  /** Dedup key, unique within the account and stable across re-imports of the same source.
   *  Rabobank CSV: `rabo:<IBAN>:<Volgnr>`; credit card: `cc:<Transactiereferentie>[#n]`;
   *  Enable Banking: `eb:<entry_reference>` (fallback `ebh:<hash>`); pending EB rows may use `ebp:<hash>`. */
  externalId: string;
  bookingDate: string;              // YYYY-MM-DD
  valueDate?: string | null;
  amountCents: number;              // signed from the account's perspective (negative = out)
  currency: string;
  originalAmountCents?: number | null;
  originalCurrency?: string | null;
  fxRate?: number | null;
  description: string;              // joined remittance info / Omschrijving-1..3
  counterpartyName?: string | null;
  counterpartyIban?: string | null; // uppercase, no spaces
  creditorId?: string | null;       // SEPA incassant ID
  mandateRef?: string | null;       // machtigingskenmerk
  paymentRef?: string | null;       // betalingskenmerk / end-to-end id
  bankCode?: string | null;         // Rabobank 'Code' (e.g. 'bc', 'ei', 'id', 'tb') / bank_transaction_code
  balanceAfterCents?: number | null;
  sequence?: number | null;         // Rabobank Volgnr
  status: TxStatus;
  raw: unknown;                     // original row/object, stored as raw_json
}

export interface ParsedBalance {
  date: string;                     // balance at END of this date
  balanceCents: number;
}

export interface ParsedTrade {
  externalId: string;
  date: string;
  kind: 'buy' | 'sell' | 'dividend' | 'fee' | 'interest' | 'other';
  isin?: string | null;
  securityName?: string | null;
  quantity?: number | null;
  price?: number | null;
  amountCents?: number | null;      // cash effect, negative for buys/fees
  description?: string | null;
  raw: unknown;
}

export interface ParsedPosition {
  isin: string;
  name?: string | null;
  quantity: number;
  date: string;
  valueCents?: number | null;       // when the source states the value
}

export interface ParsedAccountData {
  ref: AccountRef;
  transactions: NormalizedTx[];
  /** End-of-day balances, e.g. last 'Saldo na trn' per day, or EB closing booked balance. */
  balances: ParsedBalance[];
  trades?: ParsedTrade[];
  positions?: ParsedPosition[];
  /** Bank feeds only: false when the fetch was partial, so pending rows missing from the batch must be kept. */
  pendingComplete?: boolean;
}

export interface ParsedImport {
  format: ImportFormat;
  accounts: ParsedAccountData[];
  warnings: string[];               // Dutch, user-facing
  rowsTotal: number;
}

export interface IngestOptions {
  source: 'csv' | 'bank';
  importId?: number | null;
  connectionId?: number | null;     // Enable Banking connection (source = 'bank')
}

export interface IngestResult {
  accounts: Array<{ accountId: number; name: string; created: boolean; rowsNew: number; rowsDuplicate: number }>;
  rowsNew: number;
  rowsDuplicate: number;
  warnings: string[];
}

/** Thrown by importers for unrecognised / malformed files. Message is Dutch and user-facing. */
export class ImportError extends Error {}
