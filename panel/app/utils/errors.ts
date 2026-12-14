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

/**
 * The clock relative times count from. SSR and hydration must render the same text, so both use the server's render
 * time (carried in the payload); after hydration it is the live clock.
 */
function now() {
  // Outside Nuxt (unit tests) neither flag is set: plain clock.
  const app = import.meta.server || import.meta.client ? tryUseNuxtApp() : null
  if (!app || !(import.meta.server || app.isHydrating)) return Date.now()
  return useState('renderedAt', () => Date.now()).value
}

/** "3h ago" / "vor 3 Std.", future times "in 3m", in the UI language (compact columns and titles). */
export function timeAgo(d: string | Date | null | undefined, locale = tryUseNuxtApp()?.$i18n.locale.value ?? 'en') {
  if (!d) return '—'
  const diff = (new Date(d).getTime() - now()) / 1000
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' })
  for (const [unit, n] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(diff) >= n) return rtf.format(Math.trunc(diff / n), unit)
  }
  return rtf.format(0, 'second')
}

/** Compact binary size for gauges: 512K, 300M, 1.5G, 2.0T. */
export function shortBytes(n: number) {
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)}K`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)}M`
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(1)}G`
  return `${(n / 1024 ** 4).toFixed(1)}T`
}
