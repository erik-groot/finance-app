// Transactions: list/search, detail, patch (category + learning), splits, manual cash transactions.
// Every transaction in a response carries its split lines (attachSplits in the ledger queries).
import type { AppContext } from '../app.ts';
import { get, type Db } from '../db/db.ts';
import type { Handler } from '../http/router.ts';
import {
  createManualTransaction, deleteManualTransaction, getTransaction, patchTransaction, putSplits, queryTransactions, similarInfo,
} from '../ledger/transactions.ts';
import { MAX_SPLIT_LINES, MAX_SPLIT_MEMO } from '../ledger/splits.ts';
import type { ManualTransactionInput, RuleCondition, SplitInput, TransactionPatch, TransactionQuery } from '../../shared/types.ts';
import { RULE_FIELDS, RULE_OPERATORS } from './rules.ts';
import {
  MAX_CENTS, bad, dateRange, has, idParam, notFound, optBool, optNullId, optNullStr, qBool, qDate, qEnum, qId, qInt, qStr,
  normalizeIban, readObject, reqDate, reqEnum, reqInt, reqStr, requireRef, requireRow, type Obj, type Routes,
} from './util.ts';

export function parseTransactionQuery(q: URLSearchParams): TransactionQuery {
  const out: TransactionQuery = {
    accountId: qId(q, 'accountId', 'Rekening'),
    categoryId: qId(q, 'categoryId', 'Categorie'),
    uncategorized: qBool(q, 'uncategorized', 'Ongecategoriseerd'),
    kind: qEnum(q, 'kind', 'Soort', ['income', 'expense', 'transfer'] as const),
    q: qStr(q, 'q', 'Zoekterm', 200),
    from: qDate(q, 'from', 'Van'),
    to: qDate(q, 'to', 'Tot'),
    minCents: qInt(q, 'minCents', 'Minimumbedrag', 0, MAX_CENTS),
    maxCents: qInt(q, 'maxCents', 'Maximumbedrag', 0, MAX_CENTS),
    limit: qInt(q, 'limit', 'Aantal', 1, 500) ?? 100,
    offset: qInt(q, 'offset', 'Offset', 0, 10_000_000) ?? 0,
  };
  if (out.from && out.to) dateRange(out.from, out.to);
  if (out.minCents !== undefined && out.maxCents !== undefined && out.minCents > out.maxCents) {
    bad('Het minimumbedrag is hoger dan het maximumbedrag');
  }
  // Drop undefined keys so the ledger sees only real filters.
  for (const k of Object.keys(out) as Array<keyof TransactionQuery>) if (out[k] === undefined) delete out[k];
  return out;
}

export function parseTransactionPatch(o: Obj): TransactionPatch {
  const patch: TransactionPatch = {};
  const categoryId = optNullId(o, 'categoryId', 'Categorie');
  if (categoryId !== undefined) patch.categoryId = categoryId;
  const isTransfer = optBool(o, 'isTransfer', 'Overboeking');
  if (isTransfer !== undefined) patch.isTransfer = isTransfer;
  const notes = optNullStr(o, 'notes', 'Notitie', 2000);
  if (notes !== undefined) patch.notes = notes;
  const payee = optNullStr(o, 'payee', 'Naam', 200);
  if (payee !== undefined) patch.payee = payee;
  const learn = optBool(o, 'learn', 'Leren');
  if (learn !== undefined) patch.learn = learn;
  const applyToSimilar = optBool(o, 'applyToSimilar', 'Toepassen op vergelijkbare');
  if (applyToSimilar !== undefined) patch.applyToSimilar = applyToSimilar;
  if (has(o, 'similarIds')) {
    const v = o.similarIds;
    if (!Array.isArray(v) || v.length > 10_000 || !v.every((x) => Number.isSafeInteger(x) && (x as number) > 0)) {
      bad('Vergelijkbare transacties: verwacht een lijst met id\'s');
    }
    patch.similarIds = v as number[];
  }
  if (has(o, 'rule') && o.rule !== null) patch.rule = parseRuleCondition(o.rule);
  return patch;
}

/** An edited rule condition from the review page: field, operator, value and direction (null = both). */
export function parseRuleCondition(v: unknown): RuleCondition {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) bad('Regel: verwacht een object');
  const o = v as Obj;
  const field = reqEnum(o, 'field', 'Veld', RULE_FIELDS);
  const operator = reqEnum(o, 'operator', 'Vergelijking', RULE_OPERATORS);
  let value = reqStr(o, 'value', 'Waarde', 200).trim();
  if (!value) bad('Waarde is verplicht');
  const direction = o.direction === null || o.direction === undefined ? null : reqEnum(o, 'direction', 'Richting', ['in', 'out'] as const);
  if (field === 'counterparty_iban' && operator !== 'regex') value = normalizeIban(value);
  if (operator === 'regex') {
    try { new RegExp(value, 'i'); } catch { bad('De reguliere expressie is ongeldig'); }
  }
  return { field, operator, value, direction };
}

export function parseManualTransaction(o: Obj): ManualTransactionInput {
  const amountCents = reqInt(o, 'amountCents', 'Bedrag', -MAX_CENTS, MAX_CENTS);
  if (amountCents === 0) bad('Het bedrag mag niet 0 zijn');
  return {
    accountId: reqInt(o, 'accountId', 'Rekening', 1, Number.MAX_SAFE_INTEGER),
    bookingDate: reqDate(o, 'bookingDate', 'Datum'),
    amountCents,
    description: reqStr(o, 'description', 'Omschrijving', 500),
    categoryId: optNullId(o, 'categoryId', 'Categorie') ?? null,
  };
}

/** Validate a PUT /api/transactions/:id/splits body (shape only; amounts vs. the transaction in the ledger). */
export function parseSplitInput(o: Obj): SplitInput {
  const raw = o.lines;
  if (!Array.isArray(raw)) bad('lines moet een lijst met regels zijn');
  if (raw.length > MAX_SPLIT_LINES) bad(`Een splitsing heeft maximaal ${MAX_SPLIT_LINES} regels`);
  const lines: SplitInput['lines'] = raw.map((l: unknown) => {
    if (l === null || typeof l !== 'object' || Array.isArray(l)) bad('Ongeldige regel in de splitsing');
    const line = l as Obj;
    const categoryId = optNullId(line, 'categoryId', 'Categorie') ?? null;
    const amountCents = reqInt(line, 'amountCents', 'Bedrag', -MAX_CENTS, MAX_CENTS);
    const memo = optNullStr(line, 'memo', 'Notitie', MAX_SPLIT_MEMO) ?? null;
    return { categoryId, amountCents, memo };
  });
  const remember = optBool(o, 'remember', 'Onthouden');
  return remember === undefined ? { lines } : { lines, remember };
}

/** PUT /api/transactions/:id/splits -> TransactionPatchResponse. */
export function splitsHandler(db: Db): Handler {
  return async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'transactions', id);
    return putSplits(db, id, parseSplitInput(await readObject(req)));
  };
}

export function registerTransactionRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.get('/api/transactions', ({ query }) => queryTransactions(db, parseTransactionQuery(query)));

  r.get('/api/transactions/:id', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'transactions', id);
    return getTransaction(db, id);
  });

  r.patch('/api/transactions/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'transactions', id);
    const patch = parseTransactionPatch(await readObject(req));
    if (typeof patch.categoryId === 'number') requireRef(db, 'categories', patch.categoryId, 'Categorie');
    return patchTransaction(db, id, patch);
  });

  // Needs the PUT method on the route registry (see server/api/index.ts).
  if (r.put) r.put('/api/transactions/:id/splits', splitsHandler(db));

  r.get('/api/transactions/:id/similar', ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'transactions', id);
    return similarInfo(db, id);
  });

  // The same list for an edited condition (the review page), so the user sees what the edited rule would match.
  r.post('/api/transactions/:id/similar', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'transactions', id);
    const body = await readObject(req);
    return similarInfo(db, id, has(body, 'rule') && body.rule !== null ? parseRuleCondition(body.rule) : undefined);
  });

  r.post('/api/transactions', async ({ req }) => {
    const input = parseManualTransaction(await readObject(req));
    requireRef(db, 'accounts', input.accountId, 'Rekening');
    if (typeof input.categoryId === 'number') requireRef(db, 'categories', input.categoryId, 'Categorie');
    return createManualTransaction(db, input);
  });

  r.delete('/api/transactions/:id', async ({ params }) => {
    const id = idParam(params);
    const row = get<{ source: string }>(db, 'SELECT source FROM transactions WHERE id = ?', id);
    if (!row) notFound();
    if (row.source !== 'manual') bad('Alleen handmatig toegevoegde transacties kunnen worden verwijderd');
    await deleteManualTransaction(db, id);
    return { ok: true };
  });
}
