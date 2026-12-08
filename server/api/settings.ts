// App settings routes; storage and defaults are in ledger/settings.ts.
import type { AppContext } from '../app.ts';
import { setSetting } from '../db/db.ts';
import { readSettings, SETTINGS_KEY } from '../ledger/settings.ts';
import { optBool, optInt, optNullStr, readObject, type Routes } from './util.ts';

export { DEFAULT_SETTINGS, readSettings, SETTINGS_KEY } from '../ledger/settings.ts';

export function registerSettingsRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.get('/api/settings', () => readSettings(db));

  r.patch('/api/settings', async ({ req }) => {
    const o = await readObject(req);
    const next = readSettings(db);
    const displayName = optNullStr(o, 'displayName', 'Naam', 60);
    if (displayName !== undefined) next.displayName = displayName;
    // Day 29-31 does not exist in every month, so a custom month start is capped at 28.
    const monthStartDay = optInt(o, 'monthStartDay', 'Startdag van de maand', 1, 28);
    if (monthStartDay !== undefined) next.monthStartDay = monthStartDay;
    const hideAmounts = optBool(o, 'hideAmounts', 'Bedragen verbergen');
    if (hideAmounts !== undefined) next.hideAmounts = hideAmounts;
    const includeHousing = optBool(o, 'includeHousing', 'Huis en hypotheek meetellen');
    if (includeHousing !== undefined) next.includeHousing = includeHousing;
    setSetting(db, SETTINGS_KEY, JSON.stringify(next));
    return next;
  });
}
