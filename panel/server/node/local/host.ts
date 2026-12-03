import os from 'node:os'
import { statfs } from 'node:fs/promises'
import type { NodeStats } from '../driver'
import { dataRoot } from './compose'

// In a container on Linux, os.* reads /proc/stat and /proc/meminfo, which show the whole host.
const cpuTimes = () => os.cpus().reduce((a, c) => {
  const t = c.times
  return { idle: a.idle + t.idle, total: a.total + t.user + t.nice + t.sys + t.idle + t.irq }
}, { idle: 0, total: 0 })

let last: { idle: number, total: number, at: number } | null = null

/** Host CPU (busy share since the previous call, or over 250 ms on the first), memory and the data disk. */
export async function hostStats(): Promise<NodeStats> {
  if (!last || Date.now() - last.at > 60_000) {
    last = { ...cpuTimes(), at: Date.now() }
    await new Promise(r => setTimeout(r, 250))
  }
  const now = cpuTimes()
  const dt = now.total - last.total
  const cpuPercent = dt > 0 ? (1 - (now.idle - last.idle) / dt) * 100 : 0
  last = { ...now, at: Date.now() }
  const fs = await statfs(dataRoot()).catch(() => null)
  return {
    cpuPercent: Math.max(0, Math.min(100, cpuPercent)),
    cores: os.cpus().length,
    memoryBytes: os.totalmem() - os.freemem(),
    memoryTotalBytes: os.totalmem(),
    diskBytes: fs ? (fs.blocks - fs.bavail) * fs.bsize : null,
    diskTotalBytes: fs ? fs.blocks * fs.bsize : null
  }
}
