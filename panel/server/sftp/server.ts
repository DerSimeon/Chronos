import ssh2 from 'ssh2'
import type { Attributes, Connection, FileEntry as SftpName, SFTPWrapper } from 'ssh2'
import { PathDenied, type FileArea, type FileEntry, type FileHandle } from '../node/driver'

const { Server, utils } = ssh2
const { OPEN_MODE, STATUS_CODE } = utils.sftp
// Same cap as the web upload.
const MAX_BYTES = 2 * 1024 ** 3
const MAX_AUTH_TRIES = 3

const limiter = createLoginLimiter()

/** Host key: generated once, stored sealed on the local node row, so fingerprints survive restarts. */
async function hostKey() {
  const db = usePrisma()
  // upsert, not find: plugins run concurrently, so bootstrap may not have created the row yet
  const node = await db.node.upsert({ where: { id: 'local' }, create: { id: 'local', name: 'local' }, update: {} })
  if (node.sftpHostKey) return unseal(node.sftpHostKey)
  const key = utils.generateKeyPairSync('ed25519').private
  await db.node.update({ where: { id: 'local' }, data: { sftpHostKey: seal(key) } })
  return key
}

/** Starts the SFTP server on host:port. Returns a stop function. */
export async function startSftp(host: string, port: number) {
  const server = new Server({ hostKeys: [await hostKey()], ident: 'Chronos' }, (conn, info) => onConnection(conn, info.ip))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })
  server.on('error', (e: Error) => console.error('[chronos] sftp:', e.message))
  return () => new Promise<void>(resolve => server.close(() => resolve()))
}

function onConnection(conn: Connection, ip: string) {
  let session: SftpSession | null = null
  let tries = 0
  conn.on('error', () => {}) // client resets; nothing to do

  conn.on('authentication', async (ctx) => {
    if (ctx.method !== 'password') return ctx.reject(['password'])
    if (await limiter.blocked(`sftp:${ip}`) || ++tries > MAX_AUTH_TRIES) {
      ctx.reject()
      return conn.end()
    }
    const s = await sftpLogin(ctx.username, ctx.password).catch(() => null)
    if (!s) {
      await limiter.fail(`sftp:${ip}`)
      await audit(null, { action: 'auth.login', result: 'denied', ip, actor: { type: 'anonymous', name: ctx.username }, detail: { method: 'sftp' } })
      return ctx.reject(['password'])
    }
    session = s
    await audit(null, { action: 'auth.login', ip, actor: s.actor, resourceType: 'stack', resourceId: s.stack.id, detail: { method: 'sftp', access: s.access } })
    ctx.accept()
  })

  conn.on('ready', () => {
    conn.on('session', (accept) => {
      const ch = accept()
      // SFTP only: no shell, exec, env, pty or forwarding (those requests go unanswered = refused).
      ch.on('sftp', acceptSftp => serveSftp(acceptSftp(), session!, ip))
    })
  })
}

function attrs(e: FileEntry): Attributes {
  const t = Math.floor(Date.parse(e.modifiedAt) / 1000)
  const mode = e.type === 'dir' ? 0o40755 : e.type === 'symlink' ? 0o120777 : 0o100644
  return { mode, uid: 1000, gid: 1000, size: e.size, atime: t, mtime: t }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** `ls -l` style line; some clients (FileZilla) parse it instead of attrs. */
function longname(e: FileEntry) {
  const d = new Date(e.modifiedAt)
  const perms = e.type === 'dir' ? 'drwxr-xr-x' : e.type === 'symlink' ? 'lrwxrwxrwx' : '-rw-r--r--'
  const when = `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  return `${perms} 1 chronos chronos ${String(e.size).padStart(10)} ${when} ${e.name}`
}

function serveSftp(sftp: SFTPWrapper, s: SftpSession, ip: string) {
  const files = useNode(s.stack.nodeId).files
  const slug = s.stack.slug
  const handles = new Map<number, { kind: 'file', h: FileHandle, rel: string, area: FileArea, write: boolean } | { kind: 'dir', entries: FileEntry[] | null }>()
  let nextHandle = 1
  const newHandle = (v: typeof handles extends Map<number, infer V> ? V : never) => {
    const id = nextHandle++
    handles.set(id, v)
    const b = Buffer.alloc(4)
    b.writeUInt32BE(id)
    return b
  }
  const getHandle = (b: Buffer) => (b.length === 4 ? handles.get(b.readUInt32BE()) : undefined)
  const log = (action: string, detail: Record<string, unknown>, area: FileArea = 'volumes') =>
    audit(null, { action, ip, actor: s.actor, resourceType: 'stack', resourceId: s.stack.id, detail: { ...detail, ...(area === 'staged' ? { area } : {}), via: 'sftp' } })
  const target = (p: string) => sftpTarget(p, s.stack.staging)
  /** Like target, but the virtual /.staged directory itself is not a file op target: refused. */
  const real = (p: string) => {
    const t = target(p)
    if (t === 'staged-root') throw Object.assign(new Error(), { code: 'EPERM' })
    return t
  }
  const ROOT_ATTRS: Attributes = { mode: 0o40755, uid: 1000, gid: 1000, size: 0, atime: 0, mtime: 0 }

  /** Runs one request; errors become SFTP status codes, path escapes are audited like the web's. */
  const run = (id: number, op: string, paths: string[], fn: () => Promise<void>, needsWrite = false) => {
    if (needsWrite && s.access !== 'write') return sftp.status(id, STATUS_CODE.PERMISSION_DENIED, 'Read-only access')
    fn().catch(async (e: NodeJS.ErrnoException) => {
      if (e instanceof PathDenied) {
        await log('files.denied', { op, paths }).catch(() => {})
        return sftp.status(id, STATUS_CODE.PERMISSION_DENIED, 'Path is outside the stack\'s files')
      }
      const code = e.code === 'ENOENT'
        ? STATUS_CODE.NO_SUCH_FILE
        : e.code === 'EACCES' || e.code === 'EPERM'
          ? STATUS_CODE.PERMISSION_DENIED
          : STATUS_CODE.FAILURE
      sftp.status(id, code, e.code === 'EEXIST' ? 'Already exists' : e.code === 'ENOTEMPTY' ? 'Directory not empty' : e.code === 'EFBIG' ? 'File too large' : (e.code ?? 'Failed'))
    })
  }

  sftp.on('REALPATH', (id, p) => {
    const abs = `/${toRel(p)}`
    sftp.name(id, [{ filename: abs, longname: abs, attrs: {} as Attributes }])
  })

  const statReq = (id: number, p: string) => run(id, 'stat', [p], async () => {
    const t = target(p)
    // The two roots (volumes/ itself, the virtual /.staged) have no parent to stat them in. Clients stat a folder
    // before changing into it, so `cd ..` up to / needs this.
    if (t === 'staged-root' || (t.area === 'volumes' && t.rel === '')) return void sftp.attrs(id, ROOT_ATTRS)
    sftp.attrs(id, attrs(await files.stat(slug, t.rel, t.area)))
  })
  sftp.on('STAT', statReq)
  sftp.on('LSTAT', statReq)

  sftp.on('OPENDIR', (id, p) => run(id, 'list', [p], async () => {
    const t = target(p)
    const area = t === 'staged-root' ? 'staged' : t.area
    let entries = await files.list(slug, t === 'staged-root' ? '' : t.rel, area).catch((e: NodeJS.ErrnoException) => {
      // Nothing staged yet: the staged directory does not exist, so list it as empty.
      if (t === 'staged-root' && e.code === 'ENOENT') return [] as FileEntry[]
      throw e
    })
    if (t !== 'staged-root' && t.area === 'volumes' && t.rel === '') {
      // The reserved name is hidden from SFTP either way; the virtual entry shows only with staging on.
      entries = entries.filter(e => e.name !== '.staged')
      if (s.stack.staging) entries.push({ name: '.staged', type: 'dir', size: 0, modifiedAt: new Date().toISOString() })
    }
    sftp.handle(id, newHandle({ kind: 'dir', entries }))
  }))

  sftp.on('READDIR', (id, hb) => {
    const h = getHandle(hb)
    if (h?.kind !== 'dir') return sftp.status(id, STATUS_CODE.FAILURE, 'Bad handle')
    if (!h.entries) return sftp.status(id, STATUS_CODE.EOF)
    const names: SftpName[] = h.entries.map(e => ({ filename: e.name, longname: longname(e), attrs: attrs(e) }))
    h.entries = null
    sftp.name(id, names)
  })

  sftp.on('OPEN', (id, p, flags) => {
    const write = (flags & OPEN_MODE.WRITE) !== 0
    if (write && (flags & OPEN_MODE.READ)) return sftp.status(id, STATUS_CODE.OP_UNSUPPORTED, 'Open for read or for write, not both')
    // ponytail: writes always start a new file (no append or resume); add when a client needs it.
    run(id, write ? 'write' : 'read', [p], async () => {
      const { area, rel } = real(p)
      const h = await files.open(slug, rel, write ? 'w' : 'r', MAX_BYTES, area)
      sftp.handle(id, newHandle({ kind: 'file', h, rel, area, write }))
    }, write)
  })

  sftp.on('READ', (id, hb, offset, len) => {
    const h = getHandle(hb)
    if (h?.kind !== 'file') return sftp.status(id, STATUS_CODE.FAILURE, 'Bad handle')
    run(id, 'read', [h.rel], async () => {
      const data = await h.h.read(offset, len)
      if (data.length) sftp.data(id, data)
      else sftp.status(id, STATUS_CODE.EOF)
    })
  })

  sftp.on('WRITE', (id, hb, offset, data) => {
    const h = getHandle(hb)
    if (h?.kind !== 'file' || !h.write) return sftp.status(id, STATUS_CODE.FAILURE, 'Bad handle')
    run(id, 'write', [h.rel], async () => {
      await h.h.write(offset, data)
      sftp.status(id, STATUS_CODE.OK)
    })
  })

  sftp.on('FSTAT', (id, hb) => {
    const h = getHandle(hb)
    if (h?.kind !== 'file') return sftp.status(id, STATUS_CODE.FAILURE, 'Bad handle')
    run(id, 'stat', [h.rel], async () => {
      sftp.attrs(id, attrs(await files.stat(slug, h.rel, h.area)))
    })
  })

  sftp.on('CLOSE', (id, hb) => {
    const h = getHandle(hb)
    if (!h) return sftp.status(id, STATUS_CODE.FAILURE, 'Bad handle')
    handles.delete(hb.readUInt32BE())
    if (h.kind === 'dir') return sftp.status(id, STATUS_CODE.OK)
    run(id, 'write', [h.rel], async () => {
      const bytes = await h.h.close()
      if (h.write) await log('files.write', { path: h.rel, bytes }, h.area)
      sftp.status(id, STATUS_CODE.OK)
    })
  })

  sftp.on('MKDIR', (id, p) => run(id, 'mkdir', [p], async () => {
    const { area, rel } = real(p)
    await files.mkdir(slug, rel, area)
    await log('files.mkdir', { path: rel }, area)
    sftp.status(id, STATUS_CODE.OK)
  }, true))

  sftp.on('RENAME', (id, from, to) => run(id, 'move', [from, to], async () => {
    const a = real(from)
    const b = real(to)
    if (a.area !== b.area) return void sftp.status(id, STATUS_CODE.FAILURE, 'Cannot move between live and staged files')
    await files.move(slug, a.rel, b.rel, a.area)
    await log('files.move', { from: a.rel, to: b.rel }, a.area)
    sftp.status(id, STATUS_CODE.OK)
  }, true))

  const removeReq = (dir: boolean) => (id: number, p: string) => run(id, 'delete', [p], async () => {
    const { area, rel } = real(p)
    const st = await files.stat(slug, rel, area)
    if (dir !== (st.type === 'dir')) throw Object.assign(new Error(), { code: dir ? 'ENOTDIR' : 'EISDIR' })
    // RMDIR removes empty dirs only; the driver's remove is recursive.
    if (dir && (await files.list(slug, rel, area)).length) throw Object.assign(new Error(), { code: 'ENOTEMPTY' })
    await files.remove(slug, rel, area)
    await log('files.delete', { path: rel }, area)
    sftp.status(id, STATUS_CODE.OK)
  }, true)
  sftp.on('REMOVE', removeReq(false))
  sftp.on('RMDIR', removeReq(true))

  // Clients set times/modes after uploads; ownership and modes stay the panel's, so accept and ignore.
  sftp.on('SETSTAT', id => sftp.status(id, s.access === 'write' ? STATUS_CODE.OK : STATUS_CODE.PERMISSION_DENIED))
  sftp.on('FSETSTAT', id => sftp.status(id, s.access === 'write' ? STATUS_CODE.OK : STATUS_CODE.PERMISSION_DENIED))
  sftp.on('READLINK', id => sftp.status(id, STATUS_CODE.OP_UNSUPPORTED))
  sftp.on('SYMLINK', id => sftp.status(id, STATUS_CODE.OP_UNSUPPORTED))

  // Disconnect mid-upload: drop the temp files, keep the old file.
  sftp.on('close', () => {
    for (const h of handles.values()) if (h.kind === 'file') h.h.close(!h.write).catch(() => {})
    handles.clear()
  })
}
