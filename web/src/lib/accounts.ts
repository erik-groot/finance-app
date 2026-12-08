// Pure helpers for Rekeningen, the account detail page and the Meer status line (DESIGN.md §6 Account row, §8).
// No DOM, so they can be unit tested in Node. Account names are user data: they are never rewritten here.
import type { AccountSummary, AccountType, BankStatus, ImportRecord } from '../../../shared/types.ts';
import type { IconName } from '../components/icons.tsx';
import { ACCOUNT_TYPE_LABELS } from './labels.ts';
import { MONTHS_SHORT } from './format.ts';

// ---------- grouping ----------

export interface AccountSection {
  key: 'pay' | 'save' | 'card' | 'invest' | 'other';
  title: string;
  items: AccountSummary[];
  /** Sum of the balances that count towards net worth; null when the section has fewer than 2 accounts. */
  subtotalCents: number | null;
}

const SECTIONS: Array<{ key: AccountSection['key']; title: string; plural: string; types: AccountType[] }> = [
  { key: 'pay', title: 'Betalen', plural: 'Betalen', types: ['checking'] },
  { key: 'save', title: 'Sparen', plural: 'Sparen', types: ['savings'] },
  { key: 'card', title: 'Creditcard', plural: 'Creditcards', types: ['credit_card'] },
  { key: 'invest', title: 'Beleggen', plural: 'Beleggen', types: ['investment'] },
  { key: 'other', title: 'Overig', plural: 'Overig', types: ['cash', 'loan', 'other'] },
];

/**
 * Active accounts per type section in display order (Betalen, Sparen, Creditcard, Beleggen, Overig), keeping the
 * stored order inside a section. Empty sections are left out. A subtotal only exists with ≥ 2 accounts (DESIGN §8).
 */
export function groupAccounts(accounts: AccountSummary[]): AccountSection[] {
  const out: AccountSection[] = [];
  for (const s of SECTIONS) {
    const items = accounts
      .filter((a) => s.types.includes(a.type))
      .sort((x, y) => x.sortOrder - y.sortOrder || x.id - y.id);
    if (items.length === 0) continue;
    // No subtotal when nothing in the section counts (e.g. only a house and mortgage while those are switched off).
    const counted = items.filter((a) => a.countsInNetWorth);
    const subtotalCents = items.length >= 2 && counted.length > 0
      ? counted.reduce((sum, a) => sum + a.balanceCents, 0)
      : null;
    out.push({ key: s.key, title: items.length >= 2 ? s.plural : s.title, items, subtotalCents });
  }
  return out;
}

/**
 * Net worth from the account list: every account that counts towards it (archived ones included, like the server;
 * woning/hypotheek accounts only while the setting "Huis en hypotheek meetellen" is on).
 */
export function netWorthOf(accounts: AccountSummary[]): number {
  return accounts.filter((a) => a.countsInNetWorth).reduce((sum, a) => sum + a.balanceCents, 0);
}

// ---------- identity ----------

/** Neutral line glyph per account type (no colour: tiles are neutral on Rekeningen). */
export function accountGlyph(type: AccountType): IconName {
  switch (type) {
    case 'checking': return 'wallet';
    case 'savings': return 'piggyBank';
    case 'credit_card': return 'card';
    case 'investment': return 'trend';
    case 'cash': return 'coins';
    case 'loan': return 'landmark';
    default: return 'wallet';
  }
}

/** Last four digits of the account number (IBAN, card or portfolio), or null. */
export function lastDigits(a: Pick<AccountSummary, 'iban' | 'cardLast4' | 'portfolioNumber'>): string | null {
  const raw = a.cardLast4 ?? a.iban ?? a.portfolioNumber ?? '';
  const digits = raw.replace(/\D+/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * A stored name that ends in a masked account number ("Rabo Spaarrekening ...5264", as an import names it) split into
 * the label and those four digits, so the number can sit in the meta line as its own muted token, the way a leading
 * emoji moves into the category tile. The label is the stored text before the token, otherwise untouched; a name
 * without such a token (or with nothing before it) comes back whole.
 */
export function splitAccountName(name: string): { label: string; digits: string | null } {
  const m = /^(.*\S)\s+(?:\.{2,3}|…|·{2}|\*{2,4}|x{2,4})\s?(\d{4})$/i.exec(name);
  return m ? { label: m[1], digits: m[2] } : { label: name, digits: null };
}

/**
 * The parts of an account row: the title (the stored name minus a trailing masked number, see splitAccountName),
 * a lead word for the meta line and the masked number as its own muted token ("Rabobank" + "··6789"). Nothing is
 * said twice: the mask is left out when the title still holds the digits, and when the title already names the bank
 * (also by its first four letters, "Rabo …") the lead becomes the account type, unless the title says that too
 * ("Rabobank ...6789" → "Rabobank" · "Betaalrekening ··6789"; "Rabo Spaarrekening ...5264" → "Rabobank ··5264").
 */
export function accountMeta(a: Pick<AccountSummary, 'name' | 'type' | 'institution' | 'iban' | 'cardLast4' | 'portfolioNumber'>): { title: string; lead: string; mask: string | null } {
  const split = splitAccountName(a.name);
  const title = split.label;
  const low = title.toLowerCase();
  const digits = lastDigits(a) ?? split.digits;
  const mask = digits && !low.includes(digits) ? `··${digits}` : null;
  const inst = (a.institution ?? '').trim();
  const instLow = inst.toLowerCase();
  const typeLabel = ACCOUNT_TYPE_LABELS[a.type];
  const namesBank = inst !== '' && (low.includes(instLow) || (instLow.length >= 4 && low.includes(instLow.slice(0, 4))));
  const namesType = low.includes(typeLabel.toLowerCase());
  const lead = inst === '' ? typeLabel : !namesBank || namesType ? inst : typeLabel;
  return { title, lead, mask };
}

// ---------- net worth line on Rekeningen ----------

export interface SeriesPoint { date: string; cents: number }

/** Month-end closes from a daily series (DESIGN §6 charts: 1J uses month-end closes); the last point is kept. */
export function monthEndCloses(points: SeriesPoint[]): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const next = points[i + 1];
    if (!next || next.date.slice(0, 7) !== p.date.slice(0, 7)) out.push(p);
  }
  return out;
}

/** Drop the leading points before the first non-zero value (no data yet). */
export function trimLeadingZeros(points: SeriesPoint[]): SeriesPoint[] {
  const i = points.findIndex((p) => p.cents !== 0);
  return i <= 0 ? points : points.slice(i);
}

/**
 * Change from the point on (or the last point before) `since` to the last point. Null when the series does not
 * reach back that far.
 */
export function changeSince(points: SeriesPoint[], since: string): number | null {
  if (points.length === 0) return null;
  let base: SeriesPoint | null = null;
  for (const p of points) {
    if (p.date <= since) base = p;
    else break;
  }
  if (!base) return null;
  return points[points.length - 1].cents - base.cents;
}

/**
 * Sparkline geometry in a w×h box with `pad` inset: a line path, the closed area under it, and the last point.
 * A flat series sits in the middle. Values are cents (any sign).
 */
export function sparkGeometry(values: number[], w: number, h: number, pad = 2): { line: string; area: string; last: [number, number] } | null {
  const n = values.length;
  if (n < 2) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const x = (i: number) => pad + (i / (n - 1)) * (w - 2 * pad);
  const y = (v: number) => (span === 0 ? h / 2 : pad + (1 - (v - lo) / span) * (h - 2 * pad));
  const r = (v: number) => Math.round(v * 10) / 10;
  const pts = values.map((v, i) => [r(x(i)), r(y(v))] as [number, number]);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]} ${p[1]}`).join(' ');
  const area = `${line} L${pts[n - 1][0]} ${h} L${pts[0][0]} ${h} Z`;
  return { line, area, last: pts[n - 1] };
}

// ---------- "Laatst bijgewerkt …" ----------

function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 'vandaag 07:15', 'gisteren 07:15', '3 dec 07:15' or '3 dec 2025 07:15' (browser time zone). */
export function fmtMoment(iso: string, today: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = localDate(d);
  const [ty, tm, td] = today.split('-').map(Number);
  const yesterday = localDate(new Date(ty, tm - 1, td - 1));
  const label = day === today
    ? 'vandaag'
    : day === yesterday
      ? 'gisteren'
      : `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${d.getFullYear() !== ty ? ` ${d.getFullYear()}` : ''}`;
  return `${label} ${hhmm(d)}`;
}

export interface StatusLine { text: string; tone: 'ok' | 'warn' }

/**
 * One sync line everywhere (DESIGN §8): "Laatst bijgewerkt vandaag 07:15 · Rabobank" from the newest bank sync.
 * Without a bank connection it falls back to the newest import ("Laatste import gisteren 10:03"); null when neither.
 * Tone 'warn' when the connection is not active or reported an error.
 */
export function statusLine(bank: BankStatus | null | undefined, imports: ImportRecord[] | null | undefined, today: string): StatusLine | null {
  const conns = (bank?.connections ?? []).filter((c) => c.lastSyncAt && c.status !== 'revoked');
  if (conns.length > 0) {
    const latest = conns.reduce((a, b) => (Date.parse(b.lastSyncAt!) > Date.parse(a.lastSyncAt!) ? b : a));
    const ok = latest.status === 'active' && !latest.lastError;
    return { text: `Laatst bijgewerkt ${fmtMoment(latest.lastSyncAt!, today)} · ${latest.aspspName}`, tone: ok ? 'ok' : 'warn' };
  }
  const newest = (imports ?? []).reduce<ImportRecord | null>((a, b) => (!a || Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a), null);
  if (newest) return { text: `Laatste import ${fmtMoment(newest.createdAt, today)}`, tone: 'ok' };
  return null;
}

/** Value shown next to "Bankkoppeling" in Meer: the bank's name when linked, otherwise the state. */
export function bankValue(bank: BankStatus | null | undefined): string | null {
  if (!bank) return null;
  if (!bank.configured) return 'Niet ingesteld';
  const live = bank.connections.filter((c) => c.status !== 'revoked');
  const active = live.find((c) => c.status === 'active');
  if (active) return active.aspspName;
  if (live.some((c) => c.status === 'expired')) return 'Verlopen';
  return 'Niet gekoppeld';
}
