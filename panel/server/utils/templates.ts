import { randomBytes } from 'node:crypto'
import * as z from 'zod'
import { isMap, isScalar, isSeq, parse, parseDocument } from 'yaml'

const variableSchema = z.object({
  key: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).refine(k => !/^CHRONOS_DB_[A-Z0-9_]+_URL$/.test(k), 'CHRONOS_DB_<NAME>_URL is reserved for database logins'),
  label: z.string(),
  description: z.string().optional(),
  type: z.enum(['string', 'number', 'boolean', 'select', 'port', 'secret']),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  required: z.boolean().default(false),
  /** select */
  options: z.array(z.string()).optional(),
  /** string, secret (typed values): regex the value must match */
  pattern: z.string().optional(),
  /** number */
  min: z.number().optional(),
  max: z.number().optional(),
  /** port */
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  /** secret: generate a random value when left empty */
  generate: z.boolean().default(false),
  /** secret: token = 24 URL-safe characters; key32 / key64 = 32 / 64 random bytes in standard base64 (encryption keys; key64 for AES-256-SIV) */
  /** password: like token, but always has a lower, upper, digit and symbol (apps with a strength policy, e.g. OpenObserve) */
  generateFormat: z.enum(['token', 'key32', 'key64', 'password']).default('token')
})

export const templateSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  description: z.string().default(''),
  kind: z.enum(['server', 'service']),
  version: z.number().int(),
  icon: z.string().default('i-lucide-box'),
  primaryService: z.string().optional(),
  /** Primary service accepts console input (needs stdin_open + tty). */
  console: z.boolean().default(false),
  /** New stacks start with staged deploys on. */
  staging: z.boolean().default(false),
  variables: z.array(variableSchema),
  /** Shortcuts in the file manager, relative to the stack's volumes/ dir. */
  configFiles: z.array(z.object({ path: z.string(), label: z.string() })).default([]),
  /** Service -> boolean variable: the service is left out of the stack's compose unless the variable is true. */
  optionalServices: z.record(z.string(), z.string()).default({}),
  /** Volume entry (as written in the compose) -> boolean variable: the entry is left out of every service unless the variable is true. */
  optionalVolumes: z.record(z.string(), z.string()).default({}),
  backup: z.object({
    files: z.object({
      /** Paths under volumes/ left out of file backups (and kept as they are on restore), e.g. a database's data dir. */
      exclude: z.array(z.string().regex(/^[\w.-]+(\/[\w.-]+)*$/).refine(p => !p.split('/').some(seg => /^\.+$/.test(seg)), 'No . or .. segments')).default([]),
      /** Console commands on the primary service before/after the archive (save-off / save-all flush / save-on). */
      before: z.array(z.string()).default([]),
      after: z.array(z.string()).default([]),
      /** Log line (regex) that says the `before` commands are done; waits up to 60 s. */
      waitFor: z.string().optional()
    }).prefault({}),
    /** pg_dump/pg_restore target: the service and the variables holding user and database. */
    pg: z.object({ service: z.string(), userVar: z.string(), dbVar: z.string() }).optional()
  }).prefault({}),
  compose: z.string()
})

export type Template = z.infer<typeof templateSchema>
export type TemplateVariable = z.infer<typeof variableSchema>

export function parseTemplate(text: string): Template {
  return templateSchema.parse(parse(text))
}

/** The stack's compose: the template's, minus the optional services and volume entries whose variable is not true. Keeps comments. */
export function templateCompose(t: Pick<Template, 'compose' | 'optionalServices'> & Partial<Pick<Template, 'optionalVolumes'>>, vars: { key: string, value?: string | null }[]): string {
  const isOff = ([, key]: [string, string]) => vars.find(v => v.key === key)?.value !== 'true'
  const off = Object.entries(t.optionalServices).filter(isOff).map(([svc]) => svc)
  const offVolumes = Object.entries(t.optionalVolumes ?? {}).filter(isOff).map(([vol]) => vol)
  if (!off.length && !offVolumes.length) return t.compose
  const doc = parseDocument(t.compose)
  for (const svc of off) doc.deleteIn(['services', svc])
  // depends_on on a removed service would make compose refuse the file (map form; the list form is left alone)
  const services = doc.get('services')
  if (isMap(services)) {
    for (const { value: svc } of services.items) {
      const vols = isMap(svc) ? svc.get('volumes') : null
      if (isMap(svc) && isSeq(vols) && offVolumes.length) {
        vols.items = vols.items.filter(v => !(isScalar(v) && offVolumes.includes(String(v.value))))
        if (!vols.items.length) svc.delete('volumes')
      }
      const deps = isMap(svc) ? svc.get('depends_on') : null
      if (!isMap(svc) || !isMap(deps)) continue
      for (const name of off) deps.delete(name)
      if (!deps.items.length) svc.delete('depends_on')
    }
  }
  return doc.toString()
}

/** ${VAR} / ${VAR:-x} references in a compose file ($$ escapes excluded). */
export function composeVarRefs(compose: string) {
  return [...compose.replace(/\$\$/g, '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1]!)
}

export interface PortRequest {
  key: string
  protocol: 'tcp' | 'udp'
  /** Port the user typed (must be free) or the template default (falls back to any free port). */
  requested?: number
  explicit: boolean
}

/**
 * Turns form input into stack variables. Secrets without input keep their stored value
 * (value undefined, see mergeVars). Ports are returned as requests for the allocator.
 */
/** A generated secret. Base64url only: no $ (compose interpolation), quotes or spaces. */
export function generateSecret(format: TemplateVariable['generateFormat']) {
  if (format === 'key32') return randomBytes(32).toString('base64')
  if (format === 'key64') return randomBytes(64).toString('base64')
  for (;;) {
    const s = randomBytes(18).toString('base64url')
    // About half of all tokens lack - or _; drawing again keeps the value uniform among the ones that pass.
    if (format === 'token' || (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) && /[-_]/.test(s))) return s
  }
}

export function resolveTemplateValues(t: Template, input: Record<string, unknown>, storedSecretKeys: ReadonlySet<string> = new Set()) {
  const issues: { path: string, message: string }[] = []
  const vars: { key: string, value?: string, secret: boolean }[] = []
  const ports: PortRequest[] = []
  const fail = (key: string, message: string) => issues.push({ path: key, message })

  for (const v of t.variables) {
    const raw = input[v.key]
    const given = raw !== undefined && raw !== null && raw !== ''
    switch (v.type) {
      case 'secret': {
        if (given && v.pattern && !new RegExp(v.pattern).test(String(raw))) fail(v.key, 'Invalid format')
        else if (given) vars.push({ key: v.key, value: String(raw), secret: true })
        else if (storedSecretKeys.has(v.key)) vars.push({ key: v.key, secret: true })
        else if (v.generate) vars.push({ key: v.key, value: generateSecret(v.generateFormat), secret: true })
        else if (v.required) fail(v.key, 'Required')
        else vars.push({ key: v.key, value: '', secret: true })
        break
      }
      case 'port': {
        const n = given ? Number(raw) : Number(v.default)
        if (given && !(Number.isInteger(n) && n >= 1 && n <= 65535)) fail(v.key, 'Port must be 1-65535')
        else ports.push({ key: v.key, protocol: v.protocol, requested: Number.isInteger(n) && n > 0 ? n : undefined, explicit: given })
        break
      }
      case 'boolean': {
        const b = given ? raw === true || raw === 'true' : v.default === true
        if (v.required && !b) fail(v.key, 'Must be accepted')
        vars.push({ key: v.key, value: String(b), secret: false })
        break
      }
      case 'number': {
        const n = Number(given ? raw : v.default)
        if (!given && v.default === undefined) {
          if (v.required) fail(v.key, 'Required')
          vars.push({ key: v.key, value: '', secret: false })
        } else if (!Number.isFinite(n)) fail(v.key, 'Must be a number')
        else if ((v.min !== undefined && n < v.min) || (v.max !== undefined && n > v.max)) fail(v.key, `Must be between ${v.min ?? '-∞'} and ${v.max ?? '∞'}`)
        else vars.push({ key: v.key, value: String(n), secret: false })
        break
      }
      case 'select': {
        const s = String(given ? raw : v.default ?? '')
        if (!v.options?.includes(s)) fail(v.key, `Must be one of ${v.options?.join(', ')}`)
        else vars.push({ key: v.key, value: s, secret: false })
        break
      }
      case 'string': {
        const s = given ? String(raw) : String(v.default ?? '')
        if (v.required && !s) fail(v.key, 'Required')
        else if (v.pattern && !new RegExp(v.pattern).test(s)) fail(v.key, 'Invalid format')
        else if (s.length > 4096) fail(v.key, 'Too long')
        else vars.push({ key: v.key, value: s, secret: false })
        break
      }
    }
  }
  return { vars, ports, issues }
}

let cache: Map<string, Template> | undefined

/** Built-in templates from server/assets/templates (bundled into the server build). */
export async function listTemplates(): Promise<Template[]> {
  if (!cache) {
    const storage = useStorage('assets:server')
    const keys = (await storage.getKeys('templates')).filter(k => k.endsWith('.yaml'))
    cache = new Map()
    for (const key of keys) {
      const raw = await storage.getItemRaw(key)
      const t = parseTemplate(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array))
      cache.set(t.slug, t)
    }
  }
  return [...cache.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

export async function getTemplate(slug: string) {
  const t = (await listTemplates()).find(x => x.slug === slug)
  if (!t) throw createError({ statusCode: 404, statusMessage: `Unknown template ${slug}`, data: { code: 'not_found' } })
  return t
}
