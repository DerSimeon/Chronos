/**
 * Break-glass login. Run on the host, works whatever CHRONOS_AUTH_METHODS says (e.g. Discord is down):
 *   docker compose exec chronos bun scripts/recover.ts [username]     (production)
 *   bun run recover [username]                                        (dev)
 * Prints a single-use login link valid for 15 minutes. If no users exist yet, creates the admin.
 * Uses Bun's built-in Postgres client so it runs in the slim image without the app's dependencies.
 */
import { SQL } from 'bun'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

const username = process.argv[2] || process.env.CHRONOS_ADMIN_USERNAME || 'admin'
const baseUrl = (process.env.CHRONOS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '')
const sql = new SQL(process.env.DATABASE_URL!)

let [user] = await sql`SELECT id, username, role, "disabledAt" FROM "User" WHERE username = ${username}`
if (!user) {
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM "User"`
  if (count > 0) {
    console.error(`No user "${username}". Existing admins:`)
    for (const a of await sql`SELECT username FROM "User" WHERE role = 'admin' AND "disabledAt" IS NULL`) console.error(`  ${a.username}`)
    process.exit(1)
  }
  ;[user] = await sql`INSERT INTO "User" (id, username, role, "updatedAt") VALUES (${randomUUID()}, ${username}, 'admin', now()) RETURNING id, username, role, "disabledAt"`
  console.log(`Created admin "${username}" (no password; set one under Account after logging in).`)
}
if (user.disabledAt) {
  console.error(`User "${username}" is disabled. Pick another admin.`)
  process.exit(1)
}

const code = randomBytes(32).toString('base64url')
await sql`INSERT INTO "RecoveryCode" (id, hash, "userId", "expiresAt")
          VALUES (${randomUUID()}, ${createHash('sha256').update(code).digest('hex')}, ${user.id}, now() + interval '15 minutes')`
await sql`INSERT INTO "AuditEvent" ("actorType", "actorName", action, "resourceType", "resourceId", result)
          VALUES ('system', 'recover-cli', 'auth.recover.issue', 'user', ${user.id}, 'ok')`
await sql.close()

console.log(`\nOne-time login for "${user.username}" (${user.role}), valid 15 minutes:\n\n  ${baseUrl}/recover?code=${code}\n`)
