import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { BackupResult, ResticRepo } from '../driver'
import { abs, backupRoot, writeHashed } from './backups'

const RESTIC = process.env.CHRONOS_RESTIC_BIN || 'restic'
const SNAPSHOT_ID = /^[0-9a-f]{8,64}$/

/**
 * restic's environment: the repository settings plus what the binary needs to run. Never the panel's own
 * environment (DATABASE_URL, master key). Secrets live only here, in the child's env.
 */
function resticEnv(r: ResticRepo): NodeJS.ProcessEnv {
  const keep = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
  return {
    ...keep,
    HOME: backupRoot(),
    RESTIC_CACHE_DIR: path.join(backupRoot(), '.restic-cache'),
    RESTIC_REPOSITORY: r.repository,
    RESTIC_PASSWORD: r.password,
    AWS_ACCESS_KEY_ID: r.accessKeyId,
    AWS_SECRET_ACCESS_KEY: r.secretAccessKey,
    ...(r.region ? { AWS_DEFAULT_REGION: r.region } : {})
  }
}

/** Runs restic. stdout is collected unless `onStdout` takes it; stderr goes to the log. Resolves the exit code. */
function restic(r: ResticRepo, args: string[], log: (s: string) => void, io: { stdin?: Readable, onStdout?: (s: Readable) => Promise<unknown>, timeoutMs?: number } = {}) {
  const child = spawn(RESTIC, args, { env: resticEnv(r), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  if (!io.stdin) child.stdin.end()
  let stdout = ''
  let stderr = ''
  const consumed = io.onStdout
    ? io.onStdout(child.stdout)
    : new Promise<void>(resolve => child.stdout.on('data', (b: Buffer) => (stdout += b.toString())).on('end', resolve))
  child.stderr.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-8192)
    log(b.toString())
  })
  if (io.stdin) io.stdin.pipe(child.stdin)
  const timer = io.timeoutMs
    ? setTimeout(() => {
        stderr += `\ntimed out after ${io.timeoutMs! / 1000} s`
        child.kill()
      }, io.timeoutMs)
    : undefined
  const exit = new Promise<number>((resolve, reject) => {
    child.on('error', e => reject(Object.assign(new Error(`restic could not start (${(e as Error).message}); is it installed?`), { cause: e })))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code ?? 1)
    })
  })
  return Promise.all([exit, consumed]).then(([code]) => ({ code, stdout, stderr }))
}

/** Checks the repository; creates it when it doesn't exist yet. */
export async function offsiteInit(r: ResticRepo, log: (s: string) => void): Promise<'exists' | 'created'> {
  // init first: it creates a missing bucket and fails fast on an existing repo. Probing with `cat config`
  // instead retries a missing bucket for minutes.
  const init = await restic(r, ['init'], log, { timeoutMs: 60_000 })
  if (init.code === 0) return 'created'
  if (!/already (exists|initialized)/i.test(init.stderr)) throw new Error(init.stderr.trim().split('\n').pop() || `restic init exited with ${init.code}`)
  // It exists: check that the password opens it.
  const probe = await restic(r, ['cat', 'config', '--no-lock'], () => {}, { timeoutMs: 60_000 })
  if (probe.code !== 0) throw new Error(probe.stderr.trim().split('\n').pop() || `restic exited with ${probe.code}`)
  return 'exists'
}

/** `forget --prune` locks the repository alone: other stacks' uploads and prunes wait for it instead of failing. */
const RETRY_LOCK = ['--retry-lock', '10m']

/** Uploads one backup file as its own snapshot (stdin, so the snapshot holds only the file name). Returns the snapshot id. */
export async function offsitePush(r: ResticRepo, rel: string, tags: string[], log: (s: string) => void) {
  const file = abs(rel)
  await stat(file)
  const args = ['backup', ...RETRY_LOCK, '--json', '--quiet', '--host', 'chronos', '--stdin', '--stdin-filename', path.basename(rel), ...tags.flatMap(t => ['--tag', t])]
  const res = await restic(r, args, log, { stdin: createReadStream(file) })
  if (res.code !== 0) throw new Error(`restic backup exited with ${res.code}`)
  const summary = res.stdout.split('\n').map((l) => {
    try {
      return JSON.parse(l) as { message_type?: string, snapshot_id?: string }
    } catch {
      return null
    }
  }).find(m => m?.message_type === 'summary')
  if (!summary?.snapshot_id) throw new Error('restic did not report a snapshot id')
  return summary.snapshot_id
}

/** Downloads a snapshot's file back to <backup root>/<rel>, hashed like a fresh backup. */
export async function offsitePull(r: ResticRepo, snapshot: string, rel: string, log: (s: string) => void): Promise<BackupResult> {
  if (!SNAPSHOT_ID.test(snapshot)) throw new Error('Bad snapshot id')
  let result: BackupResult | undefined
  const res = await restic(r, ['dump', ...RETRY_LOCK, '--quiet', snapshot, `/${path.basename(rel)}`], log, {
    onStdout: async s => (result = await writeHashed(rel, s))
  })
  if (res.code !== 0 || !result) throw new Error(`restic dump exited with ${res.code}`)
  return result
}

/** Forgets snapshots and prunes the data only they referenced. */
export async function offsiteForget(r: ResticRepo, snapshots: string[], log: (s: string) => void) {
  const ids = snapshots.filter(s => SNAPSHOT_ID.test(s))
  if (!ids.length) return
  const res = await restic(r, ['forget', ...RETRY_LOCK, '--prune', '--quiet', ...ids], log)
  if (res.code !== 0) throw new Error(`restic forget exited with ${res.code}`)
}
