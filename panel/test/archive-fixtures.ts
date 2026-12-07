import { deflateRawSync } from 'node:zlib'

/** Archive builders for tests: entries with exact names, hostile ones included. */
export interface E { name: string, data?: string, dir?: boolean, link?: boolean, stored?: boolean }

/** Minimal zip writer (no CRCs: the extractor does not check them). zip64 puts sizes and offsets in the extra field. */
export function zip(entries: E[], zip64 = false) {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let off = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const raw = Buffer.from(e.data ?? '')
    const method = e.stored || e.dir ? 0 : 8
    const data = method ? deflateRawSync(raw) : raw
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034B50, 0)
    lh.writeUInt16LE(0x800, 6)
    lh.writeUInt16LE(method, 8)
    lh.writeUInt32LE(data.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(name.length, 26)
    locals.push(lh, name, data)
    const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0)
    if (zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(raw.length), 4)
      extra.writeBigUInt64LE(BigInt(data.length), 12)
      extra.writeBigUInt64LE(BigInt(off), 20)
    }
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014B50, 0)
    ch.writeUInt16LE((3 << 8) | 20, 4)
    ch.writeUInt16LE(0x800, 8)
    ch.writeUInt16LE(method, 10)
    ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : data.length, 20)
    ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : raw.length, 24)
    ch.writeUInt16LE(name.length, 28)
    ch.writeUInt16LE(extra.length, 30)
    ch.writeUInt32LE(((e.link ? 0o120777 : e.dir ? 0o40755 : 0o100644) << 16) >>> 0, 38)
    ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : off, 42)
    centrals.push(ch, name, extra)
    off += lh.length + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const tail: Buffer[] = []
  if (zip64) {
    const z = Buffer.alloc(56)
    z.writeUInt32LE(0x06064B50, 0)
    z.writeBigUInt64LE(44n, 4)
    z.writeBigUInt64LE(BigInt(entries.length), 24)
    z.writeBigUInt64LE(BigInt(entries.length), 32)
    z.writeBigUInt64LE(BigInt(cd.length), 40)
    z.writeBigUInt64LE(BigInt(off), 48)
    const loc = Buffer.alloc(20)
    loc.writeUInt32LE(0x07064B50, 0)
    loc.writeBigUInt64LE(BigInt(off + cd.length), 8)
    tail.push(z, loc)
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054B50, 0)
  eocd.writeUInt16LE(zip64 ? 0xFFFF : entries.length, 8)
  eocd.writeUInt16LE(zip64 ? 0xFFFF : entries.length, 10)
  eocd.writeUInt32LE(zip64 ? 0xFFFFFFFF : cd.length, 12)
  eocd.writeUInt32LE(zip64 ? 0xFFFFFFFF : off, 16)
  return Buffer.concat([...locals, cd, ...tail, eocd])
}

/** Minimal ustar writer; names over 100 bytes go in a pax header. */
export function tar(entries: E[]) {
  const blocks: Buffer[] = []
  const header = (name: string, type: string, size: number) => {
    const h = Buffer.alloc(512)
    h.write(name.slice(0, 100), 0)
    h.write('0000644\0', 100)
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
    h.write('00000000000\0', 136)
    h.write(type, 156)
    h.write('ustar\0' + '00', 257)
    h.write('        ', 148)
    let sum = 0
    for (const b of h) sum += b
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    return h
  }
  const body = (b: Buffer) => [b, Buffer.alloc((512 - (b.length % 512)) % 512)]
  for (const e of entries) {
    if (Buffer.byteLength(e.name) > 100) {
      const rec = `path=${e.name}\n`
      let len = rec.length + 3
      while (`${len} ${rec}`.length !== len) len = `${len} ${rec}`.length
      const pax = Buffer.from(`${len} ${rec}`)
      blocks.push(header('PaxHeader', 'x', pax.length), ...body(pax))
    }
    const data = Buffer.from(e.data ?? '')
    blocks.push(header(e.name, e.dir ? '5' : e.link ? '2' : '0', e.dir || e.link ? 0 : data.length), ...(e.dir || e.link ? [] : body(data)))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}
