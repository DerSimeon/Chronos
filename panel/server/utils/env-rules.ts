import * as z from 'zod'
import { parse } from 'yaml'

/** Custom env per compose service: { service: { NAME: value } }. */
// zod's record parse skips a __proto__ key without a word, so a name would vanish on save: refuse it up front.
const hasProtoKey = (v: unknown): boolean => typeof v === 'object' && v !== null && Object.entries(v).some(([k, x]) => k === '__proto__' || hasProtoKey(x))
export const stackEnvSchema = z.unknown().refine(v => !hasProtoKey(v), '__proto__ is a reserved name').pipe(z.record(z.string(), z.record(z.string(), z.string())))
export type StackEnv = z.infer<typeof stackEnvSchema>

const MAX_VARS = 100
const MAX_VALUE = 4096

/** Stored env; a row that no longer parses counts as none. */
export const envOf = (s: { env: unknown }): StackEnv => stackEnvSchema.catch({}).parse(s.env ?? {})

/** Service names of a compose file ([] when it doesn't parse). */
export function composeServices(compose: string): string[] {
  try {
    const doc = parse(compose) as { services?: Record<string, unknown> } | null
    return Object.keys(doc?.services ?? {})
  } catch {
    return []
  }
}

/**
 * Why this env can't be saved. `secretNames` are the stack's secret env names, which go on `primary` through
 * chronos.secrets.yml (loaded last, so it would win silently).
 */
export function envIssues(env: StackEnv, services: readonly string[], secretNames: readonly string[], primary: string | null) {
  const issues: { path: string, message: string }[] = []
  let count = 0
  for (const [service, vars] of Object.entries(env)) {
    if (!services.includes(service)) issues.push({ path: service, message: `${service}: service is not in the compose file` })
    for (const [name, value] of Object.entries(vars)) {
      count++
      const issue = !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
        ? 'Letters, digits and _ only, not starting with a digit'
        : /^CHRONOS_PORT_\d+$/.test(name)
          ? 'Reserved name (set by extra ports)'
          : service === primary && secretNames.includes(name)
            ? 'Already set as secret env'
            : value.includes('\0')
              ? 'Value contains NUL'
              : value.length > MAX_VALUE ? `Value longer than ${MAX_VALUE} characters` : null
      if (issue) issues.push({ path: `${service}.${name}`, message: `${name}: ${issue}` })
    }
  }
  if (count > MAX_VARS) issues.push({ path: '', message: `At most ${MAX_VARS} variables per stack` })
  return issues
}

/** Env ready for chronos.override.yml: services still in the compose, no empty maps, `$` escaped for compose. */
export function escapeEnv(env: StackEnv, services: readonly string[]): StackEnv {
  return Object.fromEntries(Object.entries(env)
    .filter(([s, vars]) => services.includes(s) && Object.keys(vars).length)
    .map(([s, vars]) => [s, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.replaceAll('$', '$$$$')]))]))
}
