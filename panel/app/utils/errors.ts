/** Human-readable message from a $fetch error (h3 createError shape). */
export function errorMessage(e: unknown): string {
  const err = e as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return err.data?.statusMessage || err.data?.message || err.statusMessage || err.message || 'Request failed'
}

export function formatDate(d: string | Date | null | undefined) {
  if (!d) return '—'
  const t = new Date(d)
  const z = (n: number) => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())} ${z(t.getHours())}:${z(t.getMinutes())}:${z(t.getSeconds())}`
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
