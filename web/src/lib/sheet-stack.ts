// Which open sheet is on top, as a pure list (components/ui.tsx holds the signal), so the rules are unit testable
// in Node. The order is the order of showModal(), which is the browser's top-layer order: last = topmost dialog.
// The shell uses it to render toasts inside the topmost sheet (app.tsx Toasts): a modal <dialog> covers the page
// and makes everything outside it inert, so a toast left in the page is hidden, unclickable and not announced.

/** A sheet opened: it is now the topmost. One that is already listed moves to the top. */
export function sheetOpened<T>(stack: readonly T[], sheet: T): T[] {
  return [...stack.filter((s) => s !== sheet), sheet];
}

/** A sheet started closing or went away. The one below it (if any) is the topmost again. */
export function sheetClosed<T>(stack: readonly T[], sheet: T): T[] {
  return stack.filter((s) => s !== sheet);
}

/** The topmost open sheet, or null when none is open. */
export function topSheet<T>(stack: readonly T[]): T | null {
  return stack.length > 0 ? stack[stack.length - 1] : null;
}
