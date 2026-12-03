// Wall-clock helpers for schedules in an IANA time zone. Offsets come from Intl for the instant in
// question, never from a fixed UTC offset, so schedules stay on local time across DST changes.
import { addDays, dateInZone } from '../../shared/dates.ts';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = formatter(timeZone).formatToParts(instant);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour') % 24, minute: n('minute'), second: n('second') };
}

/** UTC offset of the zone at that instant, in milliseconds (Amsterdam: +1 h in winter, +2 h in summer). */
export function zoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const whole = Math.floor(instant.getTime() / 1000) * 1000;
  return asUtc - whole;
}

/**
 * The instant at which the local wall clock in `timeZone` shows `date` `time` ('YYYY-MM-DD', 'HH:MM').
 * Ambiguous times (autumn) resolve to the later occurrence; times inside the spring-forward gap move
 * forward by the gap (02:30 becomes 03:30).
 */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall - zoneOffsetMs(new Date(wall), timeZone);
  t = wall - zoneOffsetMs(new Date(t), timeZone);
  return new Date(t);
}

export function isWeekend(date: string): boolean {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 || day === 6;
}

function sortedTimes(times: string[]): string[] {
  return [...new Set(times.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort();
}

/** Next instant strictly after `now` at one of the local `times` ('HH:MM'), or null when there are none. */
export function nextRunAt(times: string[], timeZone: string, now: Date, opts: { weekdaysOnly?: boolean } = {}): Date | null {
  const list = sortedTimes(times);
  if (list.length === 0) return null;
  const today = dateInZone(now, timeZone);
  for (let offset = 0; offset <= 8; offset++) {
    const date = addDays(today, offset);
    if (opts.weekdaysOnly && isWeekend(date)) continue;
    for (const t of list) {
      const at = zonedTimeToUtc(date, t, timeZone);
      if (at.getTime() > now.getTime()) return at;
    }
  }
  return null;
}

/** How many of today's local `times` are still ahead of `now`. */
export function slotsRemainingToday(times: string[], timeZone: string, now: Date): number {
  const today = dateInZone(now, timeZone);
  return sortedTimes(times).filter((t) => zonedTimeToUtc(today, t, timeZone).getTime() > now.getTime()).length;
}
