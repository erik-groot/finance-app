// The toast stack as a pure function (state.ts holds the signal), so the rules are unit testable in Node.

export interface ToastAction { label: string; run: () => void }

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  action?: ToastAction;
  /**
   * Toasts with the same tag share one undo history (e.g. 'budget'). Only the newest toast of a tag keeps its
   * action: an older "Ongedaan maken" would undo the newest change instead of the one it names.
   */
  tag?: string;
}

/** Adds a toast, keeping at most `limit`. A tagged toast with an action takes the action away from older toasts with that tag. */
export function pushToast(list: Toast[], t: Toast, limit = 3): Toast[] {
  const kept = t.tag && t.action ? list.map((x) => (x.tag === t.tag && x.action ? { ...x, action: undefined } : x)) : list;
  return [...kept, t].slice(-Math.max(1, limit));
}
