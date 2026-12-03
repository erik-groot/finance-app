// Saving a split from the editor (docs/SPLITS.md): the PUT, the confirmation text, and what to do when the server
// refuses it. No DOM and no signals (the API functions are passed in), so it is unit testable in Node.
import type { SplitInput, Transaction, TransactionPatchResponse } from '../../../../shared/types.ts';

export interface SplitSaveDeps {
  /**
   * A mutating request that refreshes every mounted query on success (api.ts `mutate`). A split changes line
   * totals and which category filters a row belongs to, so lists and their In/Uit totals must reload.
   */
  mutate: <T>(method: 'PUT', path: string, body: unknown) => Promise<T>;
  /** A GET (api.ts `request`). */
  request: <T>(path: string) => Promise<T>;
  /** Refresh every mounted query (api.ts `invalidate`). */
  invalidate: () => void;
  errorMessage: (err: unknown) => string;
}

export type SplitSaveResult =
  | { ok: true; res: TransactionPatchResponse; message: string; tone: 'success' | 'info' }
  | {
    ok: false;
    error: string;
    /** The transaction as it is now, fetched after a refusal (null when that was not possible or not needed). */
    fresh: Transaction | null;
    /** The transaction no longer exists (a pending row the bank replaced): close the sheets. */
    gone: boolean;
  };

/** HTTP status of an ApiError-like error, or null. */
function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : null;
}

/** The confirmation after a successful save or "Splitsing opheffen". */
export function savedMessage(res: TransactionPatchResponse, body: SplitInput, payee: string): { message: string; tone: 'success' | 'info' } {
  if (body.lines.length === 0) return { message: 'Splitsing opgeheven', tone: 'success' };
  if (res.rule) return { message: `Transactie gesplitst en onthouden voor ${payee}`, tone: 'success' };
  if (body.remember && res.ruleSkipped === 'no-identifier') {
    return { message: 'Transactie gesplitst. Onthouden lukte niet: er is geen herkenbare tegenpartij.', tone: 'info' };
  }
  if (body.remember) return { message: 'Transactie gesplitst. Deze verdeling kon niet als regel onthouden worden.', tone: 'info' };
  return { message: 'Transactie gesplitst', tone: 'success' };
}

/**
 * PUT the split. On a refusal (400/404) the transaction is fetched again: its amount may have changed while the
 * editor was open (a pending row that booked for another amount, docs/SPLITS.md rule 6), or it may be gone.
 */
export async function saveSplit(deps: SplitSaveDeps, tx: Pick<Transaction, 'id'>, body: SplitInput, payee: string): Promise<SplitSaveResult> {
  try {
    const res = await deps.mutate<TransactionPatchResponse>('PUT', `/api/transactions/${tx.id}/splits`, body);
    return { ok: true, res, ...savedMessage(res, body, payee) };
  } catch (err) {
    const error = deps.errorMessage(err);
    const status = statusOf(err);
    if (status !== 400 && status !== 404) return { ok: false, error, fresh: null, gone: false };
    try {
      return { ok: false, error, fresh: await deps.request<Transaction>(`/api/transactions/${tx.id}`), gone: false };
    } catch (again) {
      if (statusOf(again) !== 404) return { ok: false, error, fresh: null, gone: false };
      deps.invalidate();
      return { ok: false, error: 'Deze transactie bestaat niet meer; de bank heeft hem vervangen. De lijst is bijgewerkt.', fresh: null, gone: true };
    }
  }
}
