import { parse, parseDocument } from 'yaml'

/** Pure rules for internal ports and shared networks (no Nitro imports, so unit tests load this directly). */

export const NETWORK_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
/** Docker name of a shared network. Stacks' own networks are chr-<slug>_*, so the two never collide. */
export const dockerNetwork = (name: string) => `chr-net-${name}`

/** Does a compose `ports` entry use the variable? ${KEY}, ${KEY:-x}, ${KEY-x}, ${KEY:?x} or $KEY. */
export function usesVar(entry: unknown, key: string) {
  const text = typeof entry === 'string' ? entry : JSON.stringify(entry)
  return new RegExp(`\\$\\{${key}(?:[:?-][^}]*)?\\}|\\$${key}(?![A-Za-z0-9_])`).test(text)
}

export interface Layout {
  /** service -> its compose ports without the internal ones; replaces the service's list (`!override`). */
  ports: Record<string, unknown[]>
  /** service -> networks it joins in the override (shared ones with DNS aliases, plus default when the compose names none). */
  networks: Record<string, Record<string, { aliases: string[] } | Record<string, never>>>
  /** Docker names of the shared networks, declared external. */
  external: string[]
}

export interface LayoutStack { slug: string, compose: string, primaryService: string | null, internalPorts: string[], networks: string[] }

/**
 * What chronos.override.yml changes about ports and networks. Internal ports: their `ports` entries go. Shared
 * networks: every service joins each one, reachable as <slug>-<service>; the primary (or the only) service also as <slug>.
 */
export function stackLayout(s: LayoutStack): Layout {
  let services: Record<string, unknown> = {}
  try {
    const doc = parse(s.compose) as { services?: Record<string, unknown> } | null
    services = doc?.services ?? {}
  } catch {
    // unparseable compose never reaches deploy (validateCompose)
  }
  const names = Object.keys(services)
  const main = s.primaryService ?? (names.length === 1 ? names[0] : null)
  const out: Layout = { ports: {}, networks: {}, external: s.networks.map(dockerNetwork) }
  for (const name of names) {
    const svc = (services[name] ?? {}) as Record<string, unknown>
    if (s.internalPorts.length && Array.isArray(svc.ports)) {
      const kept = svc.ports.filter(e => !s.internalPorts.some(k => usesVar(e, k)))
      if (kept.length < svc.ports.length) out.ports[name] = kept
    }
    // network_mode (e.g. service:vpn) shares another container's network; such a service can't join networks
    if (s.networks.length && !svc.network_mode) {
      const aliases = [`${s.slug}-${name}`, ...(name === main ? [s.slug] : [])]
      out.networks[name] = {
        ...(svc.networks ? {} : { default: {} }),
        ...Object.fromEntries(out.external.map(n => [n, { aliases }]))
      }
    }
  }
  return out
}

/** The compose text with the internal ports' entries removed (eject: the compose becomes the user's, internal flags go away). */
export function composeWithoutInternalPorts(s: LayoutStack): string {
  const { ports } = stackLayout(s)
  if (!Object.keys(ports).length) return s.compose
  const doc = parseDocument(s.compose)
  for (const [name, kept] of Object.entries(ports)) {
    if (kept.length) doc.setIn(['services', name, 'ports'], kept)
    else doc.deleteIn(['services', name, 'ports'])
  }
  return doc.toString()
}
