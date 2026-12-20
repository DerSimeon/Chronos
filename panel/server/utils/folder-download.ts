import type { H3Event } from 'h3'
import type { FileArea } from '../node/driver'

/** Most content (uncompressed) one folder download may hold. */
export const FOLDER_MAX = 10 * 1024 ** 3
/** Nothing is sent before the archive is complete, and Cloudflare drops a request after 100 s without an answer. */
export const PACK_MS = 80_000
const HOOK_WAIT_MS = 30_000

/** Safe in a file name and inside the quotes of a shell line: folder names come from containers and users. */
export const folderFilename = (slug: string, path: string) => `${(path.split('/').filter(p => p && p !== '.').pop() ?? slug).replace(/[^\w.-]+/g, '_')}.tar.gz`

const gone = () => createError({ statusCode: 499, statusMessage: 'Client closed the request', data: { code: 'aborted' } })

/**
 * Answers with the folder as a tar.gz. It is packed into a temp file first and only then sent: the template's backup
 * hooks (Minecraft: save-off ... save-on) wrap the packing alone, so a slow client can't keep world saving off. Holds
 * the stack's job lock while packing (409 busy). The caller has checked server:files:read.
 */
export async function sendFolder(event: H3Event, stack: BackupStack & { staging: boolean }, { path, area }: { path: string, area: FileArea }, via?: string) {
  if (area === 'staged') assertStaging(stack)
  const node = useNode(stack.nodeId)
  const ctl = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    ctl.abort()
  }, PACK_MS)
  let file: Awaited<ReturnType<typeof node.files.pack>> | undefined
  let closed = false
  // Client gone (while packing or halfway through) or all sent: the stream holds the temp file's disk space.
  event.node.res.once('close', () => {
    closed = true
    ctl.abort()
    file?.stream.destroy()
  })
  const pack = async () => {
    // A bad path must not touch the running server.
    await node.files.list(stack.slug, path, area)
    const hooks = area === 'volumes' ? (await backupSpec(stack)).files : null
    const log = () => {}
    let paused = false
    try {
      if (hooks?.before.length) paused = await consoleHooks(stack, hooks.before, hooks.waitFor, log, HOOK_WAIT_MS)
      return file = await node.files.pack(stack.slug, path, area, FOLDER_MAX, ctl.signal)
    } finally {
      const resumed = !hooks || await consoleHooks(stack, hooks.after, undefined, log) || await consoleHooks(stack, hooks.after, undefined, log)
      if (paused && !resumed) {
        file?.stream.destroy()
        // eslint-disable-next-line no-unsafe-finally
        throw createError({ statusCode: 409, statusMessage: `Could not send "${hooks!.after.join(', ')}" to the server after packing; run it in the console`, data: { code: 'hook_failed' } })
      }
    }
  }
  try {
    file = await withStackLock(stack.id, () => fileOp(event, stack.id, 'download_folder', [path], pack))
  } catch (e) {
    if ((e as { data?: { code?: string } }).data?.code === 'too_large') throw createError({ statusCode: 413, statusMessage: `The folder holds more than ${FOLDER_MAX / 1024 ** 3} GiB; download a smaller one`, data: { code: 'too_large' } })
    if ((e as Error).name !== 'AbortError') throw e
    if (late) throw createError({ statusCode: 413, statusMessage: `Packing this folder takes longer than ${PACK_MS / 1000} s; download a smaller one`, data: { code: 'too_slow' } })
    throw gone()
  } finally {
    clearTimeout(timer)
  }
  const { stream, size, skipped } = file
  if (closed) {
    stream.destroy()
    throw gone()
  }
  await audit(event, { action: 'files.download_folder', resourceType: 'stack', resourceId: stack.id, detail: { path, bytes: size, ...(skipped ? { skipped } : {}), ...(area === 'staged' ? { area } : {}), ...(via ? { via } : {}) } }).catch((e) => {
    stream.destroy()
    throw e
  })
  setResponseHeaders(event, {
    'content-type': 'application/octet-stream',
    'content-length': size,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(folderFilename(stack.slug, path))}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox',
    'cache-control': 'no-store'
  })
  return sendStream(event, stream)
}
