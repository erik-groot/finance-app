// Budget API calls with cache updates and undo toasts.
//
// The budget month is cached under its GET path. Every mutation returns the fresh month
// (BudgetMutationResponse.month): it goes straight into the cache, other cached budget months are dropped
// (their RTA depends on this month), and the rest of the app is invalidated. The Budget view reads the
// month with `live: false` and only refetches for *other* changes (see isOwnVersion), so a mutation never
// triggers a second fetch of the month it just received.
import { signal } from '@preact/signals';
import type {
  AutoAssignResponse, AutoAssignStrategy, BudgetMonthResponse, BudgetMutationResponse, Target, TargetInput,
} from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { dataVersion, errorMessage, invalidate, request, setCache } from '../../api.ts';
import { toast } from '../../state.ts';
import { applyAssignedLocally, STRATEGY_LABELS, undoBody } from './logic.ts';

export const budgetPath = (month: string) => `/api/budget/${month}`;
export const SUMMARY_PATH = '/api/budget/summary';
export const SUGGESTIONS_PATH = '/api/budget/target-suggestions';

/** Bumped whenever this module writes a month into the cache, so views re-read it. */
export const budgetTick = signal(0);
/** Undo/redo availability as last reported by the server. */
export const undoState = signal<{ canUndo: boolean; canRedo: boolean }>({ canUndo: false, canRedo: false });
/** Past months the user unlocked with "Toch bewerken" (this session). Writes to them send `force: true`. */
export const forcedMonths = signal<string[]>([]);

export function unlockMonth(month: string): void {
  if (!forcedMonths.value.includes(month)) forcedMonths.value = [...forcedMonths.value, month];
}

const force = (month: string) => (forcedMonths.value.includes(month) ? { force: true } : {});

const knownMonths = new Set<string>();
/** dataVersion bumps caused by a budget mutation here, with the month path that is already fresh. */
const ownVersions = new Map<number, string>();
/** The month on screen: undo/redo answer with that month so the view stays current. */
let shownMonth: string | null = null;

/**
 * True when the dataVersion bump `v` came from a budget mutation in this module that already put fresh data
 * for `path` into the cache. Every other query (and every other month) refetches.
 */
export function isFreshFor(v: number, path: string | null): boolean {
  return path !== null && ownVersions.get(v) === path;
}

/** True when the dataVersion bump `v` came from a budget mutation (assign, move, auto, undo) in this module. */
export function isBudgetMutation(v: number): boolean {
  return ownVersions.has(v);
}

/** Remember that a month path is cached (so it can be dropped after a change elsewhere). */
export function noteMonthPath(path: string, shown: string | null): void {
  knownMonths.add(path);
  if (shown) shownMonth = shown;
}

function invalidateOthers(freshPath: string): void {
  ownVersions.set(dataVersion.value + 1, freshPath);
  if (ownVersions.size > 50) ownVersions.delete(ownVersions.keys().next().value as number);
  invalidate();
}

/** Put a fresh month into the cache, drop the other months and refresh everything else. */
export function storeMonth(m: BudgetMonthResponse): void {
  const path = budgetPath(m.month);
  for (const p of knownMonths) if (p !== path) setCache(p, () => undefined);
  knownMonths.clear();
  knownMonths.add(path);
  setCache<BudgetMonthResponse>(path, () => m);
  setCache(SUMMARY_PATH, () => undefined);
  budgetTick.value++;
  invalidateOthers(path);
}

function storeMutation(res: BudgetMutationResponse): void {
  undoState.value = { canUndo: res.canUndo, canRedo: res.canRedo };
  storeMonth(res.month);
}

const fmt = (c: number) => formatCents(c);

/** Budget toasts share one undo history: a newer one takes the button away from older ones (state.ts). */
const TAG = 'budget';

/**
 * Toast options for a logged change: "Ongedaan maken" undoes exactly that group (the server refuses when
 * something newer is active), never just "the newest action".
 */
function undoable(groupId: string | null): { action?: { label: string; run: () => void }; tag: string } {
  return groupId ? { action: { label: 'Ongedaan maken', run: () => void undo(groupId) }, tag: TAG } : { tag: TAG };
}


// ---------- mutations ----------

/** How a mutation reports a failure: a toast by default; a sheet passes `onError` to show it inline instead. */
export interface ErrorSink { onError?: (message: string) => void }
function reportError(err: unknown, sink?: ErrorSink): void {
  const message = errorMessage(err);
  if (sink?.onError) sink.onError(message);
  else toast(message, 'error');
}

/** Set Assigned for a category (optimistic). Returns the fresh month, or null on failure. */
export async function setAssigned(month: BudgetMonthResponse, categoryId: number, assignedCents: number, name: string, sink?: ErrorSink): Promise<BudgetMonthResponse | null> {
  const path = budgetPath(month.month);
  const before = month;
  const old = month.groups.flatMap((g) => g.categories).find((c) => c.id === categoryId)?.assignedCents ?? 0;
  if (old === assignedCents) return month;
  setCache<BudgetMonthResponse>(path, () => applyAssignedLocally(month, categoryId, assignedCents));
  budgetTick.value++;
  try {
    const res = await request<BudgetMutationResponse>(`${path}/categories/${categoryId}`, { method: 'PUT', body: { assignedCents, ...force(month.month) } });
    storeMutation(res);
    const delta = assignedCents - old;
    toast(delta > 0 ? `${fmt(delta)} toegewezen aan ${name}` : `${fmt(-delta)} terug van ${name}`, 'success', undoable(res.groupId));
    return res.month;
  } catch (err) {
    setCache<BudgetMonthResponse>(path, () => before);
    budgetTick.value++;
    reportError(err, sink);
    return null;
  }
}

/** Move money between categories (null = Klaar om toe te wijzen). */
export async function moveMoney(month: string, fromCategoryId: number | null, toCategoryId: number | null, amountCents: number, label: string, sink?: ErrorSink): Promise<BudgetMonthResponse | null> {
  try {
    const res = await request<BudgetMutationResponse>(`${budgetPath(month)}/move`, { method: 'POST', body: { fromCategoryId, toCategoryId, amountCents, ...force(month) } });
    storeMutation(res);
    toast(label, 'success', undoable(res.groupId));
    return res.month;
  } catch (err) {
    reportError(err, sink);
    return null;
  }
}

/** Dry run (preview) or apply an auto-assign strategy. Throws on errors (callers show them inline). */
export async function autoAssign(month: string, strategy: AutoAssignStrategy, opts: { categoryIds?: number[]; dryRun?: boolean } = {}): Promise<AutoAssignResponse> {
  const res = await request<AutoAssignResponse>(`${budgetPath(month)}/auto`, {
    method: 'POST',
    body: { strategy, categoryIds: opts.categoryIds, dryRun: opts.dryRun ?? false, ...force(month) },
  });
  if (res.applied && res.month) {
    storeMonth(res.month);
    undoState.value = { canUndo: true, canRedo: false };
    const n = res.changes.length;
    if (n > 0) {
      const amount = res.totalCents >= 0 ? `${fmt(res.totalCents)} toegewezen` : `${fmt(-res.totalCents)} terug naar Klaar om toe te wijzen`;
      toast(`${STRATEGY_LABELS[strategy]}: ${amount}`, 'success', undoable(res.groupId));
    }
  }
  return res;
}

/**
 * Undo. Toolbar, menu and ⌘Z undo the newest change; a toast passes the group it names (`expectedGroupId`).
 */
export async function undo(expectedGroupId?: string | null): Promise<void> {
  try {
    const res = await request<BudgetMutationResponse>('/api/budget/undo', { method: 'POST', body: undoBody(shownMonth, expectedGroupId) });
    if (res.groupId === null) {
      undoState.value = { canUndo: res.canUndo, canRedo: res.canRedo };
      toast('Er is niets om ongedaan te maken', 'info', { tag: TAG });
      return;
    }
    storeMutation(res);
    toast('Ongedaan gemaakt', 'success', { action: { label: 'Opnieuw', run: () => void redo() }, tag: TAG });
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

export async function redo(): Promise<void> {
  try {
    const res = await request<BudgetMutationResponse>('/api/budget/redo', { method: 'POST', body: { month: shownMonth } });
    if (res.groupId === null) {
      undoState.value = { canUndo: res.canUndo, canRedo: res.canRedo };
      toast('Er is niets om opnieuw te doen', 'info', { tag: TAG });
      return;
    }
    storeMutation(res);
    toast('Opnieuw gedaan', 'success', undoable(res.groupId));
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/** Targets, snooze and notes change the month's numbers but return no month: refetch everything. */
function refreshAll(): void {
  for (const p of knownMonths) setCache(p, () => undefined);
  knownMonths.clear();
  setCache(SUMMARY_PATH, () => undefined);
  setCache(SUGGESTIONS_PATH, () => undefined);
  budgetTick.value++;
  invalidate();
}

export async function saveTarget(categoryId: number, input: TargetInput): Promise<Target> {
  const t = await request<Target>(`/api/categories/${categoryId}/target`, { method: 'PUT', body: input });
  refreshAll();
  return t;
}

export async function deleteTarget(categoryId: number): Promise<void> {
  await request(`/api/categories/${categoryId}/target`, { method: 'DELETE' });
  refreshAll();
}

export async function setSnooze(categoryId: number, month: string, snoozed: boolean): Promise<void> {
  await request(`/api/categories/${categoryId}/snooze`, { method: 'POST', body: { month, snoozed } });
  refreshAll();
}

export async function saveNote(categoryId: number, note: string | null): Promise<void> {
  await request(`/api/categories/${categoryId}`, { method: 'PATCH', body: { note } });
  refreshAll();
}

export async function startBudget(month: string): Promise<void> {
  await request('/api/budget/start', { method: 'POST', body: { month } });
  refreshAll();
}

/** Called after a budget CSV import or anything else that rewrites the plan. */
export function budgetChanged(): void {
  refreshAll();
}
