-- Initial schema. Amounts are integer cents (EUR). Dates are 'YYYY-MM-DD' (local, Europe/Amsterdam).
-- Timestamps are ISO-8601 UTC strings.

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE bank_connections (
  id            INTEGER PRIMARY KEY,
  provider      TEXT NOT NULL DEFAULT 'enablebanking',
  aspsp_name    TEXT NOT NULL,
  aspsp_country TEXT NOT NULL,
  session_id    TEXT UNIQUE,
  status        TEXT NOT NULL CHECK (status IN ('pending','active','expired','revoked','error')),
  auth_state    TEXT,                 -- random CSRF state while status = 'pending'
  valid_until   TEXT,                 -- ISO timestamp when the PSD2 consent ends
  accounts_json TEXT,                 -- raw accounts[] from POST /sessions
  history_fetched INTEGER NOT NULL DEFAULT 0, -- 1 once the one-time full-history fetch ran
  last_sync_at  TEXT,
  last_error    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE accounts (
  id                     INTEGER PRIMARY KEY,
  name                   TEXT NOT NULL,
  type                   TEXT NOT NULL CHECK (type IN ('checking','savings','credit_card','investment','cash','loan','other')),
  institution            TEXT NOT NULL DEFAULT 'Rabobank',
  iban                   TEXT UNIQUE,     -- checking / savings
  card_last4             TEXT,            -- credit card (last 4 digits)
  portfolio_number       TEXT,            -- investment account / portefeuille
  currency               TEXT NOT NULL DEFAULT 'EUR',
  color                  TEXT,
  include_in_net_worth   INTEGER NOT NULL DEFAULT 1,
  is_archived            INTEGER NOT NULL DEFAULT 0,
  sort_order             INTEGER NOT NULL DEFAULT 0,
  eb_connection_id       INTEGER REFERENCES bank_connections(id) ON DELETE SET NULL,
  eb_account_uid         TEXT,            -- changes on every re-consent
  eb_identification_hash TEXT,            -- stable across re-consents
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX accounts_card ON accounts(card_last4) WHERE card_last4 IS NOT NULL;
CREATE UNIQUE INDEX accounts_portfolio ON accounts(portfolio_number) WHERE portfolio_number IS NOT NULL;

-- Category groups exist so envelope budgeting (YNAB-style) can be added later on top of the same categories.
CREATE TABLE category_groups (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('expense','income','transfer')),
  sort_order INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE categories (
  id         INTEGER PRIMARY KEY,
  group_id   INTEGER NOT NULL REFERENCES category_groups(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#8a8f98',
  icon       TEXT,
  is_hidden  INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (group_id, name)
) STRICT;

CREATE TABLE imports (
  id             INTEGER PRIMARY KEY,
  filename       TEXT NOT NULL,
  format         TEXT NOT NULL,
  rows_total     INTEGER NOT NULL DEFAULT 0,
  rows_new       INTEGER NOT NULL DEFAULT 0,
  rows_duplicate INTEGER NOT NULL DEFAULT 0,
  warnings_json  TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE rules (
  id            INTEGER PRIMARY KEY,
  field         TEXT NOT NULL CHECK (field IN ('creditor_id','counterparty_iban','merchant_key','counterparty_name','description','any_text')),
  operator      TEXT NOT NULL CHECK (operator IN ('equals','contains','starts_with','regex')),
  value         TEXT NOT NULL,
  direction     TEXT CHECK (direction IN ('in','out')),          -- NULL = both
  account_id    INTEGER REFERENCES accounts(id) ON DELETE CASCADE, -- NULL = any account
  category_id   INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  mark_transfer INTEGER NOT NULL DEFAULT 0,
  set_payee     TEXT,
  origin        TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user','learned','seed')),
  priority      INTEGER NOT NULL DEFAULT 0,  -- higher wins; see server/categorize/rules.ts
  hit_count     INTEGER NOT NULL DEFAULT 0,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE transactions (
  id                    INTEGER PRIMARY KEY,
  account_id            INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  external_id           TEXT,      -- source-specific dedup key, unique per account
  source                TEXT NOT NULL CHECK (source IN ('csv','bank','manual')),
  status                TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','pending')),
  booking_date          TEXT NOT NULL,
  value_date            TEXT,
  amount_cents          INTEGER NOT NULL,  -- signed: negative = money out of this account
  currency              TEXT NOT NULL DEFAULT 'EUR',
  original_amount_cents INTEGER,
  original_currency     TEXT,
  fx_rate               REAL,
  description           TEXT NOT NULL DEFAULT '',
  counterparty_name     TEXT,
  counterparty_iban     TEXT,
  creditor_id           TEXT,      -- SEPA incassant ID
  mandate_ref           TEXT,      -- machtigingskenmerk
  payment_ref           TEXT,      -- betalingskenmerk / end-to-end reference
  bank_code             TEXT,      -- Rabobank transaction code / bank_transaction_code
  merchant_key          TEXT,      -- normalised merchant (server/categorize/normalize.ts)
  payee                 TEXT,      -- display name
  balance_after_cents   INTEGER,
  sequence              INTEGER,   -- Rabobank Volgnr, for ordering within a day
  category_id           INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  category_source       TEXT NOT NULL DEFAULT 'none' CHECK (category_source IN ('none','rule','manual')),
  rule_id               INTEGER REFERENCES rules(id) ON DELETE SET NULL,
  is_transfer           INTEGER NOT NULL DEFAULT 0,  -- own-account transfer: excluded from income/expense
  transfer_account_id   INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  transfer_pair_id      INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  notes                 TEXT,
  import_id             INTEGER REFERENCES imports(id) ON DELETE SET NULL,
  raw_json              TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX tx_account_external ON transactions(account_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX tx_booking_date ON transactions(booking_date);
CREATE INDEX tx_account_date ON transactions(account_id, booking_date);
CREATE INDEX tx_category ON transactions(category_id);
CREATE INDEX tx_merchant ON transactions(merchant_key);
CREATE INDEX tx_counterparty_iban ON transactions(counterparty_iban);

-- Balance at the END of `date`. Net worth charts are built from these plus transactions.
CREATE TABLE balance_snapshots (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  balance_cents INTEGER NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('bank','csv','manual','computed')),
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (account_id, date, source)
) STRICT;
CREATE INDEX snapshots_account_date ON balance_snapshots(account_id, date);

-- Investments
CREATE TABLE securities (
  id           INTEGER PRIMARY KEY,
  isin         TEXT NOT NULL UNIQUE,
  name         TEXT,
  mic          TEXT,                 -- exchange, e.g. XAMS (Euronext Amsterdam)
  currency     TEXT NOT NULL DEFAULT 'EUR',
  price_source TEXT NOT NULL DEFAULT 'euronext' CHECK (price_source IN ('euronext','manual')),
  quote_kind   TEXT NOT NULL DEFAULT 'unit' CHECK (quote_kind IN ('unit','percent_of_nominal')) -- Rabobank Certificaten: % of nominal
) STRICT;

CREATE TABLE positions (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  quantity    REAL NOT NULL,          -- units, or nominal EUR for percent_of_nominal
  as_of       TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('manual','csv')),
  UNIQUE (account_id, security_id)
) STRICT;

CREATE TABLE prices (
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  price       REAL NOT NULL,
  source      TEXT NOT NULL,
  PRIMARY KEY (security_id, date)
) STRICT;

CREATE TABLE investment_trades (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  security_id  INTEGER REFERENCES securities(id) ON DELETE SET NULL,
  date         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('buy','sell','dividend','fee','interest','other')),
  quantity     REAL,
  price        REAL,
  amount_cents INTEGER,               -- cash effect (negative for buys/fees)
  description  TEXT,
  external_id  TEXT NOT NULL,
  import_id    INTEGER REFERENCES imports(id) ON DELETE SET NULL,
  raw_json     TEXT,
  UNIQUE (account_id, external_id)
) STRICT;

CREATE TABLE sync_runs (
  id               INTEGER PRIMARY KEY,
  connection_id    INTEGER REFERENCES bank_connections(id) ON DELETE CASCADE,
  trigger          TEXT NOT NULL CHECK (trigger IN ('scheduled','manual','initial')),
  status           TEXT NOT NULL CHECK (status IN ('running','ok','error','rate_limited')),
  started_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at      TEXT,
  new_transactions INTEGER NOT NULL DEFAULT 0,
  message          TEXT
) STRICT;
