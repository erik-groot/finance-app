// Data hooks for the budget screen. Budget queries are not "live": a budget mutation already hands back
// the fresh month (actions.ts), so they only refetch when something else in the app changed.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { BudgetMonthResponse, BudgetSummary, TargetSuggestion } from '../../../../shared/types.ts';
import { dataVersion, peekCache, useQuery, type QueryState } from '../../api.ts';
import { budgetPath, budgetTick, isBudgetMutation, isFreshFor, noteMonthPath, SUGGESTIONS_PATH, SUMMARY_PATH } from './actions.ts';

/**
 * Calls `reload` when dataVersion changes, except when a budget mutation from actions.ts already put fresh
 * data for `path` into the cache.
 */
export function useExternalRefresh(reload: () => void, path: string | null = null, opts: { ignoreBudget?: boolean } = {}): void {
  const v = dataVersion.value;
  const first = useRef(true);
  const cb = useRef(reload);
  cb.current = reload;
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (isFreshFor(v, path) || (opts.ignoreBudget && isBudgetMutation(v))) return;
    cb.current();
  }, [v]);
}

function useCachedQuery<T>(path: string | null, opts: { ignoreBudget?: boolean } = {}): QueryState<T> {
  void budgetTick.value; // re-render when actions.ts writes the cache
  const q = useQuery<T>(path, { live: false });
  useExternalRefresh(q.reload, path, opts);
  const cached = path ? peekCache<T>(path) : undefined;
  if (cached === undefined) return q;
  return { ...q, data: cached, stale: false };
}

/** A budget month; `shown` marks it as the month on screen (undo/redo answer with it). */
export function useBudgetMonth(month: string | null, opts: { shown?: boolean } = {}): QueryState<BudgetMonthResponse> {
  const path = month ? budgetPath(month) : null;
  if (path && month) noteMonthPath(path, opts.shown ? month : null);
  return useCachedQuery<BudgetMonthResponse>(path);
}

/** The budget summary. The budget screen only needs `started`, so it skips refetching after its own changes. */
export function useBudgetSummary(enabled = true, opts: { ignoreBudget?: boolean } = {}): QueryState<BudgetSummary> {
  return useCachedQuery<BudgetSummary>(enabled ? SUMMARY_PATH : null, opts);
}

export function useSuggestions(enabled = true): QueryState<TargetSuggestion[]> {
  return useCachedQuery<TargetSuggestion[]>(enabled ? SUGGESTIONS_PATH : null);
}

/** 'smooth' for programmatic scrolling (a sheet moving to the next row or to the opened editor), 'auto' with reduced motion. */
export function scrollBehavior(): ScrollBehavior {
  const reduce = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return reduce ? 'auto' : 'smooth';
}

/** matchMedia as state (e.g. DESK_MEDIA_QUERY switches the budget to the table layout). */
export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [match, setMatch] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}
