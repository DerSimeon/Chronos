import * as z from 'zod'

const body = z.object({
  role: roleNameSchema,
  resourceIds: resourceIdsSchema.default([]),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  note: z.string().trim().max(200).default('')
})

/** One-time sign-up link. The URL (with its token) is returned once; only the hash is stored. */
export default defineEventHandler(async (event) => {
  const p = await requireScope(event, 'admin:users')
  const input = await readValidatedBody(event, body.parse)
  await assertCanGrant(event, p, roleScopes(await findRole(input.role)))
  await assertCanGrantStacks(event, p, input.resourceIds)
  const { token, hash } = newInviteToken()
  const inv = await usePrisma().invite.create({
    data: {
      hash, role: input.role, resourceIds: input.resourceIds, note: input.note, createdById: p.userId,
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000)
    }
  })
  await audit(event, { action: 'invite.create', resourceType: 'invite', resourceId: inv.id, detail: { role: inv.role, resourceIds: inv.resourceIds, expiresAt: inv.expiresAt, note: inv.note } })
  setResponseStatus(event, 201)
  return { id: inv.id, url: inviteUrl(token), expiresAt: inv.expiresAt }
})
