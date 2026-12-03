// Helpers for cross-source deduplication (CSV vs bank rows of the same booking). Pure.
import { isPspKey, matchForm } from '../categorize/normalize.ts';

/** Who the money went to / came from, as far as two sources can agree on it. */
export interface Party {
  iban: string | null;
  merchantKey: string | null;
}

/** -1 = clearly different counterparties, 1 = cannot tell, 2 = same counterparty. */
export type Compat = -1 | 1 | 2;

const WEAK_WORDS = new Set(['the', 'van', 'der', 'den', 'het', 'een', 'and', 'en', 'bij', 'voor', 'via']);

function significantTokens(key: string): Set<string> {
  return new Set(matchForm(key).split(' ').filter((t) => t.length >= 3 && !WEAK_WORDS.has(t)));
}

/**
 * Are two rows plausibly about the same counterparty? Sources format names differently
 * ('Albert Heijn 1234' vs 'BEA, Apple Pay ALBERT HEIJN ...'), so only positive evidence of a difference
 * counts as incompatible: two different IBANs, or two merchant keys without a single shared word.
 * Payment-provider keys ('paypal', 'mollie') say nothing about the shop and count as unknown.
 */
export function partyCompat(a: Party, b: Party): Compat {
  if (a.iban && b.iban) return a.iban === b.iban ? 2 : -1;
  const ka = a.merchantKey && !isPspKey(a.merchantKey) ? a.merchantKey : null;
  const kb = b.merchantKey && !isPspKey(b.merchantKey) ? b.merchantKey : null;
  if (ka && kb) {
    if (ka === kb || ka.startsWith(kb + ' ') || kb.startsWith(ka + ' ')) return 2;
    const ta = significantTokens(ka);
    for (const t of significantTokens(kb)) if (ta.has(t)) return 1;
    return -1;
  }
  return 1;
}

export interface Candidate<E> {
  incoming: number; // index into the incoming list
  existing: E;
  existingId: number;
  compat: Compat;
  /** Absolute amount difference in cents, for matching that tolerates another amount (0 = same amount). */
  delta?: number;
  days: number; // absolute date distance
}

/**
 * Deterministic one-to-one assignment: best counterparty agreement first, then the closest amount (when
 * candidates carry a `delta`), then the closest date, then incoming order, then the lowest existing id. Each
 * incoming row and each existing row is used at most once, which keeps two identical coffees on one day as
 * two rows on both sides.
 */
export function assignPairs<E>(candidates: Array<Candidate<E>>): Map<number, Candidate<E>> {
  const sorted = candidates
    .filter((c) => c.compat > 0)
    .sort((x, y) => y.compat - x.compat || (x.delta ?? 0) - (y.delta ?? 0) || x.days - y.days || x.incoming - y.incoming || x.existingId - y.existingId);
  const byIncoming = new Map<number, Candidate<E>>();
  const usedExisting = new Set<number>();
  for (const c of sorted) {
    if (byIncoming.has(c.incoming) || usedExisting.has(c.existingId)) continue;
    byIncoming.set(c.incoming, c);
    usedExisting.add(c.existingId);
  }
  return byIncoming;
}
