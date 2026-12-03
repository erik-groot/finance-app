// Investment positions, manual prices and the Euronext price refresh.
import type { AppContext } from '../app.ts';
import { get } from '../db/db.ts';
import { deletePosition, listPositions, refreshPrices, setManualPrice, updatePosition, upsertPosition } from '../investments/positions.ts';
import {
  bad, has, idParam, isValidIsin, optEnum, optNullStr, qId, readObject, reqDate, reqInt, reqNum, reqStr, requireRef,
  requireRow, type Obj, type Routes,
} from './util.ts';
import { todayLocal } from '../../shared/dates.ts';

/** Quantities are units, or nominal EUR for percent-of-nominal products (Rabobank Certificaten). */
const MAX_QUANTITY = 1e12;
const MAX_PRICE = 1e9;

export function parseIsin(o: Obj): string {
  const isin = reqStr(o, 'isin', 'ISIN', 12, 12).toUpperCase();
  if (!isValidIsin(isin)) bad('ISIN is ongeldig. Controleer de code (12 tekens, bijvoorbeeld NL0010273215).');
  return isin;
}

export function registerInvestmentRoutes(r: Routes, ctx: AppContext): void {
  const { db, config } = ctx;

  r.get('/api/investments/positions', ({ query }) => {
    const accountId = qId(query, 'accountId', 'Rekening');
    if (accountId !== undefined) requireRef(db, 'accounts', accountId, 'Rekening');
    return listPositions(db, accountId);
  });

  r.post('/api/investments/positions', async ({ req }) => {
    const o = await readObject(req);
    const accountId = reqInt(o, 'accountId', 'Rekening', 1, Number.MAX_SAFE_INTEGER);
    const account = get<{ type: string }>(db, 'SELECT type FROM accounts WHERE id = ?', accountId);
    if (!account) bad('Rekening bestaat niet');
    if (account.type !== 'investment') bad('Posities kunnen alleen aan een beleggingsrekening worden toegevoegd');
    const isin = parseIsin(o);
    const name = optNullStr(o, 'name', 'Naam', 120) ?? null;
    const quantity = reqNum(o, 'quantity', 'Aantal', 0, MAX_QUANTITY);
    const quoteKind = optEnum(o, 'quoteKind', 'Koerssoort', ['unit', 'percent_of_nominal'] as const); // undefined lets upsertPosition detect e.g. Rabobank Certificaten
    const priceSource = optEnum(o, 'priceSource', 'Koersbron', ['euronext', 'manual'] as const) ?? 'euronext';
    let mic: string | null = null;
    if (has(o, 'mic') && o.mic !== null) {
      mic = reqStr(o, 'mic', 'Beurs (MIC)', 4, 4).toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(mic)) bad('Beurs (MIC) moet 4 tekens zijn, bijvoorbeeld XAMS');
    }
    return upsertPosition(db, { accountId, isin, name, quantity, quoteKind, priceSource, mic });
  });

  r.patch('/api/investments/positions/:id', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'positions', id);
    const o = await readObject(req);
    const patch: { quantity?: number; name?: string | null } = {};
    if (has(o, 'quantity')) patch.quantity = reqNum(o, 'quantity', 'Aantal', 0, MAX_QUANTITY);
    const name = optNullStr(o, 'name', 'Naam', 120);
    if (name !== undefined) patch.name = name;
    return updatePosition(db, id, patch);
  });

  r.delete('/api/investments/positions/:id', async ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'positions', id);
    await deletePosition(db, id);
    return { ok: true };
  });

  r.post('/api/investments/prices', async ({ req }) => {
    const o = await readObject(req);
    const isin = parseIsin(o);
    const date = reqDate(o, 'date', 'Datum');
    if (date > todayLocal(config.timeZone)) bad('De datum mag niet in de toekomst liggen');
    const price = reqNum(o, 'price', 'Koers', 0, MAX_PRICE, { exclusiveMin: true });
    if (!get(db, 'SELECT 1 AS x FROM securities WHERE isin = ?', isin)) bad('Onbekend ISIN: voeg eerst een positie toe');
    await setManualPrice(db, isin, date, price);
    return { ok: true };
  });

  r.post('/api/investments/refresh', async () => await refreshPrices(ctx));
}
