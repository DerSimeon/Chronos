import { pushTick, stackUsage, USAGE_INTERVAL_MS, usageTick } from '../utils/stack-usage'

/**
 * Samples every running stack container every 15 s. ponytail: in memory, so a panel restart starts the
 * sparklines over; persist to Postgres if longer history is ever wanted.
 */
export default defineNitroPlugin((nitro) => {
  let counters = new Map<string, { cpuTotal: number, systemTotal: number }>()
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return // Docker slower than the interval: skip instead of piling up
    busy = true
    try {
      const { next, perProject } = usageTick(counters, await useNode().containerUsage())
      counters = next
      pushTick(stackUsage, perProject)
    } catch {
      // Docker unreachable: keep the old history, try again next tick.
    } finally {
      busy = false
    }
  }, USAGE_INTERVAL_MS)
  nitro.hooks.hook('close', () => clearInterval(timer))
})
