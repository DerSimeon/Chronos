// Not async: Nitro calls plugins without awaiting them, so a throw inside an async plugin is only
// logged as an unhandled rejection and the server keeps running. Config checks must throw synchronously.
export default defineNitroPlugin(() => {
  if ((process.env.NUXT_APP_SECRET ?? '').length < 32) {
    throw new Error('[chronos] NUXT_APP_SECRET must be set to at least 32 characters (openssl rand -base64 32).')
  }
  assertMasterKey()
  const methods = authMethods() // validates CHRONOS_AUTH_METHODS + Discord credentials, fails fast
  console.info(`[chronos] Login methods: ${Object.entries(methods).filter(([, on]) => on).map(([m]) => m).join(', ')}`)
  void bootstrap()
})

async function bootstrap() {
  const db = usePrisma()
  await db.node.upsert({ where: { id: 'local' }, create: { id: 'local', name: 'local' }, update: {} })
  await failOrphanedJobs()
  await useNode().checkStorage()

  if (await db.user.count() > 0) return
  const username = process.env.CHRONOS_ADMIN_USERNAME || 'admin'
  const password = process.env.CHRONOS_ADMIN_PASSWORD
  const discordId = process.env.CHRONOS_ADMIN_DISCORD_ID
  if (!password && !discordId) {
    console.warn(`[chronos] No users yet. Set CHRONOS_ADMIN_PASSWORD and/or CHRONOS_ADMIN_DISCORD_ID, or run "bun run recover ${username}" to create the first admin.`)
    return
  }
  const user = await db.user.create({ data: { username, role: 'admin', passwordHash: password ? await hashPassword(password) : null } })
  if (discordId) await setDiscordIdentity(user.id, discordId)
  await audit(null, { action: 'user.bootstrap', actor: { type: 'system' }, resourceType: 'user', resourceId: user.id, detail: { username, discordId } })
  console.info(`[chronos] Created initial admin "${username}".`)
}
