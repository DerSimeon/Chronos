import { isIP } from 'node:net'

/** IPv4 ranges a download must never reach: this host, private networks, the Docker bridge, link-local (cloud metadata), CGNAT, test and multicast. */
const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]
const v4 = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0)
const v4Public = (ip: string) => !V4_BLOCKED.some(([net, bits]) => Math.floor(v4(ip) / 2 ** (32 - bits)) === Math.floor(v4(net) / 2 ** (32 - bits)))

/** The eight 16-bit groups of an IPv6 address (handles `::` and a trailing dotted IPv4). */
function v6Groups(ip: string): number[] {
  let s = ip.toLowerCase().split('%')[0]!
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const n = v4(dotted[1]!)
    s = `${s.slice(0, -dotted[1]!.length)}${(n >>> 16).toString(16)}:${(n & 0xFFFF).toString(16)}`
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, undefined]
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t]
  return groups.map(g => parseInt(g, 16))
}

/**
 * True only for a globally routable unicast address. IPv6: inside 2000::/3, minus documentation, 6to4 and Teredo;
 * IPv4-mapped / NAT64 addresses are judged by the IPv4 inside. Anything unparsable is not public.
 */
export function isPublicIp(ip: string): boolean {
  const kind = isIP(ip.split('%')[0]!)
  if (kind === 4) return v4Public(ip)
  if (kind !== 6) return false
  const g = v6Groups(ip)
  const embedded = () => `${g[6]! >> 8}.${g[6]! & 0xFF}.${g[7]! >> 8}.${g[7]! & 0xFF}`
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xFFFF) return v4Public(embedded()) // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xFF9B && g.slice(2, 6).every(x => x === 0)) return v4Public(embedded()) // 64:ff9b::/96
  if ((g[0]! & 0xE000) !== 0x2000) return false // not 2000::/3: loopback, ULA fc00::/7, link-local, multicast, ...
  if (g[0] === 0x2001 && g[1] === 0x0DB8) return false // documentation
  if (g[0] === 0x2002) return false // 6to4: tunnels to an arbitrary IPv4
  if (g[0] === 0x2001 && g[1] === 0) return false // Teredo
  return true
}
