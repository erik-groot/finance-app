// App settings, stored as one JSON document in the settings table (the HTTP routes are in api/settings.ts).
import type { Settings } from '../../shared/types.ts';
import { getSetting, type Db } from '../db/db.ts';

export const SETTINGS_KEY = 'app_settings';
export const DEFAULT_SETTINGS: Readonly<Settings> = { displayName: null, monthStartDay: 1, hideAmounts: false, includeHousing: true };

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
  if (typeof s.includeHousing === 'boolean') out.includeHousing = s.includeHousing;
  return out;
}

/**
 * SQL condition (on table alias `a`) for the accounts that count towards net worth: "meetellen in vermogen" on,
 * and when the switch "Huis en hypotheek meetellen" is off, not marked as woning/hypotheek.
 */
export function netWorthAccountSql(db: Db): string {
  return readSettings(db).includeHousing ? 'a.include_in_net_worth = 1' : 'a.include_in_net_worth = 1 AND a.is_housing = 0';
}
