import * as z from 'zod'
import type { NodeDriver } from '../node/driver'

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
    values.set(refId(r), unseal(v.value))
  }
  return values
}

type RenderStack = { id: string, slug: string, nodeId: string, compose: string, vars: { key: string, value: string, secret: boolean }[] }

/**
 * Fills the stack's secret files into RAM and writes chronos.secrets.yml. Call before anything that starts
 * containers (up, start, restart). No secret files = clears what an earlier render left.
 */
export async function renderSecretFiles(stack: RenderStack, log?: (s: string) => void) {
  const node = useNode(stack.nodeId)
  const files = await usePrisma().secretFile.findMany({ where: { stackId: stack.id }, orderBy: { path: 'asc' } })
  if (!files.length) return node.secrets.clear(stack.slug)
  if (!node.secrets.configured()) fail('Secret files need CHRONOS_SECRETS_DIR and CHRONOS_SECRETS_HOST_DIR (see deploy/docker-compose.yml).')
  const cfg = await node.composeConfig(composeProject(stack), stack.compose)
  if (!cfg.ok) fail(`docker compose config failed: ${cfg.error}`)
  const volumesRoot = `${node.stackDir(stack.slug)}/volumes`
  const rendered: { name: string, content: string, writable: boolean }[] = []
  const mounts: SecretMount[] = []
  for (const f of files) {
    const text = await readText(node, stack.slug, f.path)
    const refs = secretRefs(text)
    const name = secretFileName(f.path)
    rendered.push({ name, content: fillSecrets(text, await resolveRefs(stack, refs)), writable: f.writable })
    const targets = containerTargets(cfg.config, volumesRoot, f.path)
    if (!targets.length) fail(`Secret file ${f.path} is not inside any bind mount of a service.`)
    mounts.push(...targets.map(t => ({ ...t, source: `${node.secrets.hostDir(stack.slug)}/${name}`, writable: f.writable })))
    log?.(`Secret file ${f.path}: ${refs.length} secret(s) filled in${f.writable ? ' (writable copy)' : ''}\n`)
  }
  await node.secrets.write(stack.slug, rendered, secretOverride(mounts))
}

/** Drops shares of keys that are no longer secret variables of the stack (never re-share on re-add). */
export async function pruneSecretShares(stackId: string, vars: { key: string, secret: boolean }[]) {
  const keep = vars.filter(v => v.secret).map(v => v.key)
  await usePrisma().secretShare.deleteMany({ where: { ownerStackId: stackId, key: { notIn: keep } } })
}
