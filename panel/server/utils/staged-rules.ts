/** One entry of the staged tree, path relative to staged/ with `/` separators. */
export interface StagedEntry { path: string, type: 'file' | 'dir' | 'symlink', size: number }

/** What applying the staged tree does to volumes/. Any conflict means: apply nothing. */
export interface StagedPlan { replace: { path: string, size: number }[], remove: string[], conflicts: string[] }

const MARKER = '.del'

/** In-flight upload temp from the file driver (`.<name>.chronos-<pid>-<ms>`); never applied. */
export function isUploadTemp(name: string): boolean {
  return /^\..+\.chronos-\d+-\d+$/.test(name)
}

/**
 * Staged files replace their target; an empty `<path>.del` deletes the regular file `<path>`.
 * Folders only carry files, symlinks are refused, and staging both `X` and `X.del` is a conflict.
 */
export function planStaged(entries: StagedEntry[]): StagedPlan {
  const plan: StagedPlan = { replace: [], remove: [], conflicts: [] }
  const files = entries.filter(e => !isUploadTemp(e.path.slice(e.path.lastIndexOf('/') + 1)))
  const replaced = new Set(files.filter(e => e.type === 'file' && !e.path.endsWith(MARKER)).map(e => e.path))
  for (const e of files) {
    if (e.type === 'dir') continue
    if (e.type === 'symlink') {
      plan.conflicts.push(e.path)
    } else if (!e.path.endsWith(MARKER)) {
      plan.replace.push({ path: e.path, size: e.size })
    } else {
      const target = e.path.slice(0, -MARKER.length)
      // Only an empty marker deletes: a non-empty X.del is more likely a real file than a request to delete X.
      if (!target || target.endsWith('/') || e.size > 0) plan.conflicts.push(e.path)
      else if (replaced.has(target)) plan.conflicts.push(target)
      else plan.remove.push(target)
    }
  }
  // Both X and X.del: keep the conflict, drop X from replace so a caller can't half-apply it.
  plan.replace = plan.replace.filter(r => !plan.conflicts.includes(r.path))
  return plan
}
