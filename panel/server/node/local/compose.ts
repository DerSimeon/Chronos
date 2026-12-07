import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BindDenied, PathDenied, type ComposeProject } from '../driver'
import { pathParts, walk } from './files'

const OUTPUT_LIMIT = 64 * 1024

export function dataRoot() {
  return path.resolve(process.env.CHRONOS_DATA_ROOT || '/srv/chronos/data')
}

export function stackDir(slug: string) {
  return path.join(dataRoot(), 'stacks', slug)
}

/**
 * The compose process gets the stack's variables plus only what the CLI needs to run.
 * Never the panel's own env: compose interpolates ${...} from it, so DATABASE_URL etc. would leak into containers.
 */
// Windows names (SystemRoot, ProgramFiles, ...) are only for dev on Docker Desktop; the CLI finds its plugins through ProgramFiles.
const PASS_THROUGH = ['PATH', 'DOCKER_HOST', 'HOME', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData', 'ProgramFiles']
function composeEnv(vars: Record<string, string>) {
  const env: Record<string, string> = { ...vars }
  // Case-insensitive: Windows spells it "Path", and process.env is not always the case-insensitive proxy.
  const wanted = new Set(PASS_THROUGH.map(k => k.toLowerCase()))
  for (const [k, v] of Object.entries(process.env)) if (v && wanted.has(k.toLowerCase())) env[k] = v
  return env
}

function baseArgs(slug: string, file: string) {
  return ['compose', '-p', `chr-${slug}`, '--project-directory', stackDir(slug), '-f', file]
}

/** compose.yml plus the panel's overrides (resources, secret file mounts) when they exist. */
function stackArgs(slug: string) {
  const extra = [OVERRIDE, SECRETS_OVERRIDE].map(f => path.join(stackDir(slug), f)).filter(f => existsSync(f))
  return [...baseArgs(slug, path.join(stackDir(slug), 'compose.yml')), ...extra.flatMap(f => ['-f', f])]
}
const OVERRIDE = 'chronos.override.yml'
/** Written by secrets.ts only, so a resources/compose save never drops the secret mounts. */
export const SECRETS_OVERRIDE = 'chronos.secrets.yml'

function run(args: string[], env: Record<string, string>, opts: { stdin?: string, onOutput?: (s: string) => void, timeoutMs?: number } = {}) {
  return new Promise<{ exitCode: number, output: string, stdout: string }>((resolve) => {
    const child = spawn('docker', args, { env, windowsHide: true })
    let output = ''
    let stdout = ''
    const collect = (buf: Buffer, isStdout: boolean) => {
      const s = buf.toString('utf8')
      output = (output + s).slice(-OUTPUT_LIMIT)
      if (isStdout) stdout += s
      opts.onOutput?.(s)
    }
    child.stdout.on('data', b => collect(b, true))
    child.stderr.on('data', b => collect(b, false))
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30 * 60_000)
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ exitCode: 127, output: `${output}\n${e.message}`, stdout })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code ?? 1, output, stdout })
    })
    child.stdin.end(opts.stdin ?? '')
  })
}

export async function composeConfig(p: ComposeProject, yaml: string) {
  const r = await run([...baseArgs(p.slug, '-'), 'config', '--format', 'json'], composeEnv(p.vars), { stdin: yaml, timeoutMs: 30_000 })
  if (r.exitCode !== 0) return { ok: false as const, error: r.output.trim() }
  try {
    return { ok: true as const, config: JSON.parse(r.stdout) as unknown }
  } catch {
    return { ok: false as const, error: 'could not parse docker compose config output' }
  }
}

export async function writeCompose(slug: string, yaml: string, override: string) {
  await mkdir(stackDir(slug), { recursive: true })
  await writeFile(path.join(stackDir(slug), 'compose.yml'), yaml, 'utf8')
  await writeFile(path.join(stackDir(slug), OVERRIDE), override, 'utf8')
}

export function compose(p: ComposeProject, args: string[], onOutput?: (s: string) => void) {
  return run([...stackArgs(p.slug), ...args], composeEnv(p.vars), { onOutput })
}

export function composeLogs(p: ComposeProject, service: string, opts: { tail: number, follow: boolean, since?: Date }, onLine: (l: string) => void, onEnd: () => void) {
  const args = [...stackArgs(p.slug), 'logs', '--no-color', '--no-log-prefix', '--timestamps', '--tail', String(opts.tail)]
  if (opts.follow) args.push('--follow')
  if (opts.since) args.push('--since', opts.since.toISOString())
  const child = spawn('docker', [...args, service], { env: composeEnv(p.vars), windowsHide: true })
  let rest = ''
  const onData = (b: Buffer) => {
    const lines = (rest + b.toString('utf8')).split('\n')
    rest = lines.pop() ?? ''
    for (const l of lines) onLine(l.replace(/\r$/, ''))
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  child.on('close', () => {
    if (rest) onLine(rest)
    onEnd()
  })
  child.on('error', () => onEnd())
  return () => {
    child.kill()
  }
}

export async function checkStorage() {
  const dir = path.join(dataRoot(), 'stacks')
  const probe = path.join(dir, `.write-test-${process.pid}`)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(probe, '')
    await rm(probe)
  } catch (e) {
    throw new Error(`[chronos] CHRONOS_DATA_ROOT ${dataRoot()} is not writable by uid ${process.getuid?.() ?? '?'}: ${(e as Error).message}. Fix: chown 1000:1000 the directory on the host.`, { cause: e })
  }
}

/**
 * Creates missing bind-mount sources as the panel user. Otherwise Docker creates them as root
 * and the panel can no longer manage files there. Paths outside the stack directory are ignored.
 * Walks from the stack dir one component at a time without following links (like the file manager): a symlink
 * anywhere on the way, or a non-directory before the last component, is PathDenied (message: the source relative
 * to the stack dir). The last component may be a directory or a regular file (file bind). No permission on the way
 * (EACCES/EPERM) is BindDenied (same message). Directories on the way need only search permission (O_PATH).
 * ponytail: check-then-mount; a container that is already running (another service with a nested bind) can swap a
 * component for a link between this check and Docker's mount. Callers check again with the stack stopped where they
 * can. Upgrade path: hand Docker a pre-opened path (mount by fd, /proc/self/fd/<n>) instead of the plain source.
 */
export async function ensureBindDirs(slug: string, sources: string[]) {
  const root = stackDir(slug)
  for (const src of sources) {
    const rel = path.relative(root, path.resolve(src))
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue
    const parts = pathParts(rel)
    const shown = parts.join('/')
    const name = parts.pop()
    if (!name) continue // the stack dir itself
    try {
      const dir = await walk(root, parts, shown, true, true)
      try {
        await mkdir(dir.at(name)).catch((e) => {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        })
        const st = await lstat(dir.at(name))
        if (!st.isDirectory() && !st.isFile()) throw new PathDenied(shown)
      } finally {
        await dir.close()
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOTDIR') throw new PathDenied(shown)
      if (code === 'EACCES' || code === 'EPERM') throw new BindDenied(shown)
      throw e
    }
  }
}

/** Plain rm first; files written by containers as other uids (postgres, root) need a root helper container. */
export async function removeStackDir(slug: string, rmAsRoot: (dir: string) => Promise<void>) {
  try {
    await rm(stackDir(slug), { recursive: true, force: true })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'EACCES' && code !== 'EPERM') throw e
    await rmAsRoot(stackDir(slug))
    await rm(stackDir(slug), { recursive: true, force: true })
  }
}
