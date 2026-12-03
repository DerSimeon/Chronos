/** Human-readable message from a $fetch error (h3 createError shape). */
export function errorMessage(e: unknown): string {
  const err = e as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return err.data?.statusMessage || err.data?.message || err.statusMessage || err.message || 'Request failed'
}

export function formatDate(d: string | Date | null | undefined) {
  return d ? new Date(d).toLocaleString() : '—'
}
