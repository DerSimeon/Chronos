export default defineNitroPlugin(async () => {
  if ((process.env.NUXT_APP_SECRET ?? '').length < 32) {
    throw new Error('[chronos] NUXT_APP_SECRET must be set to at least 32 characters (openssl rand -base64 32).')
  }

  const db = usePrisma()
  await db.node.upsert({ where: { id: 'local' }, create: { id: 'local', name: 'local' }, update: {} })

  if (await db.user.count() > 0) return
  const username = process.env.CHRONOS_ADMIN_USERNAME || 'admin'
  const password = process.env.CHRONOS_ADMIN_PASSWORD
  if (!password) {
    console.warn('[chronos] No users exist and CHRONOS_ADMIN_PASSWORD is not set: nobody can log in.')
    return
  }
  const user = await db.user.create({ data: { username, passwordHash: await hashPassword(password), role: 'admin' } })
  await audit(null, { action: 'user.bootstrap', actor: { type: 'system' }, resourceType: 'user', resourceId: user.id, detail: { username } })
  console.info(`[chronos] Created initial admin "${username}".`)
})
