/** Human-readable message from a $fetch error (h3 createError shape). */
export function errorMessage(e: unknown): string {
  const err = e as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return err.data?.statusMessage || err.data?.message || err.statusMessage || err.message || 'Request failed'
}

export function formatDate(d: string | Date | null | undefined) {
  if (!d) return '—'
  // sv-SE formats as "2026-12-03 23:24:20"; the zone is the browser's, also during SSR (plugins/timezone.ts).
  return new Date(d).toLocaleString('sv-SE', { timeZone: tryUseNuxtApp()?.$displayTz as string | undefined, hour12: false })
}

/** "3m ago", "2h ago", "4d ago"; future times as "in 3m" (for titles and compact columns). */
export function timeAgo(d: string | Date | null | undefined) {
  if (!d) return '—'
  const diff = (Date.now() - new Date(d).getTime()) / 1000
  const s = Math.abs(diff)
  if (s < 60) return diff < 0 ? 'in <1m' : 'just now'
  for (const [unit, n] of [['d', 86400], ['h', 3600], ['m', 60]] as const) {
    if (s >= n) return diff < 0 ? `in ${Math.floor(s / n)}${unit}` : `${Math.floor(s / n)}${unit} ago`
  }
  return 'just now'
}

/** Compact binary size for gauges: 512K, 300M, 1.5G, 2.0T. */
export function shortBytes(n: number) {
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)}K`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)}M`
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(1)}G`
  return `${(n / 1024 ** 4).toFixed(1)}T`
}
