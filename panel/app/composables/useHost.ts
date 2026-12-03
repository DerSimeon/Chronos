export interface NodeStats {
  cpuPercent: number
  cores: number
  memoryBytes: number
  memoryTotalBytes: number
  diskBytes: number | null
  diskTotalBytes: number | null
  allocation: { cpus: number, memoryMb: number, unlimited: number, budget: { cpus: number | null, memoryMb: number | null } }
}

const KEEP = 36

/**
 * Host stats polled every 5 s while a page uses it, plus the last ~3 minutes of samples for sparklines.
 * The history lives in useState, so it survives navigating away and back.
 */
export async function useHost() {
  const { can } = useScopes()
  const stats = useFetch<NodeStats>('/api/v1/node/stats', { key: 'node-stats', immediate: can('node:read') })
  const history = useState<{ cpu: number[], mem: number[], disk: number[] }>('host-history', () => ({ cpu: [], mem: [], disk: [] }))
  const push = (s: NodeStats | undefined) => {
    if (!s) return
    const h = history.value
    const add = (a: number[], v: number) => [...a, v].slice(-KEEP)
    history.value = {
      cpu: add(h.cpu, s.cpuPercent),
      mem: add(h.mem, s.memoryBytes / s.memoryTotalBytes * 100),
      disk: s.diskTotalBytes ? add(h.disk, s.diskBytes! / s.diskTotalBytes * 100) : h.disk
    }
  }
  if (import.meta.client) {
    let timer: ReturnType<typeof setInterval> | undefined
    onMounted(() => {
      push(stats.data.value)
      if (can('node:read')) {
        timer = setInterval(async () => {
          await stats.refresh()
          push(stats.data.value)
        }, 5000)
      }
    })
    onBeforeUnmount(() => clearInterval(timer))
  }
  // Awaited last: hooks registered after an await inside a composable lose their component.
  // Awaiting at all makes the server render the numbers the browser hydrates with.
  await stats
  return { stats: stats.data, history }
}
