import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import type { BackupResult } from '../node/driver'
import * as z from 'zod'

export const BACKUP_KINDS = ['files', 'pg'] as const
export type BackupKind = typeof BACKUP_KINDS[number]

export const retentionSchema = z.object({
  keepLast: z.number().int().min(1).max(1000).optional(),
  keepDays: z.number().min(0.01).max(3650).optional()
})

export type BackupStack = Parameters<typeof composeProject>[0] & { id: string, nodeId: string, compose: string, templateSlug: string | null, primaryService: string | null, backupPolicy: unknown }

/** The stack's backup limits and filter; a stored value that no longer parses counts as none (no limits, no filter). */
export function policyOf(stack: { backupPolicy: unknown }): BackupPolicy {
  const r = backupPolicySchema.safeParse(stack.backupPolicy ?? {})
  return r.success ? r.data : backupPolicySchema.parse({})
}

/** Why the stack may not get another backup of `kind` now (its limit), or null. */
export async function backupLimitRefusal(stack: { id: string, backupPolicy: unknown }, kind: BackupKind) {
  return limitRefusal(await usePrisma().backup.findMany({ where: { stackId: stack.id, kind } }), policyOf(stack), kind)
}

const EMPTY_SPEC = { files: { exclude: [] as string[], before: [] as string[], after: [] as string[], waitFor: undefined as string | undefined }, pg: undefined }

/** The stack's template backup spec; raw and ejected stacks back up all of volumes/ and have no pg target. */
export async function backupSpec(stack: { templateSlug: string | null }) {
  return (stack.templateSlug ? (await getTemplate(stack.templateSlug))?.backup : undefined) ?? EMPTY_SPEC
}

/** pg target with user/db resolved from the stack's variables, or null when the stack has none. */
export async function pgTarget(stack: BackupStack) {
  const pg = (await backupSpec(stack)).pg
  if (!pg) return null
  const vars = composeProject(stack).vars
  const user = vars[pg.userVar]
  const db = vars[pg.dbVar]
  return user && db ? { service: pg.service, user, db } : null
}

export async function supportsKind(stack: BackupStack, kind: BackupKind) {
  return kind === 'files' || !!(await pgTarget(stack))
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

/** Sends console commands, optionally waiting (max waitMs) for a log line that says they took effect. False = not all were sent. */
export async function consoleHooks(stack: BackupStack, commands: string[], waitFor: string | undefined, log: (s: string) => void, waitMs = 60_000) {
  const service = stack.primaryService
  if (!service || !commands.length) return true
  const node = useNode(stack.nodeId)
  let stop = () => {}
  const seen = waitFor
    ? new Promise<boolean>((resolve) => {
        const re = new RegExp(waitFor)
        // --since: `logs --follow` takes a moment to attach; the save line can come before that.
        const since = new Date()
        const timer = setTimeout(() => resolve(false), waitMs)
        stop = node.composeLogs(composeProject(stack), service, { tail: 0, follow: true, since }, (l) => {
          if (re.test(l)) {
            clearTimeout(timer)
            resolve(true)
          }
        }, () => {})
      })
    : null
  try {
    for (const c of commands) {
      log(`[${service}] > ${c}\n`)
      await node.sendInput(stack.slug, service, c)
    }
    if (seen) log((await seen) ? `saw "${waitFor}"\n` : `did not see "${waitFor}" within ${waitMs / 1000} s, continuing\n`)
    return true
  } catch (e) {
    // Server not running (or no console): nothing to flush, the files are at rest.
    log(`console hooks skipped: ${(e as Error).message}\n`)
    return false
  } finally {
    stop()
  }
}

/**
 * Job work that writes one backup and its row. Refuses when the stack's limit says so; afterwards prunes the
 * schedule's older backups (its retention) and the stack's oldest ones beyond the limit (delete_oldest).
 */
export function backupWork(stack: BackupStack, kind: BackupKind, o: { scheduleId?: string, retention?: Retention, offsite?: boolean } = {}): JobWork {
  return async (log, runId) => {
    const db = usePrisma()
    const node = useNode(stack.nodeId)
    const spec = await backupSpec(stack)
    const policy = policyOf(stack)
    const refusal = await backupLimitRefusal(stack, kind)
    if (refusal) throw new Error(refusal)
    const ext = kind === 'files' ? 'tar.gz' : 'pg.tar'
    const id = randomUUID()
    // The id suffix keeps two backups in the same second apart.
    const row = await db.backup.create({ data: { id, stackId: stack.id, scheduleId: o.scheduleId, jobRunId: runId, kind, path: `${stack.slug}/${stamp()}-${kind}-${id.slice(0, 8)}.${ext}` } })
    try {
      let r: BackupResult
      if (kind === 'files') {
        const { mode, paths } = policy.filter
        const include = mode === 'include' && paths.length ? paths : undefined
        const exclude = [...new Set([...spec.files.exclude, ...(mode === 'exclude' ? paths : [])])]
        await consoleHooks(stack, spec.files.before, spec.files.waitFor, log)
        try {
          log(`archiving ${include ? `only ${include.join(', ')} in ` : ''}volumes/${exclude.length ? ` (without ${exclude.join(', ')})` : ''}\n`)
          const f = await node.backups.files(stack.slug, row.path, exclude, log, include)
          await db.backup.update({ where: { id: row.id }, data: { exclude: f.exclude } })
          r = f
        } finally {
          await consoleHooks(stack, spec.files.after, undefined, log)
        }
      } else {
        const pg = await pgTarget(stack)
        if (!pg) throw new Error('This stack has no database to dump')
        log(`pg backup on ${pg.service}: roles and every database\n`)
        r = await node.backups.pgDump(stack.slug, pg.service, pg.user, pg.db, row.path, log)
      }
      await db.backup.update({ where: { id: row.id }, data: { status: 'ok', sizeBytes: r.sizeBytes, sha256: r.sha256 } })
      log(`saved ${row.path} (${r.sizeBytes} bytes, sha256 ${r.sha256.slice(0, 16)}…)\n`)
    } catch (e) {
      await db.backup.update({ where: { id: row.id }, data: { status: 'failed' } })
      await node.backups.remove(row.path).catch(() => {})
      throw e
    }
    // The local backup stands even if the upload fails; the run is marked failed so it shows.
    let code = 0
    if (o.offsite) {
      await pushOffsite(stack.nodeId, row, stack.slug, log).catch((e) => {
        log(`off-site: ${(e as Error).message}\n`)
        code = 1
      })
    }
    if (o.scheduleId && o.retention && (o.retention.keepLast || o.retention.keepDays)) {
      await prune(stack, toPrune(await db.backup.findMany({ where: { scheduleId: o.scheduleId } }), o.retention), { type: 'scheduler', id: o.scheduleId }, log)
    }
    const over = limitPrune(await db.backup.findMany({ where: { stackId: stack.id, kind } }), policy, kind)
    if (over.length) {
      log(`backup limit ${policy.limits[kind]} ${kind}: removing the oldest ${over.length}\n`)
      await prune(stack, over, { type: 'system', name: 'backup limit' }, log)
    }
    return code
  }
}

async function prune(stack: BackupStack, gone: { id: string, path: string, offsiteSnapshot: string | null }[], actor: { type: string, id?: string, name?: string }, log: (s: string) => void) {
  const db = usePrisma()
  for (const b of gone) {
    await useNode(stack.nodeId).backups.remove(b.path)
    await db.backup.delete({ where: { id: b.id } })
    log(`removed ${b.path}\n`)
  }
  await forgetOffsite(stack.nodeId, gone.map(b => b.offsiteSnapshot), log)
  if (gone.length) {
    await audit(null, { action: 'backup.prune', actor, resourceType: 'stack', resourceId: stack.id, detail: { removed: gone.map(b => b.id) } })
  }
}

/** Job work for a restore. Files: stop, swap volumes/, start again if it was running. pg: pg_restore into the running db (`database`: only that one). */
export function restoreWork(stack: BackupStack, backup: { path: string, kind: string, offsiteSnapshot: string | null, sha256: string | null, exclude: unknown }, database?: string): JobWork {
  return async (log) => {
    const node = useNode(stack.nodeId)
    if (!(await node.backups.exists(backup.path))) {
      const repo = backup.offsiteSnapshot ? await offsiteRepo() : null
      if (!repo) throw new Error('The backup file is gone and there is no off-site copy')
      log(`local file missing, downloading snapshot ${backup.offsiteSnapshot!.slice(0, 8)} from off-site\n`)
      await node.offsite.pull(repo, backup.offsiteSnapshot!, backup.path, log)
    }
    // The archive must be the one Chronos wrote: restores trust its contents (a pg dump's owners, a files archive's paths).
    // pg restores rely on it (the dump's owners decide who runs what): no recorded checksum, no pg restore.
    if (backup.kind === 'pg' && !backup.sha256) throw new Error('This backup has no recorded checksum; restore it by hand')
    if (backup.sha256 && (await node.backups.sha256(backup.path)) !== backup.sha256) {
      throw new Error('The backup file does not match the checksum recorded when it was made; not restoring it')
    }
    if (backup.kind === 'pg') {
      const pg = await pgTarget(stack)
      if (!pg) throw new Error('This stack has no database to restore into')
      log(`pg restore on ${pg.service}\n`)
      await node.backups.pgRestore(stack.slug, pg.service, pg.user, pg.db, backup.path, log, database)
      return 0
    }
    const project = composeProject(stack)
    const wasRunning = (await node.projectContainers()).some(c => c.project === `chr-${stack.slug}` && c.state === 'running')
    if (wasRunning) {
      log('$ docker compose stop\n')
      const r = await node.compose(project, ['stop'], log)
      if (r.exitCode !== 0) return r.exitCode
    }
    log(`restoring ${backup.path}\n`)
    // What the backup left out is carried over from the live data; backups from before 1.27 recorded nothing: the template's list.
    const keep = Array.isArray(backup.exclude) ? backup.exclude.filter((e): e is string => typeof e === 'string') : (await backupSpec(stack)).files.exclude
    await node.backups.restoreFiles(stack.slug, backup.path, keep, log)
    if (!wasRunning) return 0
    await prepareBinds(stack) // the archive may hold links where bind sources go
    await renderSecretFiles(stack, log) // the restored files may reference other secrets
    log('$ docker compose start\n')
    return (await node.compose(project, ['start'], log)).exitCode
  }
}

/** A backup of this stack from the :bid param, else 404. */
export async function loadBackup(event: H3Event, stackId: string) {
  const bid = getRouterParam(event, 'bid')!
  const b = z.uuid().safeParse(bid).success ? await usePrisma().backup.findFirst({ where: { id: bid, stackId } }) : null
  if (!b) throw createError({ statusCode: 404, statusMessage: 'Backup not found', data: { code: 'not_found' } })
  return b
}
