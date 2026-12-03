/**
 * Stacks plus live container state for every stack, shared by the system bar, overview and stacks list
 * (same useFetch keys = one request each). Polls every 10 s while mounted.
 */
export function useFleet() {
  const { can } = useScopes()
  const stacks = useFetch<Stack[]>('/api/v1/stacks', { key: 'fleet-stacks', default: () => [], immediate: can('stack:read') })
  const status = useFetch<Record<string, Container[]>>('/api/v1/status', { key: 'fleet-status', default: () => ({}), immediate: can('stack:read') })

  if (import.meta.client) {
    let timer: ReturnType<typeof setInterval> | undefined
    onMounted(() => {
      if (can('stack:read')) timer = setInterval(() => status.refresh(), 10_000)
    })
    onBeforeUnmount(() => clearInterval(timer))
  }

  const rows = computed(() => stacks.data.value.map((s) => {
    const containers = status.data.value[s.id] ?? []
    return { stack: s, containers, lamp: stackLamp(containers) }
  }))
  const counts = computed(() => ({
    total: rows.value.length,
    up: rows.value.filter(r => r.lamp === 'ok').length,
    caution: rows.value.filter(r => r.lamp === 'caution').length,
    fault: rows.value.filter(r => r.lamp === 'fault').length
  }))
  return { rows, counts, pending: computed(() => stacks.pending.value), refresh: () => Promise.all([stacks.refresh(), status.refresh()]) }
}
