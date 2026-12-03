-- Split transactions (YNAB-style): one bank transaction divided over several categories.
-- See docs/SPLITS.md.

CREATE TABLE transaction_splits (
  id             INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  amount_cents   INTEGER NOT NULL,           -- signed like the parent; Σ lines = parent amount
  memo           TEXT,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  source         TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'rule'))
) STRICT;
CREATE INDEX transaction_splits_tx ON transaction_splits(transaction_id);
CREATE INDEX transaction_splits_category ON transaction_splits(category_id);

-- 1 when the transaction's category lives in transaction_splits (then transactions.category_id is NULL).
ALTER TABLE transactions ADD COLUMN is_split INTEGER NOT NULL DEFAULT 0;

-- Optional split template for a rule: JSON [{"categoryId": 12, "share": 250000}, ...]; shares in parts per
-- million, summing to 1_000_000. When set, the rule splits matching transactions instead of setting one category.
ALTER TABLE rules ADD COLUMN split_json TEXT;

-- One row per category line: unsplit transactions as themselves, split transactions as their lines.
-- Every aggregation by category (reports, budget, dashboard, filters) reads this view instead of transactions.
-- `id` is the transaction id; `split_id` is NULL for unsplit rows.
CREATE VIEW tx_lines AS
  SELECT t.id, NULL AS split_id, t.account_id, t.source, t.status, t.booking_date, t.value_date,
         t.amount_cents, t.currency, t.description, t.counterparty_name, t.counterparty_iban, t.creditor_id,
         t.mandate_ref, t.payment_ref, t.bank_code, t.merchant_key, t.payee, t.category_id, t.category_source,
         t.rule_id, t.is_transfer, t.transfer_account_id, t.transfer_pair_id, t.notes, t.import_id, t.sequence,
         t.amount_cents AS transaction_amount_cents
    FROM transactions t
   WHERE t.is_split = 0
  UNION ALL
  SELECT t.id, s.id AS split_id, t.account_id, t.source, t.status, t.booking_date, t.value_date,
         s.amount_cents, t.currency, t.description, t.counterparty_name, t.counterparty_iban, t.creditor_id,
         t.mandate_ref, t.payment_ref, t.bank_code, t.merchant_key, t.payee, s.category_id,
         CASE s.source WHEN 'rule' THEN 'rule' ELSE 'manual' END AS category_source,
         t.rule_id, t.is_transfer, t.transfer_account_id, t.transfer_pair_id, COALESCE(s.memo, t.notes) AS notes,
         t.import_id, t.sequence, t.amount_cents AS transaction_amount_cents
    FROM transactions t
    JOIN transaction_splits s ON s.transaction_id = t.id
   WHERE t.is_split = 1;
