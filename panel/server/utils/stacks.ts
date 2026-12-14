import type { Template } from './templates'
import type { H3Event } from 'h3'
import * as z from 'zod'
import type { Prisma } from '../generated/prisma/client'
import type { ComposeProject } from '../node/driver'

const RESERVED_VAR = /^(COMPOSE_|DOCKER_|BUILDKIT_)|^(PATH|HOME|SystemRoot|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|ProgramData)$/i

export const varSchema = z.object({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'Letters, digits and _ only').refine(k => !RESERVED_VAR.test(k), 'Reserved name')
    .refine(k => !DB_VAR.test(k), 'CHRONOS_DB_<NAME>_URL is reserved for database logins'),
  /** Omitted for an existing secret = keep the stored value. */
  value: z.string().max(64 * 1024).optional(),
  secret: z.boolean().default(false)
})
export const varsSchema = z.array(varSchema).max(200).refine(v => new Set(v.map(x => x.key)).size === v.length, 'Duplicate keys')

const serviceNameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/)

/** The :service route param, validated (it ends up as a CLI argument). */
export function getServiceParam(event: H3Event) {
  const r = serviceNameSchema.safeParse(getRouterParam(event, 'service'))
  if (!r.success) throw createError({ statusCode: 400, statusMessage: 'Invalid service name', data: { code: 'invalid_service' } })
  return r.data
}

type StackWithVars = Prisma.StackGetPayload<{ include: { vars: true } }>

/** Loads a stack after checking `scope` (and the principal's resource restriction). 404 if missing. */
export async function loadStack(event: H3Event, scope: Scope) {
  const id = getRouterParam(event, 'id')!
  await requireScope(event, scope, id)
  const stack = z.uuid().safeParse(id).success
    ? await usePrisma().stack.findUnique({ where: { id }, include: { vars: true, ports: true } })
    : null
  if (!stack) throw createError({ statusCode: 404, statusMessage: 'Stack not found', data: { code: 'not_found' } })
  return stack
}

export function composeProject(stack: { slug: string, vars: { key: string, value: string, secret: boolean }[] }): ComposeProject {
  return { slug: stack.slug, vars: Object.fromEntries(stack.vars.map(v => [v.key, v.secret ? unseal(v.value) : v.value])) }
}

export function slugify(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'stack'
}

export function protectedNetworks() {
  return (process.env.CHRONOS_PROTECTED_NETWORKS || 'chronos_default,chronos_docker-proxy').split(',').map(s => s.trim()).filter(Boolean)
}

/** Raw + normalized lint (skipped for unsafe stacks). Throws 422 with data.issues. */
export async function validateCompose(project: ComposeProject, yaml: string, unsafe: boolean) {
  const node = useNode()
  const raw = lintRawCompose(yaml)
  // Raw issues stop here: `compose config` would already act on env_file/include.
  if (raw.issues.length && !(unsafe && raw.doc)) throw lintError(raw.issues)
  const cfg = await node.composeConfig(project, yaml)
  if (!cfg.ok) throw lintError([{ path: '', message: cfg.error }])
  if (unsafe) return cfg.config
  const issues = lintNormalizedCompose(cfg.config, node.stackDir(project.slug), protectedNetworks(), project.slug)
  if (issues.length) throw lintError(issues)
  return cfg.config
}

function lintError(issues: LintIssue[]) {
  return createError({ statusCode: 422, statusMessage: 'Compose file rejected', data: { code: 'compose_invalid', issues } })
}

/**
 * Merges submitted vars with stored ones: secrets without a value keep their sealed value. Database login URLs
 * (CHRONOS_DB_<NAME>_URL, written by the Databases panel) are never part of the input and are always carried over.
 */
export function mergeVars(stored: { key: string, value: string, secret: boolean }[], input: z.infer<typeof varsSchema>) {
  return [...input.map((v) => {
    const prev = stored.find(s => s.key === v.key)
    if (v.value === undefined) {
      if (!prev) throw createError({ statusCode: 422, statusMessage: `Variable ${v.key} needs a value`, data: { code: 'invalid_vars' } })
      if (prev.secret !== v.secret) throw createError({ statusCode: 422, statusMessage: `Re-enter ${v.key} to change whether it is secret`, data: { code: 'invalid_vars' } })
      return prev
    }
    return { key: v.key, value: v.secret ? seal(v.value) : v.value, secret: v.secret }
  }), ...stored.filter(isDbVar)]
}

/** A database login URL var: managed by the Databases panel, hidden from the variable lists. */
export const isDbVar = (v: { key: string }) => DB_VAR.test(v.key)

/** API shape: secrets masked. Callers drop isDbVar entries. */
export function toVarDto(v: { key: string, value: string, secret: boolean }) {
  return v.secret ? { key: v.key, value: null, secret: true } : { key: v.key, value: v.value, secret: false }
}

type StackRow = Omit<StackWithVars, 'vars'> & { vars?: StackWithVars['vars'], ports?: { port: number, protocol: string, varKey: string, kind: string, purpose: string }[] }

export function toStackDto(s: StackRow) {
  return {
    id: s.id, slug: s.slug, name: s.name, nodeId: s.nodeId, compose: s.compose, unsafe: s.unsafe, staging: s.staging,
    templateSlug: s.templateSlug, primaryService: s.primaryService, cpuLimit: s.cpuLimit, memoryLimitMb: s.memoryLimitMb, resourceOptions: optionsOf(s), createdAt: s.createdAt, updatedAt: s.updatedAt,
    ...(s.vars ? { vars: s.vars.filter(v => !isDbVar(v)).map(toVarDto) } : {}),
    ...(s.ports ? { ports: s.ports.map(p => ({ key: p.varKey, port: p.port, protocol: p.protocol, kind: p.kind, purpose: p.purpose })) } : {}),
    internalPorts: s.internalPorts, networks: s.networks, backupRecipients: s.backupRecipients, env: envOf(s), services: composeServices(s.compose)
  }
}

/**
 * Form values -> sealed stack vars + port allocations for a template stack.
 * `stored` = current vars (secrets left empty keep their value). Throws 422 with field issues.
 */
export async function buildTemplateVars(t: Template, values: Record<string, unknown>, stack: { id?: string, slug: string, nodeId: string }, stored: { key: string, value: string, secret: boolean }[] = [], internal: readonly string[] = []) {
  const resolved = resolveTemplateValues(t, values, new Set(stored.filter(v => v.secret).map(v => v.key)))
  if (resolved.issues.length) {
    throw createError({ statusCode: 422, statusMessage: 'Invalid settings', data: { code: 'invalid_values', issues: resolved.issues } })
  }
  // Internal ports claim no host port: the value stays (the override drops the ports entry that uses it).
  const allocations = await allocatePorts(stack, resolved.ports.filter(r => !internal.includes(r.key)))
  const unpublished = resolved.ports.filter(r => internal.includes(r.key)).map(r => ({ key: r.key, value: r.requested ? String(r.requested) : '', secret: false }))
  const input = [...resolved.vars, ...unpublished, ...allocations.map(a => ({ key: a.key, value: String(a.port), secret: false }))]
  return { vars: [...mergeVars(stored, input), ...customSecrets(t, stored)], allocations }
}

/**
 * A template stack's secret vars beyond its template's variables (Secrets panel, custom secrets). Saving the
 * settings keeps them; database login URLs are handled by mergeVars.
 */
export function customSecrets<V extends { key: string, secret: boolean }>(t: Pick<Template, 'variables'>, vars: V[]): V[] {
  const keys = new Set(t.variables.map(v => v.key))
  return vars.filter(v => v.secret && !isDbVar(v) && !keys.has(v.key))
}

/** 422 unless every shared network name exists. */
export async function assertNetworksExist(names: string[]) {
  const known = new Set((await usePrisma().network.findMany({ where: { name: { in: names } } })).map(n => n.name))
  const unknown = names.filter(n => !known.has(n))
  if (unknown.length) throw createError({ statusCode: 422, statusMessage: `Unknown network: ${unknown.join(', ')}`, data: { code: 'unknown_network' } })
}

/** Changing secret vars needs stack:secrets on top of the edit scope. */
export async function requireSecretScopeIfNeeded(event: H3Event, stackId: string | undefined, input: z.infer<typeof varsSchema>, stored: { key: string, secret: boolean }[] = []) {
  const touchesSecret = input.some(v => v.secret && v.value !== undefined) || stored.some(s => s.secret && !isDbVar(s) && !input.some(v => v.key === s.key))
  if (touchesSecret) await requireScope(event, 'stack:secrets', stackId)
}
