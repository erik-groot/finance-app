-- Envelope budgeting (YNAB-style). See docs/BUDGET.md for the rules.

-- Budget accounts take part in the plan; tracking accounts (investments, loans) do not.
ALTER TABLE accounts ADD COLUMN on_budget INTEGER NOT NULL DEFAULT 1;
UPDATE accounts SET on_budget = 0 WHERE type IN ('investment', 'loan', 'other');

ALTER TABLE categories ADD COLUMN note TEXT;

-- Assigned amount per category per calendar month ('YYYY-MM'). Source of truth for "Toegewezen".
CREATE TABLE budget_allocations (
  month          TEXT NOT NULL,
  category_id    INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  assigned_cents INTEGER NOT NULL,
  PRIMARY KEY (month, category_id)
) STRICT;
CREATE INDEX budget_allocations_category ON budget_allocations(category_id, month);

-- Append-only log of every change to budget_allocations, grouped per user action (undo/redo, history).
-- from/to NULL = Klaar om toe te wijzen. amount_cents is always > 0 and moves money from -> to in `month`.
CREATE TABLE budget_moves (
  id               INTEGER PRIMARY KEY,
  group_id         TEXT NOT NULL,          -- one user action (e.g. an auto-assign touching 20 categories)
  month            TEXT NOT NULL,
  from_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  to_category_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  kind             TEXT NOT NULL,          -- 'assign' | 'move' | 'auto:<strategy>' | 'import' | 'undo' | 'redo' | 'reset'
  undone           INTEGER NOT NULL DEFAULT 0,  -- 1 when this group was undone (and not redone)
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX budget_moves_group ON budget_moves(group_id);
CREATE INDEX budget_moves_created ON budget_moves(created_at);

-- One target per category.
CREATE TABLE category_targets (
  category_id   INTEGER PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('need', 'balance')),   -- need = "Nodig voor uitgaven", balance = "Saldo bereiken van"
  cadence       TEXT CHECK (cadence IN ('weekly', 'monthly', 'yearly', 'custom')), -- need only
  every_n       INTEGER NOT NULL DEFAULT 1,      -- custom: every N months (need)
  behavior      TEXT CHECK (behavior IN ('set_aside', 'refill')),  -- need only
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  day           INTEGER,                         -- weekly: 0=Sunday..6; monthly: 1..31 (NULL = end of month)
  due_date      TEXT,                            -- yearly/custom need: next due date; balance: optional target date
  repeat        INTEGER NOT NULL DEFAULT 1,      -- custom/yearly need: repeats after due date
  created_month TEXT NOT NULL,
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE target_snoozes (
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  month       TEXT NOT NULL,
  PRIMARY KEY (category_id, month)
) STRICT;
