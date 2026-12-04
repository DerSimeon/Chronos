import type Docker from 'dockerode'
import type { Duplex } from 'node:stream'
import type { ContainerInfo, ContainerStats, ContainerUsage, PublishedPort } from '../driver'

export async function findContainer(docker: Docker, slug: string, service: string) {
  const [info] = await docker.listContainers({
    all: true,
    filters: { label: [`com.docker.compose.project=chr-${slug}`, `com.docker.compose.service=${service}`] }
  })
  return info
}

export async function publishedPorts(docker: Docker): Promise<PublishedPort[]> {
  const containers = await docker.listContainers()
  return containers.flatMap(c => (c.Ports ?? [])
    .filter(p => p.PublicPort)
    .map(p => ({ port: p.PublicPort, protocol: p.Type, project: c.Labels['com.docker.compose.project'] ?? null })))
}

/** Every compose-managed container (all states), with its project name. One Docker call for all stacks. */
export async function listProjectContainers(docker: Docker): Promise<ContainerInfo[]> {
  const cs = await docker.listContainers({ all: true, filters: { label: ['com.docker.compose.project'] } })
  return cs.map(c => ({
    project: c.Labels['com.docker.compose.project']!,
    name: (c.Names[0] ?? '').replace(/^\//, ''),
    service: c.Labels['com.docker.compose.service'] ?? '',
    state: c.State,
    status: c.Status,
    health: /\((healthy|unhealthy)\)/.exec(c.Status)?.[1] ?? (/health: starting/.test(c.Status) ? 'starting' : null),
    image: c.Image,
    ports: (c.Ports ?? []).filter(p => p.PublicPort).map(p => ({ host: p.IP ?? '', published: p.PublicPort, target: p.PrivatePort, protocol: p.Type }))
  }))
}

/** Raw CPU counters and memory of every running compose container (one-shot stats, in parallel). */
export async function containerUsage(docker: Docker): Promise<ContainerUsage[]> {
  const cs = await docker.listContainers({ filters: { label: ['com.docker.compose.project'] } })
  const out = await Promise.all(cs.map(async (c) => {
    try {
      const s = await docker.getContainer(c.Id).stats({ 'stream': false, 'one-shot': true }) as unknown as RawStats
      const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.cache ?? 0
      return {
        project: c.Labels['com.docker.compose.project']!,
        id: c.Id,
        cpuTotal: s.cpu_stats.cpu_usage.total_usage,
        systemTotal: s.cpu_stats.system_cpu_usage ?? 0,
        cpus: s.cpu_stats.online_cpus ?? 1,
        memoryBytes: Math.max(0, (s.memory_stats.usage ?? 0) - cache)
      }
    } catch {
      return null // stopped between list and stats
    }
  }))
  return out.filter(x => x !== null)
}

/** Writes one line to the service's stdin through a short attach. stdin stays open (StdinOnce=false). */
export async function sendInput(docker: Docker, slug: string, service: string, text: string) {
  const info = await findContainer(docker, slug, service)
  if (!info || info.State !== 'running') throw new Error(`Service ${service} is not running`)
  const container = docker.getContainer(info.Id)
  const { Config } = await container.inspect()
  if (!Config.OpenStdin) throw new Error(`Service ${service} has no stdin (needs stdin_open: true and tty: true)`)
  // Dial directly with an empty body (Content-Length: 0). dockerode's attach() sends its options as a JSON body,
  // and after the hijack the daemon forwards unread body bytes to stdin: the server sometimes got
  // `{"stream":true,...}` typed in front of the command. No body at all (chunked) makes the proxy wait forever.
  const stream = await new Promise<Duplex>((resolve, reject) => docker.modem.dial({
    path: `/containers/${info.Id}/attach?`,
    method: 'POST',
    isStream: true,
    hijack: true,
    openStdin: true,
    file: Buffer.alloc(0),
    statusCodes: { 101: true, 200: true, 404: 'no such container', 500: 'server error' },
    options: { stream: true, stdin: true }
  }, (e: unknown, s: unknown) => (e ? reject(e) : resolve(s as Duplex))))
  await new Promise<void>((resolve, reject) => stream.write(`${text}\n`, e => (e ? reject(e) : resolve())))
  // Give Docker a moment to forward, then drop the connection without a half-close (that would read as EOF).
  setTimeout(() => stream.destroy(), 250)
}

/** CPU/memory/network samples about once a second until stop() or the container stops. */
export function streamStats(docker: Docker, slug: string, service: string, onSample: (s: ContainerStats) => void, onEnd: () => void) {
  let stopped = false
  let stream: NodeJS.ReadableStream | undefined
  void (async () => {
    const info = await findContainer(docker, slug, service)
    if (!info || stopped) return onEnd()
    stream = await docker.getContainer(info.Id).stats({ stream: true }) as unknown as NodeJS.ReadableStream
    let buf = ''
    stream.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (line.trim()) onSample(toSample(JSON.parse(line)))
      }
    })
    stream.on('end', onEnd)
    stream.on('error', onEnd)
  })().catch(onEnd)
  return () => {
    stopped = true;
    (stream as unknown as { destroy?: () => void } | undefined)?.destroy?.()
  }
}

interface RawStats {
  read: string
  cpu_stats: { cpu_usage: { total_usage: number }, system_cpu_usage?: number, online_cpus?: number }
  precpu_stats: { cpu_usage: { total_usage: number }, system_cpu_usage?: number }
  memory_stats: { usage?: number, limit?: number, stats?: { inactive_file?: number, cache?: number } }
  networks?: Record<string, { rx_bytes: number, tx_bytes: number }>
}

/** Same math as `docker stats`. */
export function toSample(s: RawStats): ContainerStats {
  const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage
  const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0)
  const cpus = s.cpu_stats.online_cpus ?? 1
  const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.cache ?? 0
  const nets = Object.values(s.networks ?? {})
  return {
    at: s.read,
    cpuPercent: sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0,
    memoryBytes: Math.max(0, (s.memory_stats.usage ?? 0) - cache),
    memoryLimitBytes: s.memory_stats.limit ?? 0,
    netRxBytes: nets.reduce((a, n) => a + n.rx_bytes, 0),
    netTxBytes: nets.reduce((a, n) => a + n.tx_bytes, 0)
  }
}
