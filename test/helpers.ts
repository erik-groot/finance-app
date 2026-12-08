// Shared test helpers. Tests use an in-memory database with the full schema.
import { openMemoryDb, run, type Db } from '../server/db/db.ts';
import type { AccountType } from '../shared/types.ts';

export function testDb(): Db {
  return openMemoryDb();
}

export function addAccount(db: Db, a: { name?: string; type?: AccountType; iban?: string | null; cardLast4?: string | null; portfolioNumber?: string | null; includeInNetWorth?: boolean; isHousing?: boolean } = {}): number {
  return run(
    db,
    `INSERT INTO accounts (name, type, iban, card_last4, portfolio_number, include_in_net_worth, is_housing) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    a.name ?? 'Test rekening',
    a.type ?? 'checking',
    a.iban ?? null,
    a.cardLast4 ?? null,
    a.portfolioNumber ?? null,
    a.includeInNetWorth === false ? 0 : 1,
    a.isHousing ? 1 : 0,
  ).lastInsertRowid;
}

export function addTx(db: Db, t: {
  accountId: number; date: string; cents: number; description?: string; counterpartyName?: string | null; counterpartyIban?: string | null;
  externalId?: string | null; source?: 'csv' | 'bank' | 'manual'; status?: 'booked' | 'pending'; categoryId?: number | null; isTransfer?: boolean;
  creditorId?: string | null; merchantKey?: string | null;
}): number {
  return run(
    db,
    `INSERT INTO transactions (account_id, external_id, source, status, booking_date, amount_cents, description, counterparty_name, counterparty_iban,
       category_id, category_source, is_transfer, creditor_id, merchant_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    t.accountId,
    t.externalId ?? null,
    t.source ?? 'csv',
    t.status ?? 'booked',
    t.date,
    t.cents,
    t.description ?? '',
    t.counterpartyName ?? null,
    t.counterpartyIban ?? null,
    t.categoryId ?? null,
    t.categoryId ? 'manual' : 'none',
    t.isTransfer ? 1 : 0,
    t.creditorId ?? null,
    t.merchantKey ?? null,
  ).lastInsertRowid;
}

export function addSnapshot(db: Db, accountId: number, date: string, cents: number, source: 'bank' | 'csv' | 'manual' | 'computed' = 'manual'): number {
  return run(db, `INSERT INTO balance_snapshots (account_id, date, balance_cents, source) VALUES (?, ?, ?, ?)`, accountId, date, cents, source).lastInsertRowid;
}

export function addCategory(db: Db, name: string, kind: 'expense' | 'income' | 'transfer' = 'expense', groupName = 'Test'): number {
  run(db, `INSERT OR IGNORE INTO category_groups (name, kind) VALUES (?, ?)`, groupName, kind);
  const g = db.prepare('SELECT id FROM category_groups WHERE name = ?').get(groupName) as { id: number };
  return run(db, `INSERT INTO categories (group_id, name) VALUES (?, ?)`, g.id, name).lastInsertRowid;
}
