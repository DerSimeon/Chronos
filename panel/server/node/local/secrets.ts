import { randomUUID } from 'node:crypto'
import { access, chmod, constants, lstat, mkdir, open, readdir, rename, rm, writeFile as fsWriteFile } from 'node:fs/promises'
import path from 'node:path'
import type { RenderedSecret } from '../driver'
import { SECRETS_OVERRIDE, stackDir } from './compose'

/**
 * Rendered secret files live in RAM: CHRONOS_SECRETS_DIR is the panel's view of a tmpfs volume,
 * CHRONOS_SECRETS_HOST_DIR the same tmpfs as the Docker host sees it (bind sources resolve on the host).
 */
export function secretsConfigured() {
  return !!process.env.CHRONOS_SECRETS_DIR && !!process.env.CHRONOS_SECRETS_HOST_DIR
}
const panelDir = (slug: string) => path.join(path.resolve(process.env.CHRONOS_SECRETS_DIR!), slug)
/** Host path of a stack's rendered files (posix: it is a path on the Docker host). */
export const secretsHostDir = (slug: string) => `${process.env.CHRONOS_SECRETS_HOST_DIR!.replace(/\/+$/, '')}/${slug}`

/** Whether `p` is free or a directory the panel can manage. Docker creates missing bind sources as root (start after a reboot). */
async function usableDir(p: string) {
  const s = await lstat(p).catch(() => null)
  if (!s) return true
  if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) return false
  return access(p, constants.R_OK | constants.W_OK | constants.X_OK).then(() => true, () => false)
}

/**
 * Removes `p`. What another user owns can't be emptied, but it can be renamed within the panel's own directory:
 * then it stays there under a name no slug or rendered file has (dot), in RAM, until the next reboot.
 */
async function discard(p: string) {
  try {
    await rm(p, { recursive: true, force: true })
  } catch (e) {
    if (!['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
    await rename(p, path.join(path.dirname(p), `.stale-${randomUUID()}`))
  }
}

/**
 * Writes each file into the RAM dir, then the compose override that mounts them. Files are rewritten in
 * place (same inode), so a container that keeps its bind mount sees the new content after a restart.
 * Files of this stack that are not in `files` any more are removed.
 */
export async function writeSecretFiles(slug: string, files: RenderedSecret[], override: string) {
  // Secret env alone needs no RAM dir (and may run without one configured).
  if (files.length || secretsConfigured()) {
    const dir = panelDir(slug)
    if (!await usableDir(dir)) await discard(dir)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    for (const f of files) {
      const p = path.join(dir, f.name)
      if ('content' in f) {
        // Docker may have created a missing bind source as an empty directory (start after a reboot): replace it.
        if ((await lstat(p).catch(() => null))?.isDirectory()) await discard(p)
        await writeInPlace(p, f.content, f.writable)
        continue
      }
      // Folder copy: the app writes temp files and renames inside it, so it is writable for any uid. Kept as the
      // same directory (cleared, then refilled) so a container that keeps its bind mount sees the new files.
      if (!await usableDir(p)) await discard(p)
      await mkdir(p, { recursive: true })
      await chmod(p, 0o777)
      for (const name of await readdir(p)) await rm(path.join(p, name), { recursive: true, force: true })
      for (const c of f.files) await writeInPlace(path.join(p, path.basename(c.name)), c.content, true)
    }
    const keep = new Set(files.map(f => f.name))
    for (const name of await readdir(dir)) if (!keep.has(name)) await discard(path.join(dir, name))
  }
  await fsWriteFile(path.join(stackDir(slug), SECRETS_OVERRIDE), override, 'utf8')
}

/** Readable (or writable) by any uid in the container: the image decides which user reads its config. */
async function writeInPlace(p: string, content: string, writable: boolean) {
  const h = await open(p, 'w', writable ? 0o666 : 0o644)
  try {
    await h.chmod(writable ? 0o666 : 0o644)
    await h.writeFile(content, 'utf8')
  } finally {
    await h.close()
  }
}

/** Removes the rendered files and the override (stack down / deleted / no secret files). */
export async function clearSecretFiles(slug: string) {
  await rm(path.join(stackDir(slug), SECRETS_OVERRIDE), { force: true })
  if (secretsConfigured()) await discard(panelDir(slug))
}
