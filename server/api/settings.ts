// App settings, stored as one JSON document in the settings table.
import type { AppContext } from '../app.ts';
import { getSetting, setSetting, type Db } from '../db/db.ts';
import type { Settings } from '../../shared/types.ts';
import { optBool, optInt, optNullStr, readObject, type Routes } from './util.ts';

export const SETTINGS_KEY = 'app_settings';
export const DEFAULT_SETTINGS: Readonly<Settings> = { displayName: null, monthStartDay: 1, hideAmounts: false };

/** Stored settings merged over the defaults. Invalid stored values fall back to the default. */
export function readSettings(db: Db): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  const raw = getSetting(db, SETTINGS_KEY);
  if (!raw) return out;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!stored || typeof stored !== 'object') return out;
  const s = stored as Record<string, unknown>;
  if (s.displayName === null || (typeof s.displayName === 'string' && s.displayName.length <= 60)) out.displayName = s.displayName || null;
  if (Number.isInteger(s.monthStartDay) && (s.monthStartDay as number) >= 1 && (s.monthStartDay as number) <= 28) out.monthStartDay = s.monthStartDay as number;
  if (typeof s.hideAmounts === 'boolean') out.hideAmounts = s.hideAmounts;
  return out;
}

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
    setSetting(db, SETTINGS_KEY, JSON.stringify(next));
    return next;
  });
}
