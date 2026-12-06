/**
 * Live UI: when the panel reports a change (SSE /api/v1/events, sent after every successful write),
 * refetch the page's data. Hidden tabs wait until they are visible again; a reconnect refetches
 * once, since changes may have been missed while the stream was down.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const { loggedIn } = useUserSession()
  let source: EventSource | undefined
  let retries = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let stale = false

  // Only data that has loaded: refreshing an idle useFetch (immediate: false, e.g. gated by a scope) would start it.
  const loadedKeys = () => Object.entries(nuxtApp._asyncData).filter(([, d]) => d && d.status.value !== 'idle').map(([k]) => k)
  const refetch = () => void refreshNuxtData(loadedKeys())

  function changed() {
    clearTimeout(debounce)
    // One write often audits several rows; coalesce them into one refetch.
    debounce = setTimeout(() => {
      if (document.hidden) stale = true
      else refetch()
    }, 300)
  }

  function connect() {
    clearTimeout(retryTimer)
    source?.close()
    source = undefined
    if (!loggedIn.value) return
    source = new EventSource('/api/v1/events')
    source.addEventListener('change', changed)
    source.onopen = () => {
      if (retries) changed()
      retries = 0
    }
    source.onerror = () => {
      source?.close()
      retryTimer = setTimeout(connect, Math.min(30_000, 2000 * 2 ** retries++))
    }
  }

  watch(loggedIn, connect, { immediate: true })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && stale) {
      stale = false
      refetch()
    }
  })
})
