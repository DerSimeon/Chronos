import * as z from 'zod'
import type { PortRequest } from './templates'

/** Range for automatically assigned ports (CHRONOS_PORT_RANGE, e.g. "25565-26565"). */
function autoRange(): [number, number] {
  const m = /^(\d+)-(\d+)$/.exec(process.env.CHRONOS_PORT_RANGE || '25565-26565')
  if (!m) throw new Error('[chronos] CHRONOS_PORT_RANGE must look like 25565-26565')
  return [Number(m[1]), Number(m[2])]
}

/**
 * Pure part of the allocator. Explicit user choices must be free (409); template defaults
 * fall back to the first free port in the range. `taken` holds "port/protocol".
 */
export function pickPorts(requests: PortRequest[], taken: Set<string>, [lo, hi]: [number, number]) {
  const result: { key: string, port: number, protocol: string }[] = []
  for (const r of requests) {
    const free = (p: number) => !taken.has(`${p}/${r.protocol}`)
    let port = r.requested && free(r.requested) ? r.requested : undefined
    if (!port && r.explicit) {
      throw createError({ statusCode: 409, statusMessage: `Port ${r.requested}/${r.protocol} is already in use`, data: { code: 'port_taken', issues: [{ path: r.key, message: 'Port already in use' }] } })
    }
    // ponytail: linear scan over the range, fine for ~1000 ports
    for (let p = lo; !port && p <= hi; p++) if (free(p)) port = p
    if (!port) throw createError({ statusCode: 409, statusMessage: `No free ${r.protocol} port in ${lo}-${hi}`, data: { code: 'no_free_port' } })
    taken.add(`${port}/${r.protocol}`)
    result.push({ key: r.key, port, protocol: r.protocol })
  }
  return result
}

/** Kinds of `PortAllocation` rows (see the schema). */
export type PortKind = 'var' | 'extra' | 'compose'

/**
 * Taken = allocated in the DB (other stacks, and this stack's rows of kinds not being replaced), or published right now
 * by containers outside this stack. Plain host processes (not containers) are invisible here; `up` then fails with
 * Docker's "port is already allocated".
 */
export async function allocatePorts(stack: { id?: string, slug: string, nodeId: string }, requests: PortRequest[], replacing: PortKind[] = ['var'], pending: { port: number, protocol: string }[] = []) {
  const allocated = await usePrisma().portAllocation.findMany({ where: { nodeId: stack.nodeId } })
  const live = await useNode(stack.nodeId).publishedPorts()
  const taken = new Set([
    ...allocated.filter(a => a.stackId !== stack.id || !replacing.includes(a.kind as PortKind)).map(a => `${a.port}/${a.protocol}`),
    ...live.filter(p => p.project !== `chr-${stack.slug}`).map(p => `${p.port}/${p.protocol}`),
    // picked in this request but not saved yet
    ...pending.map(p => `${p.port}/${p.protocol}`)
  ])
  return pickPorts(requests, taken, autoRange())
}

/**
 * Raw compose: every published host port must be free (409 port_taken otherwise). Returns the allocations (key = the
 * service) that replace the stack's var/compose rows; an ejected stack's template ports become compose ports.
 */
export async function composeAllocations(stack: { id?: string, slug: string, nodeId: string }, config: unknown) {
  let published
  try {
    published = publishedPorts(config)
  } catch (e) {
    throw createError({ statusCode: 422, statusMessage: 'Compose file rejected', data: { code: 'compose_invalid', issues: [{ path: '', message: (e as Error).message }] } })
  }
  return allocatePorts(stack, published.map(p => ({ key: p.service, protocol: p.protocol, requested: p.port, explicit: true })), ['var', 'compose'])
}

/** Extra ports (host port = container port on the primary service). Port left out = any free one in the range. */
export const extraPortSchema = z.object({
  port: z.number().int().min(1).max(65535).optional(),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  /** What it is for, e.g. "Dynmap" */
  purpose: z.string().trim().max(64).default('')
})
export const extraPortsSchema = z.array(extraPortSchema).max(20)
export const extraPortRequests = (list: z.infer<typeof extraPortsSchema>): PortRequest[] =>
  list.map(p => ({ key: '', protocol: p.protocol, requested: p.port, explicit: p.port !== undefined }))
