// Enable Banking API shapes (subset we use). Field names follow the API (snake_case).
// Everything the bank fills in is optional/nullable in practice, so be defensive when reading.

export interface EbAmount {
  currency: string;
  amount: string; // decimal string with '.' separator, e.g. '12.34'
}

export interface EbGenericIdentification {
  identification: string;
  scheme_name?: string | null;
  issuer?: string | null;
}

/** Rabobank quirk: both iban and other can be null. */
export interface EbAccountIdentification {
  iban?: string | null;
  other?: EbGenericIdentification | null;
}

export interface EbParty {
  name?: string | null;
  postal_address?: unknown;
}

export interface EbBankTransactionCode {
  description?: string | null;
  code?: string | null;
  sub_code?: string | null;
}

export interface EbExchangeRate {
  unit_currency?: string | null;
  exchange_rate?: string | null;
  rate_type?: string | null;
  contract_identification?: string | null;
  instructed_amount?: EbAmount | null;
}

export interface EbTransaction {
  entry_reference?: string | null;
  transaction_id?: string | null; // can change between calls: never use as a key
  merchant_category_code?: string | null;
  transaction_amount: EbAmount;
  creditor?: EbParty | null;
  creditor_account?: EbAccountIdentification | null;
  debtor?: EbParty | null;
  debtor_account?: EbAccountIdentification | null;
  bank_transaction_code?: EbBankTransactionCode | null;
  credit_debit_indicator?: string | null; // 'CRDT' | 'DBIT'
  status?: string | null; // 'BOOK' | 'PDNG' | 'CNCL' | 'HOLD' | 'OTHR' | 'RJCT' | 'SCHD'
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  balance_after_transaction?: EbAmount | null;
  reference_number?: string | null;
  remittance_information?: string[] | null;
  note?: string | null;
  exchange_rate?: EbExchangeRate | null;
}

export interface EbBalance {
  name?: string | null;
  balance_amount: EbAmount;
  balance_type: string; // 'CLBD' | 'ITAV' | 'XPCD' | 'CLAV' | 'ITBD' | 'OPBD' | ...
  last_change_date_time?: string | null;
  reference_date?: string | null;
  last_committed_transaction?: string | null;
}

export interface EbAspsp {
  name: string;
  country: string;
  logo?: string;
  bic?: string;
  maximum_consent_validity?: number | null; // seconds
  psu_types?: string[];
  auth_methods?: unknown[];
  required_psu_headers?: string[] | null;
  beta?: boolean;
}

export interface EbSessionAccount {
  uid: string;
  identification_hash: string;
  identification_hashes?: string[];
  account_id?: EbAccountIdentification | null;
  all_account_ids?: EbGenericIdentification[] | null;
  name?: string | null;
  details?: string | null;
  product?: string | null;
  currency?: string | null;
  cash_account_type?: string | null; // 'CACC' current, 'SVGS' savings, 'CARD' card, ...
  usage?: string | null;
}

export interface EbSession {
  session_id: string;
  accounts: EbSessionAccount[];
  aspsp?: { name: string; country: string };
  psu_type?: string;
  access?: { valid_until?: string | null };
}

export interface EbSessionStatus {
  status?: string; // 'AUTHORIZED' | 'CLOSED' | 'EXPIRED' | 'INVALID' | 'PENDING_AUTHORIZATION' | 'REVOKED' | ...
  accounts?: string[];
  access?: { valid_until?: string | null };
  [key: string]: unknown;
}

export interface EbAuthResponse {
  url: string;
  authorization_id: string;
  psu_id_hash?: string;
}

export interface EbTransactionsPage {
  transactions: EbTransaction[];
  continuation_key?: string | null;
}

export type EbStrategy = 'default' | 'longest';

export interface EbTransactionQuery {
  dateFrom?: string | null;
  dateTo?: string | null;
  strategy?: EbStrategy;
  continuationKey?: string | null;
  transactionStatus?: string | null;
}

/** PSU headers ('user present'). Send all required headers or none. */
export type PsuHeaders = Record<string, string>;
