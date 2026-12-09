import { posix } from 'node:path'
import * as z from 'zod'
import type { NodeDriver, RenderedSecret } from '../node/driver'

/** Secret files: ${secret:stack/VAR} in listed files under volumes/, filled in RAM and mounted over the original. */

const MAX_FILE_BYTES = 1024 * 1024

export const secretFilesSchema = z.array(z.object({
  path: filePathSchema.min(1).refine(p => !p.split('/').some(s => s === '' || s === '.' || s === '..'), 'Relative path without . or ..'),
  writable: z.boolean().default(false)
})).max(50).refine(f => new Set(f.map(x => x.path)).size === f.length, 'Duplicate paths')

function fail(message: string): never {
  throw createError({ statusCode: 409, statusMessage: message, data: { code: 'secret_files' } })
}

async function readText(node: NodeDriver, slug: string, rel: string) {
  let file
  try {
    file = await node.files.read(slug, rel)
  } catch {
    fail(`Secret file ${rel} can't be read (missing, a directory or outside volumes/).`)
  }
  if (file.size > MAX_FILE_BYTES) {
    (file.stream as unknown as { destroy?: () => void }).destroy?.()
    fail(`Secret file ${rel} is over 1 MiB.`)
  }
  const chunks: Buffer[] = []
  for await (const c of file.stream) chunks.push(Buffer.from(c as Buffer))
  return Buffer.concat(chunks).toString('utf8')
}

/** Values for the references, or 409 naming the first one this stack may not use. */
async function resolveRefs(stack: { id: string, slug: string, vars: { key: string, value: string, secret: boolean }[] }, refs: SecretRef[]) {
  const values = new Map<string, string>()
  const db = usePrisma()
  for (const r of refs) {
    let vars = stack.vars
    if (r.slug !== stack.slug) {
      const share = await db.secretShare.findFirst({ where: { key: r.key, targetStackId: stack.id, owner: { slug: r.slug } }, include: { owner: { include: { vars: true } } } })
      vars = share?.owner.vars ?? []
    }
    const v = vars.find(x => x.key === r.key && x.secret)
    if (!v) fail(`\${secret:${refId(r)}} is not a secret shared with this stack.`)
    values.set(refId(r), refValue(r, unseal(v.value)) ?? fail(`\${secret:${refId(r)}}: ${r.key} is not a URL with a password.`))
  }
  return values
}

/** 409 unless every reference is the stack's own secret var or one shared with it. */
export async function assertSecretRefsUsable(stack: { id: string, slug: string, vars: { key: string, value: string, secret: boolean }[] }, refs: SecretRef[]) {
  await resolveRefs(stack, refs)
}

type RenderStack = { id: string, slug: string, nodeId: string, compose: string, primaryService: string | null, vars: { key: string, value: string, secret: boolean }[] }

/** Secret env values (name -> value) for compose's child env; 409 if a reference is not usable any more. */
async function secretEnvValues(stack: RenderStack, env: { name: string, ref: string }[], log?: (s: string) => void) {
  const out: Record<string, string> = {}
  if (!env.length) return out
  if (!stack.primaryService) fail('Secret env needs a primary service.')
  const refs = env.map(e => parseSecretRef(e.ref) ?? fail(`Invalid secret reference ${e.ref}.`))
  const values = await resolveRefs(stack, refs)
  env.forEach((e, i) => {
    const issue = secretEnvNameIssue(e.name, stack.vars.map(v => v.key), e.ref === `${stack.slug}/${e.name}`)
    if (issue) fail(`Secret env ${e.name}: ${issue}.`)
    out[e.name] = values.get(refId(refs[i]!))!
  })
  log?.(`Secret env: ${env.map(e => e.name).join(', ')}\n`)
  return out
}

/**
 * Fills the stack's secret files into RAM and writes chronos.secrets.yml (file mounts + secret env names). Call
 * before anything that starts containers (up, start, restart). Returns the secret env values: `compose up` needs
 * them in its child env. Nothing configured = clears what an earlier render left.
 */
export async function renderSecretFiles(stack: RenderStack, log?: (s: string) => void): Promise<Record<string, string>> {
  const node = useNode(stack.nodeId)
  const db = usePrisma()
  const [files, env] = await Promise.all([
    db.secretFile.findMany({ where: { stackId: stack.id }, orderBy: { path: 'asc' } }),
    db.secretEnv.findMany({ where: { stackId: stack.id }, orderBy: { name: 'asc' } })
  ])
  if (!files.length && !env.length) {
    await node.secrets.clear(stack.slug)
    return {}
  }
  const envValues = await secretEnvValues(stack, env, log)
  const envNames = env.length ? { service: stack.primaryService!, names: env.map(e => e.name) } : null
  if (!files.length) {
    await node.secrets.write(stack.slug, [], secretOverride([], envNames))
    return envValues
  }
  if (!node.secrets.configured()) fail('Secret files need CHRONOS_SECRETS_DIR and CHRONOS_SECRETS_HOST_DIR (see deploy/docker-compose.yml).')
  const cfg = await node.composeConfig(composeProject(stack), stack.compose)
  if (!cfg.ok) fail(`docker compose config failed: ${cfg.error}`)
  const volumesRoot = `${node.stackDir(stack.slug)}/volumes`
  const listed = new Set(files.map(f => f.path))
  const rendered: RenderedSecret[] = []
  const mounts: SecretMount[] = []
  const mount = (rel: string, name: string, writable: boolean) => {
    const targets = containerTargets(cfg.config, volumesRoot, rel)
    if (!targets.length) fail(`Secret file ${rel} is not inside any bind mount of a service.`)
    mounts.push(...targets.map(t => ({ ...t, source: `${node.secrets.hostDir(stack.slug)}/${name}`, writable })))
  }
  const fill = async (rel: string) => {
    const text = await readText(node, stack.slug, rel)
    const refs = secretRefs(text)
    return { content: fillSecrets(text, await resolveRefs(stack, refs)), refs: refs.length }
  }

  // Writable files go in a RAM copy of their folder when it can be copied (see folderCopyable), else alone.
  const folders = new Map<string, boolean>()
  for (const f of files) {
    const dir = posix.dirname(f.path) === '.' ? '' : posix.dirname(f.path)
    if (f.writable && !folders.has(dir)) {
      const entries = dir ? await node.files.list(stack.slug, dir).catch(() => null) : null
      folders.set(dir, !!entries && folderCopyable(entries, isBindRoot(cfg.config, volumesRoot, dir)))
    }
    if (f.writable && folders.get(dir)) continue
    const { content, refs } = await fill(f.path)
    const name = secretFileName(f.path)
    rendered.push({ name, content, writable: f.writable })
    mount(f.path, name, f.writable)
    log?.(`Secret file ${f.path}: ${refs} secret(s) filled in${f.writable ? ' (writable copy of this file only: its folder has subfolders or is too big, so apps that save by renaming will fail)' : ''}\n`)
  }
  for (const [dir, copy] of folders) {
    if (!copy) continue
    const copied: { name: string, content: string }[] = []
    for (const e of await node.files.list(stack.slug, dir)) {
      const rel = `${dir}/${e.name}`
      copied.push({ name: e.name, content: listed.has(rel) ? (await fill(rel)).content : await readText(node, stack.slug, rel) })
    }
    const name = secretFileName(`${dir}/`)
    rendered.push({ name, files: copied, writable: true })
    mount(dir, name, true)
    log?.(`Secret folder ${dir}/: writable copy of ${copied.length} file(s), secrets filled into ${[...listed].filter(p => posix.dirname(p) === dir).length}\n`)
  }
  await node.secrets.write(stack.slug, rendered, secretOverride(mounts, envNames))
  return envValues
}

/** Drops shares of keys that are no longer secret variables of the stack (never re-share on re-add). */
export async function pruneSecretShares(stackId: string, vars: { key: string, secret: boolean }[]) {
  const keep = vars.filter(v => v.secret).map(v => v.key)
  await usePrisma().secretShare.deleteMany({ where: { ownerStackId: stackId, key: { notIn: keep } } })
}
