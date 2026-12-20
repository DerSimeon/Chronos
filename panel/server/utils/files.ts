import * as z from 'zod'
import type { H3Event } from 'h3'
import { PathDenied } from '../node/driver'

export const filePathSchema = z.string().max(4096)

const FS_ERRORS: Record<string, [number, string, string]> = {
  ENOENT: [404, 'not_found', 'No such file or directory'],
  EEXIST: [409, 'exists', 'Already exists'],
  ENOTDIR: [400, 'not_a_directory', 'Not a directory'],
  EISDIR: [400, 'is_a_directory', 'Is a directory'],
  ENOTEMPTY: [409, 'not_empty', 'Directory not empty'],
  EACCES: [403, 'permission_denied', 'The panel (uid 1000) may not access this file; it belongs to another container user'],
  EPERM: [403, 'permission_denied', 'The panel (uid 1000) may not access this file; it belongs to another container user'],
  EFBIG: [413, 'too_large', 'File too large'],
  ENOSPC: [507, 'no_space', 'Not enough free disk space on the server']
}

/**
 * Runs a file operation, mapping fs errors to HTTP errors. Path escapes are audited as files.denied
 * (the request already passed the scope check, so this is a deliberate attempt or a hostile symlink).
 */
export async function fileOp<T>(event: H3Event, stackId: string, op: string, paths: string[], fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof PathDenied) {
      await audit(event, { action: 'files.denied', result: 'denied', resourceType: 'stack', resourceId: stackId, detail: { op, paths } })
      throw createError({ statusCode: 403, statusMessage: 'Path is outside the stack\'s files', data: { code: 'path_denied' } })
    }
    const mapped = FS_ERRORS[(e as NodeJS.ErrnoException).code ?? '']
    if (mapped) throw createError({ statusCode: mapped[0], statusMessage: mapped[2], data: { code: mapped[1] } })
    throw e
  }
}
