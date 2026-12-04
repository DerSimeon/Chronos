import type { ContainerUsage } from '../node/driver'

/** 40 samples, one every 15 s: the last 10 minutes. */
export const USAGE_INTERVAL_MS = 15_000
export const USAGE_KEEP = 40

export interface UsageHistory { cpu: number[], mem: number[] }
type Counters = Map<string, { cpuTotal: number, systemTotal: number }>

/** CPU/memory history per compose project (chr-<slug>), filled by plugins/stack-usage.ts. */
export const stackUsage = new Map<string, UsageHistory>()

/**
 * One tick: CPU % per project (100 = one core, like `docker stats`) from the counter delta since the previous
 * tick of the same container, memory summed. A container seen for the first time counts 0 % CPU.
 */
export function usageTick(prev: Counters, samples: ContainerUsage[]) {
  const next: Counters = new Map()
  const perProject = new Map<string, { cpu: number, mem: number }>()
  for (const s of samples) {
    next.set(s.id, { cpuTotal: s.cpuTotal, systemTotal: s.systemTotal })
    const p = prev.get(s.id)
    const cpuDelta = p ? s.cpuTotal - p.cpuTotal : 0
    const sysDelta = p ? s.systemTotal - p.systemTotal : 0
    const cpu = cpuDelta > 0 && sysDelta > 0 ? (cpuDelta / sysDelta) * s.cpus * 100 : 0
    const acc = perProject.get(s.project) ?? { cpu: 0, mem: 0 }
    perProject.set(s.project, { cpu: acc.cpu + cpu, mem: acc.mem + s.memoryBytes })
  }
  return { next, perProject }
}

/** Appends a tick to every known project; projects without running containers get 0 so the line drops. */
export function pushTick(history: Map<string, UsageHistory>, perProject: Map<string, { cpu: number, mem: number }>, keep = USAGE_KEEP) {
  for (const project of new Set([...history.keys(), ...perProject.keys()])) {
    const h = history.get(project) ?? { cpu: [], mem: [] }
    const v = perProject.get(project) ?? { cpu: 0, mem: 0 }
    h.cpu = [...h.cpu, Math.round(v.cpu * 10) / 10].slice(-keep)
    h.mem = [...h.mem, v.mem].slice(-keep)
    // Forget projects that have been idle for the whole window (deleted or long stopped).
    if (!perProject.has(project) && h.cpu.length === keep && h.mem.every(m => m === 0)) history.delete(project)
    else history.set(project, h)
  }
}
