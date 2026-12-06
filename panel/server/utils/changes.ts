/**
 * In-process change feed for the live UI: audit() signals after every successful write,
 * /api/v1/events streams each signal to open browser tabs, which refetch what they show.
 * Carries no detail, so a tab learns nothing it could not see by reloading.
 */
const listeners = new Set<() => void>()

export function subscribeChanges(fn: () => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export function notifyChange() {
  for (const fn of listeners) fn()
}
