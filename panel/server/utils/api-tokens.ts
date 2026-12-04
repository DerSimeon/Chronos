import * as z from 'zod'

export const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(z.string()).min(1),
  resourceIds: z.array(z.string()).default([]),
  expiresInDays: z.number().int().min(1).max(3650).nullish()
})

/** Creates a token owned by a user or service account. `allowed` caps the scopes (no privilege escalation). */
export async function createApiToken(
  input: z.infer<typeof createTokenSchema>,
  owner: { userId: string } | { serviceAccountId: string },
  allowed: readonly Scope[]
) {
  const bad = input.scopes.filter(s => !isScope(s) || !allowed.includes(s))
  if (bad.length) {
    throw createError({ statusCode: 422, statusMessage: `Scopes not allowed: ${bad.join(', ')}`, data: { code: 'invalid_scopes', scopes: bad } })
  }
  const { token, prefix, hash } = generateToken()
  const record = await usePrisma().apiToken.create({
    data: {
      ...owner,
      name: input.name,
      prefix,
      hash,
      scopes: [...new Set(input.scopes)],
      resourceIds: input.resourceIds,
      expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null
    },
    select: tokenSelect
  })
  return { token, record }
}

export const tokenSelect = {
  id: true, name: true, prefix: true, scopes: true, resourceIds: true,
  expiresAt: true, lastUsedAt: true, revokedAt: true, createdAt: true,
  kind: true, clientHost: true, grantExpiresAt: true
} as const
