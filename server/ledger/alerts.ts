// Dashboard alerts: things the user should act on. Dutch texts, stable ids, in-app hash links.
import type { AccountSummary, Alert } from '../../shared/types.ts';
import { addDays, dateInZone, daysBetween, isValidDate } from '../../shared/dates.ts';
import { all, get, type Db } from '../db/db.ts';

export interface AlertInput {
  accounts: AccountSummary[];
  uncategorizedCount: number;
  enableBankingConfigured: boolean;
}

export const CONSENT_WARNING_DAYS = 14;
export const STALE_DAYS = 35;

const LEVEL_ORDER: Record<Alert['level'], number> = { error: 0, warning: 1, info: 2 };
const MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

export function buildAlerts(db: Db, today: string, input: AlertInput): Alert[] {
  const alerts: Alert[] = [];

  const consent = consentAlerts(db, today);
  alerts.push(...consent);
  const consentExpired = consent.some((a) => a.id === 'consent-expired');

  // Latest finished sync run failed (an expired consent already explains the failure).
  const lastRun = get<{ status: string; message: string | null; started_at: string; conn_status: string | null }>(
    db,
    `SELECT r.status, r.message, r.started_at, bc.status AS conn_status
       FROM sync_runs r LEFT JOIN bank_connections bc ON bc.id = r.connection_id
      WHERE r.status != 'running'
      ORDER BY r.started_at DESC, r.id DESC LIMIT 1`,
  );
  if (lastRun && lastRun.status === 'error' && lastRun.conn_status !== 'revoked' && !consentExpired) {
    const when = formatDateNl(isoToLocalDate(lastRun.started_at));
    alerts.push({
      id: 'sync-error',
      level: 'error',
      title: 'Synchronisatie mislukt',
      message: `De laatste synchronisatie met de bank${when ? ` (${when})` : ''} is mislukt${lastRun.message ? `: ${lastRun.message}` : '.'}`,
      action: { label: 'Bekijk bankkoppeling', href: '#/settings/bank' },
    });
  }

  // First run: nothing linked and nothing imported yet.
  const hasActiveConnection = !!get(db, `SELECT 1 FROM bank_connections WHERE status = 'active' LIMIT 1`);
  const hasData = !!get(db, 'SELECT 1 FROM transactions LIMIT 1') || !!get(db, 'SELECT 1 FROM balance_snapshots LIMIT 1');
  if (!hasActiveConnection && !hasData) {
    alerts.push({
      id: 'welcome',
      level: 'info',
      title: 'Welkom!',
      message: input.enableBankingConfigured
        ? 'Koppel je Rabobank-betaalrekening via Instellingen → Bankkoppeling, of importeer een CSV-export om te beginnen.'
        : 'Importeer een CSV-export van je Rabobank-rekening om te beginnen.',
      action: { label: 'Importeren', href: '#/import' },
    });
  }

  for (const a of input.accounts) {
    if (a.isArchived) continue;
    if (a.type === 'credit_card') {
      const age = a.lastTransactionDate === null ? null : daysBetween(a.lastTransactionDate, today);
      if (age === null || age > STALE_DAYS) {
        alerts.push({
          id: `stale-card-${a.id}`,
          level: 'warning',
          title: `${a.name} is niet bijgewerkt`,
          message: age === null
            ? 'Er zijn nog geen creditcardtransacties. Download de CSV-export van je creditcard in Rabo Internetbankieren (desktop) en importeer die.'
            : `De nieuwste creditcardtransactie is van ${formatDateNl(a.lastTransactionDate!)}. Download een nieuwe CSV-export van je creditcard in Rabo Internetbankieren (desktop) en importeer die.`,
          action: { label: 'Importeren', href: '#/import' },
        });
      }
    }
    if (a.balanceEstimated && a.type === 'credit_card') {
      alerts.push({
        id: `card-balance-unknown-${a.id}`,
        level: 'warning',
        title: `Openstaand saldo ${a.name} onbekend`,
        message: 'De creditcardexport bevat geen saldo, dus het bedrag van vóór de eerste transactie ontbreekt. Leg één keer het openstaande bedrag vast (van je laatste overzicht of uit de Rabo-app).',
        action: { label: 'Saldo vastleggen', href: `#/accounts/${a.id}` },
      });
    } else if (a.balanceEstimated) {
      alerts.push({
        id: `estimated-${a.id}`,
        level: 'info',
        title: `Saldo ${a.name} is geschat`,
        message: 'Dit saldo is doorgerekend met overboekingen vanaf je andere rekeningen. Importeer een CSV-export van deze rekening voor het exacte saldo.',
        action: { label: 'Importeren', href: '#/import' },
      });
    }
    if (a.type === 'investment' && (a.staleDays === null || a.staleDays > STALE_DAYS)) {
      alerts.push({
        id: `stale-investment-${a.id}`,
        level: 'warning',
        title: `Waarde ${a.name} is verouderd`,
        message: a.staleDays === null
          ? 'Er is nog geen waarde bekend voor deze beleggingsrekening. Vul de actuele waarde of je posities in.'
          : `De laatst bekende waarde is ${a.staleDays} dagen oud. Werk de waarde of je posities bij.`,
        action: { label: 'Bijwerken', href: `#/accounts/${a.id}` },
      });
    }
  }

  if (input.uncategorizedCount > 0) {
    const n = input.uncategorizedCount;
    alerts.push({
      id: 'uncategorized',
      level: 'info',
      title: `${n} ${n === 1 ? 'transactie' : 'transacties'} zonder categorie`,
      message: `${n === 1 ? 'Er is 1 transactie' : `Er zijn ${n} transacties`} van de afgelopen 90 dagen nog niet gecategoriseerd. Categoriseer ze zodat je rapporten kloppen.`,
      action: { label: 'Categoriseren', href: `#/transactions?uncategorized=1&from=${addDays(today, -90)}&to=${today}` },
    });
  }

  // Stable sort by severity.
  return alerts.map((a, i) => ({ a, i })).sort((x, y) => LEVEL_ORDER[x.a.level] - LEVEL_ORDER[y.a.level] || x.i - y.i).map((x) => x.a);
}

interface ConnRow { id: number; aspsp_name: string; status: string; valid_until: string | null }

/**
 * Per bank: when there is a valid active connection, warn if its consent ends within 14 days. Otherwise,
 * if the newest (non-pending) connection has expired, report that. Revoked = disconnected on purpose.
 * Emits at most one 'consent-expiring' and one 'consent-expired' alert (the most urgent bank).
 */
function consentAlerts(db: Db, today: string): Alert[] {
  const conns = all<ConnRow>(db, 'SELECT id, aspsp_name, status, valid_until FROM bank_connections ORDER BY id DESC');
  const byBank = new Map<string, ConnRow[]>();
  for (const c of conns) {
    const list = byBank.get(c.aspsp_name) ?? [];
    list.push(c);
    byBank.set(c.aspsp_name, list);
  }

  let expiring: { bank: string; days: number; date: string } | null = null;
  let expired: string | null = null;
  for (const [bank, list] of byBank) {
    const valid = list
      .filter((c) => c.status === 'active')
      .map((c) => ({ c, end: consentEndDate(c.valid_until) }))
      .filter((x) => x.end === null || daysBetween(today, x.end) >= 0);
    if (valid.length > 0) {
      if (valid.some((x) => x.end === null)) continue; // no known end date
      const best = valid.reduce((a, b) => (b.end! > a.end! ? b : a));
      const days = daysBetween(today, best.end!);
      if (days <= CONSENT_WARNING_DAYS && (expiring === null || days < expiring.days)) expiring = { bank, days, date: best.end! };
      continue;
    }
    const latest = list.find((c) => c.status !== 'pending');
    if (!latest) continue;
    const end = consentEndDate(latest.valid_until);
    const lapsed = latest.status === 'expired' || (latest.status === 'active' && end !== null && daysBetween(today, end) < 0);
    if (lapsed && expired === null) expired = bank;
  }

  const out: Alert[] = [];
  if (expired !== null) {
    out.push({
      id: 'consent-expired',
      level: 'error',
      title: 'Bankkoppeling verlopen',
      message: `De toestemming voor ${expired} is verlopen. Nieuwe transacties worden niet meer automatisch opgehaald. Koppel je rekening opnieuw.`,
      action: { label: 'Opnieuw koppelen', href: '#/settings/bank' },
    });
  }
  if (expiring !== null) {
    const when = expiring.days === 0 ? 'vandaag' : expiring.days === 1 ? 'morgen' : `over ${expiring.days} dagen (${formatDateNl(expiring.date)})`;
    out.push({
      id: 'consent-expiring',
      level: 'warning',
      title: 'Bankkoppeling verloopt binnenkort',
      message: `De toestemming voor ${expiring.bank} verloopt ${when}. Vernieuw de koppeling om automatisch te blijven synchroniseren.`,
      action: { label: 'Vernieuwen', href: '#/settings/bank' },
    });
  }
  return out;
}

/** valid_until is an ISO timestamp (or a plain date); returns the local date, or null when unknown. */
function consentEndDate(validUntil: string | null): string | null {
  if (!validUntil) return null;
  if (isValidDate(validUntil)) return validUntil;
  return isoToLocalDate(validUntil);
}

function isoToLocalDate(iso: string): string | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : dateInZone(d);
}

/** '2026-12-01' -> '1 december 2026'. */
export function formatDateNl(date: string | null): string {
  if (!date || !isValidDate(date)) return '';
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS_NL[m - 1]} ${y}`;
}
