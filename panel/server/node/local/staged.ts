import { constants } from 'node:fs'
import { access, chmod, chown, copyFile, lstat, readdir, rename, rm, rmdir, statfs, unlink } from 'node:fs/promises'
import path from 'node:path'
import { PathDenied } from '../driver'
import { isUploadTemp, planStaged, type StagedEntry, type StagedPlan } from '../../utils/staged-rules'
import { type Dir, filesRoot, inParent, openDir, pathParts, STAGED_DIR, stagedRoot, tmpName } from './files'

const code = (e: unknown) => (e as NodeJS.ErrnoException).code
const exists = (p: string) => lstat(p).then(() => true, () => false)
const orMissing = <T>(p: Promise<T>) => p.catch((e) => {
  if (code(e) === 'ENOENT') return null
  throw e
})

/** Every entry of staged/ (upload temps skipped), each directory opened relative to its parent without following links. */
async function stagedEntries(slug: string): Promise<StagedEntry[]> {
  const root = stagedRoot(slug)
  if (!(await exists(root))) return []
  const out: StagedEntry[] = []
  const visit = async (dir: Dir, prefix: string) => {
    for (const name of await readdir(dir.self)) {
      if (isUploadTemp(name)) continue
      const rel = prefix + name
      const st = await orMissing(lstat(dir.at(name)))
      if (!st) continue
      if (st.isDirectory()) {
        out.push({ path: rel, type: 'dir', size: 0 })
        const sub = await openDir(dir.at(name), rel)
        try {
          await visit(sub, `${rel}/`)
        } finally {
          await sub.close()
        }
      } else if (st.isFile()) {
        out.push({ path: rel, type: 'file', size: st.size })
      } else {
        // Symlinks, and fifos/sockets/devices alike: never applied.
        out.push({ path: rel, type: 'symlink', size: 0 })
      }
    }
  }
  const dir = await openDir(root, '')
  try {
    await visit(dir, '')
  } finally {
    await dir.close()
  }
  return out
}

/** Why `rel` can't be replaced (or deleted, `del`) in volumes/, or null. Walks without creating anything. */
async function targetConflict(root: string, rel: string, del: boolean): Promise<string | null> {
  let parts: string[]
  try {
    parts = pathParts(rel)
  } catch {
    return `${rel}: invalid path`
  }
  if (parts[0] === STAGED_DIR) return `${rel}: reserved name`
  if (!(await exists(root))) {
    // No volumes/ yet: apply creates it inside the stack dir.
    if (del) return null
    return access(path.dirname(root), constants.W_OK).then(() => null, () => 'volumes: not writable')
  }
  const writable = (dir: Dir, at: string) => access(dir.self, constants.W_OK).then(() => null, () => `${at || '.'}: not writable`)
  let dir = await openDir(root, rel)
  let at = ''
  try {
    for (const [i, name] of parts.entries()) {
      const here = parts.slice(0, i + 1).join('/')
      const st = await orMissing(lstat(dir.at(name)))
      // Missing: apply creates the folders and the file in the deepest existing folder (nothing to delete for a marker).
      if (!st) return del ? null : await writable(dir, at)
      if (st.isSymbolicLink()) return `${here}: is a link in the live files`
      if (i === parts.length - 1) {
        if (st.isDirectory()) return del ? await writable(dir, at) : `${here}: is a folder in the live files`
        if (!st.isFile()) return `${here}: is not a regular file in the live files`
        return await writable(dir, at)
      }
      if (!st.isDirectory()) return `${here}: is a file in the live files`
      const next = await openDir(dir.at(name), rel)
      await dir.close()
      dir = next
      at = here
    }
    return null
  } finally {
    await dir.close()
  }
}

/** Plan for staged/ plus every problem with the live files; nothing is created or changed. */
export async function stagedCheck(slug: string): Promise<StagedPlan> {
  const plan = planStaged(await stagedEntries(slug))
  const root = filesRoot(slug)
  for (const { path: rel } of plan.replace) {
    const c = await targetConflict(root, rel, false)
    if (c) plan.conflicts.push(c)
  }
  for (const rel of plan.remove) {
    const c = await targetConflict(root, rel, true)
    if (c) plan.conflicts.push(c)
  }
  // Same filesystem: a rename needs no space. This guards the copy fallback (staged/ on another mount).
  const need = plan.replace.reduce((n, r) => n + r.size, 0)
  if (need) {
    const fs = await statfs(root).catch(() => statfs(path.dirname(root)))
    const free = fs.bavail * fs.bsize
    if (need > free) plan.conflicts.push(`not enough free space: ${need} bytes staged, ${free} free`)
  }
  return plan
}

function assertTarget(rel: string) {
  if (pathParts(rel)[0] === STAGED_DIR) throw new PathDenied(rel)
}

const notRegular = (rel: string) => Object.assign(new Error(`${rel}: not a regular file`), { code: 'EISDIR' })

/** Moves staged src/name onto dst/dstName; the new file takes the mode (and, if allowed, the owner) of the one it replaces. */
async function moveInto(rel: string, src: Dir, name: string, dst: Dir, dstName: string) {
  if (!(await lstat(src.at(name))).isFile()) throw notRegular(rel)
  const old = await orMissing(lstat(dst.at(dstName)))
  if (old && !old.isFile()) throw notRegular(rel)
  const keep = async (p: string) => {
    if (!old) return
    await chown(p, old.uid, old.gid).catch(() => {}) // best-effort: the panel may not own the container's files
    await chmod(p, old.mode & 0o7777)
  }
  try {
    await keep(src.at(name))
    await rename(src.at(name), dst.at(dstName))
    return
  } catch (e) {
    if (code(e) !== 'EXDEV') throw e
  }
  // staged/ and volumes/ on different filesystems: copy next to the target, then rename over it.
  const tmp = tmpName(dstName)
  try {
    await copyFile(src.at(name), dst.at(tmp), constants.COPYFILE_EXCL)
    await keep(dst.at(tmp))
    await rename(dst.at(tmp), dst.at(dstName))
  } catch (e) {
    await rm(dst.at(tmp), { force: true })
    throw e
  }
  await unlink(src.at(name))
}

/** Removes empty folders below staged/ (not staged/ itself). */
async function pruneEmpty(slug: string) {
  const root = stagedRoot(slug)
  if (!(await exists(root))) return
  const visit = async (dir: Dir, rel: string) => {
    for (const name of await readdir(dir.self)) {
      if (!(await orMissing(lstat(dir.at(name))))?.isDirectory()) continue
      const sub = await openDir(dir.at(name), rel + name)
      try {
        await visit(sub, `${rel}${name}/`)
      } finally {
        await sub.close()
      }
      await rmdir(dir.at(name)).catch(() => {}) // not empty (e.g. an upload arrived meanwhile): keep it
    }
  }
  const dir = await openDir(root, '')
  try {
    await visit(dir, '')
  } finally {
    await dir.close()
  }
}

/**
 * Applies a plan from stagedCheck: deletes first, then replaces. Touches only the plan's paths, so files staged
 * meanwhile stay for the next apply. Stops at the first error; what was applied stays applied, the rest staged.
 */
export async function stagedApply(slug: string, plan: StagedPlan, log: (s: string) => void) {
  for (const rel of plan.remove) {
    assertTarget(rel)
    await inParent(slug, rel, async (dir, name) => {
      const st = await orMissing(lstat(dir.at(name)))
      if (st?.isDirectory()) {
        // ponytail: rm recurses by path below here and never follows links it meets; the gap is a container swapping
        // a subfolder for a link mid-delete (same as files.remove).
        await rm(dir.at(name), { recursive: true })
      } else if (st && !st.isFile()) throw notRegular(rel)
      else if (st) await unlink(dir.at(name))
    }).catch((e) => {
      // A missing target (or a parent that is no folder, so no target) is already deleted.
      if (code(e) !== 'ENOENT' && code(e) !== 'ENOTDIR') throw e
    })
    await orMissing(inParent(slug, `${rel}.del`, (dir, name) => unlink(dir.at(name)), false, 'staged'))
    log(`delete ${rel}\n`)
  }
  for (const { path: rel } of plan.replace) {
    assertTarget(rel)
    await inParent(slug, rel, (src, name) => inParent(slug, rel, (dst, dstName) => moveInto(rel, src, name, dst, dstName), true), false, 'staged')
    log(`replace ${rel}\n`)
  }
  await pruneEmpty(slug).catch(() => {}) // cosmetic: the files are applied either way
}

/** Discards everything staged (discard, stack delete). staged/ holds only panel-written files. */
export async function stagedClear(slug: string) {
  await rm(stagedRoot(slug), { recursive: true, force: true })
}

/** Discards one staged entry: the file or folder at rel and its `.del` marker. ENOENT when neither is staged. */
export async function stagedRemove(slug: string, rel: string) {
  let found = false
  for (const p of [rel, `${rel}.del`]) {
    await inParent(slug, p, async (dir, name) => {
      const st = await orMissing(lstat(dir.at(name)))
      if (!st) return
      found = true
      // A link is removed itself, never followed (lstat); folders hold only panel-written files.
      if (st.isDirectory()) await rm(dir.at(name), { recursive: true })
      else await unlink(dir.at(name))
    }, false, 'staged').catch((e) => {
      // A parent that is missing or no folder: nothing staged there.
      if (code(e) !== 'ENOENT' && code(e) !== 'ENOTDIR') throw e
    })
  }
  if (!found) throw Object.assign(new Error(`${rel}: nothing staged`), { code: 'ENOENT' })
  await pruneEmpty(slug).catch(() => {}) // cosmetic
}
