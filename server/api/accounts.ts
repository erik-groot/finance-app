// Accounts + balance snapshots.
import type { AppContext } from '../app.ts';
import { get, type Db } from '../db/db.ts';
import {
  addManualSnapshot, createAccount, deleteAccount, deleteSnapshot, listAccountSummaries, listSnapshots, updateAccount,
} from '../ledger/accounts.ts';
import { todayLocal } from '../../shared/dates.ts';
import type { AccountInput, AccountType, SnapshotInput } from '../../shared/types.ts';
import {
  MAX_CENTS, bad, conflict, has, idParam, isHexColor, isValidIban, normalizeIban, optBool, optInt, optNullStr,
  readObject, reqDate, reqEnum, reqInt, reqStr, requireRow, type Obj, type Routes,
} from './util.ts';

export const ACCOUNT_TYPES: readonly AccountType[] = ['checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other'];

/**
 * Validate an account body. With `partial`, only the keys present are validated and returned
 * (PATCH semantics); otherwise name and type are required.
 */
export function parseAccountInput(o: Obj, partial: boolean, currentIban: string | null = null): Partial<AccountInput> {
  const out: Partial<AccountInput> = {};
  if (!partial || has(o, 'name')) out.name = reqStr(o, 'name', 'Naam', 80);
  if (!partial || has(o, 'type')) out.type = reqEnum(o, 'type', 'Type rekening', ACCOUNT_TYPES);
  if (has(o, 'institution')) out.institution = reqStr(o, 'institution', 'Bank', 80);

  const iban = optNullStr(o, 'iban', 'IBAN', 50);
  if (iban !== undefined) {
    if (iban === null) out.iban = null;
    else {
      const norm = normalizeIban(iban);
      // The checksum catches typos in hand-typed IBANs. An unchanged IBAN (the edit form sends the whole
      // account back) is accepted as stored, since imports may have created it from a bank file.
      if (norm !== currentIban && !isValidIban(norm)) bad('IBAN is ongeldig. Controleer het nummer.');
      out.iban = norm;
    }
  }

  const card = optNullStr(o, 'cardLast4', 'Laatste 4 cijfers creditcard', 4);
  if (card !== undefined) {
    if (card !== null && !/^\d{4}$/.test(card)) bad('Vul de laatste 4 cijfers van de creditcard in');
    out.cardLast4 = card;
  }

  const portfolio = optNullStr(o, 'portfolioNumber', 'Portefeuillenummer', 40);
  if (portfolio !== undefined) {
    if (portfolio !== null && !/^[A-Za-z0-9][A-Za-z0-9 .\-/]*$/.test(portfolio)) bad('Portefeuillenummer bevat ongeldige tekens');
    // Stored without spaces (as the importer and ledger do), so uniqueness checks compare like with like.
    out.portfolioNumber = portfolio === null ? null : portfolio.replace(/\s+/g, '');
  }

  const color = optNullStr(o, 'color', 'Kleur', 7);
  if (color !== undefined) {
    if (color !== null && !isHexColor(color)) bad('Kleur moet een hexcode zijn, bijvoorbeeld #3b82f6');
    out.color = color === null ? null : color.toLowerCase();
  }

  const inc = optBool(o, 'includeInNetWorth', 'Meetellen in vermogen');
  if (inc !== undefined) out.includeInNetWorth = inc;
  const housing = optBool(o, 'isHousing', 'Woning of hypotheek');
  if (housing !== undefined) out.isHousing = housing;
  const arch = optBool(o, 'isArchived', 'Gearchiveerd');
  if (arch !== undefined) out.isArchived = arch;
  const onBudget = optBool(o, 'onBudget', 'Meetellen in het budget');
  if (onBudget !== undefined) out.onBudget = onBudget;
  const sort = optInt(o, 'sortOrder', 'Volgorde', -1_000_000, 1_000_000);
  if (sort !== undefined) out.sortOrder = sort;
  return out;
}

/** 409 when an identifier is already used by another account (the schema has unique indexes on these). */
function assertUnique(db: Db, input: Partial<AccountInput>, selfId: number | null): void {
  const clash = (column: string, value: string) =>
    get(db, `SELECT id FROM accounts WHERE ${column} = ? AND id IS NOT ?`, value, selfId) !== undefined;
  if (input.iban && clash('iban', input.iban)) conflict('Er bestaat al een rekening met dit IBAN');
  if (input.cardLast4 && clash('card_last4', input.cardLast4)) conflict('Er bestaat al een creditcard met deze laatste 4 cijfers');
  if (input.portfolioNumber && clash('portfolio_number', input.portfolioNumber)) conflict('Er bestaat al een beleggingsrekening met dit portefeuillenummer');
}

export function parseSnapshotInput(o: Obj, today: string): SnapshotInput {
  const date = reqDate(o, 'date', 'Datum');
  if (date > today) bad('De datum mag niet in de toekomst liggen');
  const balanceCents = reqInt(o, 'balanceCents', 'Saldo', -MAX_CENTS, MAX_CENTS);
  const note = optNullStr(o, 'note', 'Notitie', 500) ?? null;
  return { date, balanceCents, note };
}

export function registerAccountRoutes(r: Routes, ctx: AppContext): void {
  const { db, config } = ctx;
  const today = () => todayLocal(config.timeZone);

  r.get('/api/accounts', () => listAccountSummaries(db, today()));

  r.post('/api/accounts', async ({ req }) => {
    const input = parseAccountInput(await readObject(req), false) as AccountInput;
    assertUnique(db, input, null);
    return createAccount(db, input);
  });

  r.patch('/api/accounts/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'accounts', id);
    const current = get<{ iban: string | null }>(db, 'SELECT iban FROM accounts WHERE id = ?', id);
    const patch = parseAccountInput(await readObject(req), true, current?.iban ?? null);
    assertUnique(db, patch, id);
    return updateAccount(db, id, patch);
  });

  r.delete('/api/accounts/:id', async ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'accounts', id);
    await deleteAccount(db, id);
    return { ok: true };
  });

  r.get('/api/accounts/:id/snapshots', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'accounts', id);
    return listSnapshots(db, id);
  });

  r.post('/api/accounts/:id/snapshots', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'accounts', id);
    const input = parseSnapshotInput(await readObject(req), today());
    return addManualSnapshot(db, id, input);
  });

  r.delete('/api/snapshots/:id', async ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'balance_snapshots', id);
    await deleteSnapshot(db, id);
    return { ok: true };
  });
}
