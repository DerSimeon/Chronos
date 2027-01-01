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

interface BackupOptions {
  scheduleId?: string
  retention?: Retention
  offsite?: boolean
  /** Made during a restart: the stack is stopped (no console hooks), and an aborted one is thrown away. */
  restart?: AbortSignal
}

/**
 * Job work that writes one backup and its row. Refuses when the stack's limit says so; afterwards prunes the
 * schedule's older backups (its retention) and the stack's oldest ones beyond the limit (delete_oldest).
 */
export function backupWork(stack: BackupStack, kind: BackupKind, o: BackupOptions = {}): JobWork {
  return async (log, runId) => finishBackup(stack, await saveBackup(stack, kind, o, log, runId), o, log)
}

/** Writes one backup and its row to local disk. Throws when the limit refuses it or it fails. */
async function saveBackup(stack: BackupStack, kind: BackupKind, o: BackupOptions, log: (s: string) => void, runId: string) {
  o.restart?.throwIfAborted()
  const db = usePrisma()
  const node = useNode(stack.nodeId)
  const spec = await backupSpec(stack)
  const refusal = await backupLimitRefusal(stack, kind)
  if (refusal) throw new Error(refusal)
  const ext = kind === 'files' ? 'tar.gz' : 'pg.tar'
  const id = randomUUID()
  // The id suffix keeps two backups in the same second apart.
  const row = await db.backup.create({ data: { id, stackId: stack.id, scheduleId: o.scheduleId, jobRunId: runId, kind, restart: !!o.restart, path: `${stack.slug}/${stamp()}-${kind}-${id.slice(0, 8)}.${ext}` } })
  try {
    let r: BackupResult
    if (kind === 'files') {
      const { mode, paths } = policyOf(stack).filter
      const include = mode === 'include' && paths.length ? paths : undefined
      const exclude = [...new Set([...spec.files.exclude, ...(mode === 'exclude' ? paths : [])])]
      if (!o.restart) await consoleHooks(stack, spec.files.before, spec.files.waitFor, log)
      try {
        log(`archiving ${include ? `only ${include.join(', ')} in ` : ''}volumes/${exclude.length ? ` (without ${exclude.join(', ')})` : ''}\n`)
        const f = await node.backups.files(stack.slug, row.path, exclude, log, include)
        await db.backup.update({ where: { id: row.id }, data: { exclude: f.exclude } })
        r = f
      } finally {
        if (!o.restart) await consoleHooks(stack, spec.files.after, undefined, log)
      }
    } else {
      const pg = await pgTarget(stack)
      if (!pg) throw new Error('This stack has no database to dump')
      log(`pg backup on ${pg.service}: roles and every database\n`)
      r = await node.backups.pgDump(stack.slug, pg.service, pg.user, pg.db, row.path, log)
    }
    o.restart?.throwIfAborted()
    await db.backup.update({ where: { id: row.id }, data: { status: 'ok', sizeBytes: r.sizeBytes, sha256: r.sha256 } })
    log(`saved ${row.path} (${r.sizeBytes} bytes, sha256 ${r.sha256.slice(0, 16)}…)\n`)
  } catch (e) {
    await db.backup.update({ where: { id: row.id }, data: { status: 'failed' } })
    await node.backups.remove(row.path).catch(() => {})
    throw e
  }
  return row
}

/** What follows a saved backup: the off-site upload, then retention and limits. Returns the exit code. */
async function finishBackup(stack: BackupStack, row: { id: string, path: string, kind: string }, o: BackupOptions, log: (s: string) => void) {
  const db = usePrisma()
  const policy = policyOf(stack)
  const kind = row.kind as BackupKind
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
  await expireOffsite(stack, log)
  return code
}

/** Removes the local files. Rows go too, with their off-site copies, unless the copy is still inside offsiteDays. */
async function prune(stack: BackupStack, gone: (Parameters<typeof keepsOffsite>[0] & { id: string, path: string })[], actor: { type: string, id?: string, name?: string }, log: (s: string) => void) {
  const db = usePrisma()
  const policy = policyOf(stack)
  const kept = gone.filter(b => keepsOffsite(b, policy))
  const removed = gone.filter(b => !kept.includes(b))
  for (const b of gone) {
    await useNode(stack.nodeId).backups.remove(b.path)
    if (kept.includes(b)) await db.backup.update({ where: { id: b.id }, data: { offsiteOnly: true } })
    else await db.backup.delete({ where: { id: b.id } })
    log(`removed ${b.path}${kept.includes(b) ? ' here, its off-site copy stays' : ''}\n`)
  }
  await forgetOffsite(stack.nodeId, removed.map(b => b.offsiteSnapshot), log)
  if (gone.length) {
    await audit(null, { action: 'backup.prune', actor, resourceType: 'stack', resourceId: stack.id, detail: { removed: removed.map(b => b.id), ...(kept.length && { offsiteOnly: kept.map(b => b.id) }) } })
  }
}

/** Forgets off-site copies past offsiteDays. Their rows go when no local file is left; a failed forget is tried again next time. */
async function expireOffsite(stack: BackupStack, log: (s: string) => void) {
  const db = usePrisma()
  const old = offsiteExpired(await db.backup.findMany({ where: { stackId: stack.id } }), policyOf(stack))
  if (!old.length || !(await forgetOffsite(stack.nodeId, old.map(b => b.offsiteSnapshot), log))) return
  for (const b of old) {
    if (b.offsiteOnly) await db.backup.delete({ where: { id: b.id } })
    else await db.backup.update({ where: { id: b.id }, data: { offsiteSnapshot: null, offsiteAt: null } })
    log(`off-site copy of ${b.path} expired\n`)
  }
  await audit(null, { action: 'backup.prune', actor: { type: 'system', name: 'off-site retention' }, resourceType: 'stack', resourceId: stack.id, detail: { expired: old.map(b => b.id) } })
}

// ponytail: fixed ceiling. A hung tar or pg_dump can't be stopped from here, only left behind; raise it when a backup really takes longer.
export const RESTART_BACKUP_MAX_MS = 10 * 60_000

/** The stack's restart backup settings when this restart should make one, else null. */
export async function dueRestartBackup(stack: BackupStack, log: (s: string) => void) {
  const r = policyOf(stack).restart
  if (!r) return null
  const last = await usePrisma().backup.findFirst({ where: { stackId: stack.id, kind: 'files', restart: true, status: 'ok' }, orderBy: { createdAt: 'desc' } })
  if (restartBackupDue(last?.createdAt, r.minHours)) return r
  log(`no restart backup: the last one is less than ${r.minHours} h old\n`)
  return null
}

/**
 * The backup of a restart (see startWithStaged). `take` runs with the stack stopped: the database stack's pg dump
 * first, then the files, so a good files backup always means the whole set is good. `finish` queues upload and
 * pruning as their own jobs, for when the server runs again.
 */
export function restartBackup(stack: BackupStack, r: NonNullable<BackupPolicy['restart']>, log: (s: string) => void, runId: string) {
  const actor = { type: 'system', name: 'restart backup' }
  const saved: { stack: BackupStack, row: Awaited<ReturnType<typeof saveBackup>> }[] = []
  const save = async (restart: AbortSignal) => {
    if (r.pgStackId) {
      const pg = await usePrisma().stack.findUnique({ where: { id: r.pgStackId }, include: { vars: true } })
      if (!pg) throw new Error('The database stack in the backup settings is gone')
      if (!(await stackFree(pg.id, 10_000))) throw new Error(`The database stack ${pg.name} is busy with another operation`)
      const row = await withStackLock(pg.id, () => saveBackup(pg, 'pg', { restart }, log, runId))
      saved.push({ stack: pg, row })
      await audit(null, { action: 'backup.create', actor, resourceType: 'stack', resourceId: pg.id, detail: { kind: 'pg', backupId: row.id, restartOf: stack.id, runId } })
    }
    const row = await saveBackup(stack, 'files', { restart }, log, runId)
    saved.push({ stack, row })
    await audit(null, { action: 'backup.create', actor, resourceType: 'stack', resourceId: stack.id, detail: { kind: 'files', backupId: row.id, runId } })
  }
  return {
    async take() {
      const signal = AbortSignal.timeout(RESTART_BACKUP_MAX_MS)
      await Promise.race([save(signal), new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error(`The backup took longer than ${RESTART_BACKUP_MAX_MS / 60_000} minutes`))))])
    },
    finish() {
      for (const s of saved) {
        queueJob({ stackId: s.stack.id, action: 'backup_finish', actor }, l => finishBackup(s.stack, s.row, { offsite: r.offsite }, l))
      }
    }
  }
}

/**
 * Boot: backups that were running when the panel stopped never finish. If one belonged to a restart, its stack was
 * stopped for it: start it again (nothing staged was applied yet).
 */
export async function recoverBackups() {
  const db = usePrisma()
  const dead = await db.backup.findMany({ where: { status: 'running' } })
  await db.backup.updateMany({ where: { id: { in: dead.map(b => b.id) } }, data: { status: 'failed' } })
  const runs = await db.jobRun.findMany({ where: { id: { in: dead.flatMap(b => b.restart && b.jobRunId ? [b.jobRunId] : []) } }, include: { stack: { include: { vars: true } } } })
  for (const { stack } of runs) {
    if (!stack) continue
    queueJob({ stackId: stack.id, action: 'start', actor: { type: 'system', name: 'restart backup' } }, async (log) => {
      log('the panel stopped during a restart backup: starting the stack again\n')
      await prepareBinds(stack)
      await renderSecretFiles(stack, log)
      return (await useNode(stack.nodeId).compose(composeProject(stack), ['start'], log)).exitCode
    })
  }
}

/** Job work for a restore. Files: stop, swap volumes/, start again if it was running. pg: pg_restore into the running db (`database`: only that one). */
export function restoreWork(stack: BackupStack, backup: { id: string, path: string, kind: string, offsiteSnapshot: string | null, sha256: string | null, exclude: unknown }, database?: string): JobWork {
  return async (log) => {
    const node = useNode(stack.nodeId)
    if (!(await node.backups.exists(backup.path))) {
      const repo = backup.offsiteSnapshot ? await offsiteRepo() : null
      if (!repo) throw new Error('The backup file is gone and there is no off-site copy')
      log(`local file missing, downloading snapshot ${backup.offsiteSnapshot!.slice(0, 8)} from off-site\n`)
      await node.offsite.pull(repo, backup.offsiteSnapshot!, backup.path, log)
      await usePrisma().backup.update({ where: { id: backup.id }, data: { offsiteOnly: false } }) // a local backup again: counts towards the limit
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

/** 409 when the local file was pruned: a download has nothing to send. Restoring fetches the off-site copy. */
export function assertLocalFile(b: { offsiteOnly: boolean }) {
  if (b.offsiteOnly) throw createError({ statusCode: 409, statusMessage: 'Only the off-site copy of this backup is left: it can be restored, not downloaded', data: { code: 'offsite_only' } })
}

/** A backup of this stack from the :bid param, else 404. */
export async function loadBackup(event: H3Event, stackId: string) {
  const bid = getRouterParam(event, 'bid')!
  const b = z.uuid().safeParse(bid).success ? await usePrisma().backup.findFirst({ where: { id: bid, stackId } }) : null
  if (!b) throw createError({ statusCode: 404, statusMessage: 'Backup not found', data: { code: 'not_found' } })
  return b
}
