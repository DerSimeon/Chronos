import * as z from 'zod'

// restic's S3 form only: s3:https://host/bucket[/prefix] (or s3:http:// for a LAN MinIO).
const body = z.object({
  repository: z.string().trim().max(500).regex(/^s3:https?:\/\/[^\s/]+\/[^\s]+$/, 'Use s3:https://host/bucket/path'),
  accessKeyId: z.string().trim().min(1).max(200),
  // Optional on update: left out keeps the stored value.
  secretAccessKey: z.string().min(1).max(500).optional(),
  password: z.string().min(12, 'At least 12 characters').max(500).optional(),
  region: z.string().trim().max(64).regex(/^[\w-]*$/).optional()
})

/** Creates or replaces the off-site repository. Secrets are sealed; a new repository forgets old snapshot ids. */
export default defineEventHandler(async (event) => {
  await requireScope(event, 'admin:offsite')
  const b = await readValidatedBody(event, body.parse)
  const db = usePrisma()
  const old = await db.offsiteRepo.findUnique({ where: { id: 'default' } })
  const secretAccessKey = b.secretAccessKey ? seal(b.secretAccessKey) : old?.secretAccessKey
  const password = b.password ? seal(b.password) : old?.password
  if (!secretAccessKey || !password) throw createError({ statusCode: 400, statusMessage: 'Secret key and repository password are required', data: { code: 'invalid' } })
  const data = { repository: b.repository, accessKeyId: b.accessKeyId, secretAccessKey, password, region: b.region || null }
  await db.$transaction([
    db.offsiteRepo.upsert({ where: { id: 'default' }, create: data, update: data }),
    // Snapshot ids belong to the old repository.
    ...(old && old.repository !== b.repository ? [db.backup.updateMany({ where: { offsiteSnapshot: { not: null } }, data: { offsiteSnapshot: null, offsiteAt: null } })] : [])
  ])
  await audit(event, { action: 'offsite.update', detail: { repository: b.repository, secretChanged: !!b.secretAccessKey, passwordChanged: !!b.password } })
  return { configured: true, repository: data.repository, accessKeyId: data.accessKeyId, region: data.region }
})
