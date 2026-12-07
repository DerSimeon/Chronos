# Chronos

Self-hosted panel for game servers and Docker Compose stacks. Plan: `docs/PLAN.md` (read §1–§4 before starting a milestone; §6 has milestone acceptance criteria).

## Layout
- `panel/`: Nuxt 4 app (UI + Nitro API), Bun runtime. All app commands run from here.
- `docker-compose.yml` (root): dev infra only (Postgres + socket-proxy, project `chronos-dev`). `deploy/docker-compose.yml`: production, the only prod compose file (`image:` ghcr + `build: ../panel`). Upgrade guide: `docs/UPGRADING.md`; update it when a release needs manual steps (new env vars, volumes, services).
- `docs/`: plan and design notes. A future `agent/` folder holds the node agent.

## Commands (in `panel/`)
- `bun install`: also runs `prisma generate` + `nuxt prepare`
- `bun run dev:infra`: Postgres on 127.0.0.1:5432 + socket-proxy on 127.0.0.1:12375 (root `docker-compose.yml`; optional root `.env` with `DEV_DATA_ROOT` / `DOCKER_GID`). Dev needs the docker CLI with the compose plugin on PATH
- `bun run dev`: Nuxt dev server on Bun (copy `.env.example` to `.env` first)
- New migration (agents: `prisma migrate dev` is interactive-only): `mkdir prisma/migrations/<UTC yyyymmddHHMMSS>_<name>` then `bunx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o <dir>/migration.sql`, review, `bunx prisma migrate deploy && bunx prisma generate`. Never edit applied migrations
- `bun run recover [username]`: break-glass one-time login link (prod: `docker compose exec chronos bun scripts/recover.ts [username]`)
- `bun run typecheck`, `bun run lint`, `bun run test`: must all pass. API smoke against a running panel: `CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=... bunx vitest run test/int` (add `CHRONOS_SMOKE_SFTP=127.0.0.1:2022` when `CHRONOS_SFTP_BIND` is set, for `sftp.test.ts`). Browser e2e: `CHRONOS_E2E_URL=... CHRONOS_E2E_PASSWORD=... bun run test:e2e` (`test/e2e/`, English UI; navigate with `open()` from `helpers.ts` so clicks wait for hydration; find dialogs by name, the dev DevTools prompt is a dialog too)
- Prod: `cd deploy && docker compose pull && docker compose up -d` (CI-built `ghcr.io/dersimeon/chronos:${CHRONOS_VERSION}`, pushed by the CI `image` job after check + smoke), or `docker compose up -d --build` from source. The root dev proxy must keep prod's image and allowlist (unit test)

## Structure (panel/)
- `app/`: Nuxt UI pages/components. Use Nuxt UI components before custom ones. Use `useFetch` / `useRequestFetch` for SSR data (plain `$fetch` during SSR drops the session cookie)
- `server/api/v1/`: thin handlers: zod parse → `requireScope` → Prisma/service → `audit`
- `server/node/`: `NodeDriver` + `local/`. **Only place** allowed to import dockerode, `child_process`, `fs` (ESLint enforces)
- `server/utils/`: auto-imported helpers (`usePrisma`, `requireScope`, `requirePrincipal`, `requireSessionUser`, `audit`, `useNode`)
- `shared/utils/scopes.ts`: scopes, default role scopes and the pure role/stack-access helpers, auto-imported in app and server. Add new scopes only here (admin gets them automatically; operator/viewer don't)
- `prisma/schema.prisma`: data model; client generated to `server/generated/prisma`

## Rules
- Every endpoint calls `requireScope` (or `requirePrincipal` / `requireSessionUser`). Every mutation calls `audit(...)`.
- Roles are rows (`Role`); a principal's scopes come from `roleScopes(role)` (admin = all). Anything that grants rights (role edits, invites, user role / stack access / password, service-account tokens) calls `assertCanGrant` / `assertCanGrantStacks` / `assertCanManageUser` (`server/utils/roles.ts`). Stack access: `narrowResources` (never let two disjoint lists become `[]`). Session writes go through `writeSession` (replace, not merge).
- Login methods come from `authMethods()` only. Start sessions with `startSession()` (it audits). Never add a login path that bypasses `CHRONOS_AUTH_METHODS` except the recovery code.
- `nuxt-auth-utils` callbacks are typed with `nuxt/server`'s `RequestEvent`; cast to h3's `H3Event` once at the top (see `server/routes/auth/discord.get.ts`).
- Login paths call `assertLoginAllowed` before checking credentials and `loginFailed` on failure (`server/utils/login-limit.ts`); client IPs come from `clientIp(event)`. `test/unit/security.test.ts` fails if a handler skips its access check or a mutation skips `audit`.
- Pages get a nonce CSP (`server/plugins/security-headers.ts`): no inline `<script>` outside what Nuxt renders, no third-party script/connect origins.
- Errors: `throw createError({ statusCode, statusMessage, data: { code } })`. Never leak stack traces or secrets.
- Zod: `import * as z from 'zod'` (the named `{ z }` import breaks under Bun's Vite SSR).
- All user file access goes through `useNode().files` (root = the stack's `volumes/`, `pathGuard` in `server/node/local/files.ts`); wrap calls in `fileOp()` so escapes are audited and fs errors map to HTTP. Symlinks are never followed (open each directory relative to its parent with `O_NOFOLLOW`, see `walk()`); never resolve a user path to a plain absolute path and use it later. Serve user files only as attachments (`application/octet-stream`, `nosniff`). Archives (`server/node/local/archive.ts`): yauzl / tar-stream only parse; every entry is written by the `Sink` (pathParts + `walk`, temp file + rename, caps on bytes written), never by a library that writes files itself. Every compose save goes through `validateCompose` (raw YAML lint, then `docker compose config`, then normalized lint) unless `stack.unsafe`.
- Load stacks with `loadStack(event, scope)` (checks scope + token resource restriction). Run compose via `useNode().compose(composeProject(stack), args)`; long operations via `startJob` (202 + JobRun).
- MCP (`server/routes/mcp.ts`, OAuth in `server/utils/oauth.ts`): agent tokens (`ApiToken.kind = 'oauth'`) are only valid on `/mcp`; a new tool calls an existing REST handler through the in-process `api()` helper, never Prisma or `useNode` directly. `AGENT_ELEVATED` scopes (admin-level) are never advertised or pre-ticked; the consent POST refuses them without `confirmElevated`.
- Never pass the panel's `process.env` to child processes: compose interpolates from it.
- Templates: `server/assets/templates/<slug>.yaml` (spec in `server/utils/templates.ts`). Every `${VAR}` in a template's compose must be a declared variable (unit test enforces). Console templates need `stdin_open: true` + `tty: true` on the primary service.
- SFTP (`server/sftp/server.ts`, opt-in via `CHRONOS_SFTP_BIND`): login and access checks only in `sftpLogin`/`sftpAccess` (`server/utils/sftp-auth.ts`); every file op through `useNode().files`, audited with `via: 'sftp'`. No shell/exec/forwarding/symlink requests.
- UI ("Option D", tokens in `app/assets/css/main.css`, component overrides in `app/app.config.ts`): navy surfaces, one sky accent (`primary`) for actions/links; colour otherwise = state only (`lampTone`/`lampText`/`stackLamp`/`shortStatus` in `app/utils/stacks.ts`; stopped = grey, never red). Shell = icon rail + top bar (breadcrumbs, caution/fault pills) in `layouts/default.vue`; add a section by adding a rail item there. Page title row: `h1` 22px + muted subtitle in `#header`; sentence case everywhere (`label-caps` only for tiny group captions). Values (names, times, ports, ids) in `font-mono`. Sections use `DeckPanel` or the `card` utility, not `UCard`; Access pages start with `<AccessTabs />`; destructive actions are neutral until confirm. Stack state for lists comes from `useFleet()` (`/api/v1/status`, one Docker call); host stats + sparkline history from `useHost()`. Times via `formatDate`/`timeAgo`.
- Schedules (`server/utils/schedules.ts`): croner timers in-process, (re)loaded by `syncSchedule(id)` after every write. Jobs go through `runJob` (per-stack mutex). A schedule's action scope (`ACTION_SCOPE`) is checked on save on top of `schedule:write`.
- Backups (`server/utils/backups.ts`, driver `server/node/local/backups.ts`): files = tar.gz of `volumes/` minus the template's `backup.files.exclude`, with console hooks; pg = `pg_dump -Fc` / `pg_restore --clean` via exec. Run as jobs (`backupWork`/`restoreWork`). Retention rules live in `server/utils/backup-rules.ts` (pure, unit-tested) and only prune the schedule's own backups; pinned ones never go.
- Off-site (`server/utils/offsite.ts`, driver `server/node/local/offsite.ts`): one restic repo (`OffsiteRepo`, secrets sealed), archives go up via `restic backup --stdin` (snapshot id on the `Backup` row). Repo settings reach restic only as child env; anything deleting a backup row also calls `forgetOffsite`.
- Resource limits: `chronos.override.yml` is generated from `cpuLimit`/`memoryLimitMb` on every compose write (`stackOverride`); `assertBudget` runs before up/redeploy.
- i18n (`@nuxtjs/i18n`, `panel/i18n/locales/{en,de}.json`): every UI string goes through `t('area.key')` (`const { t } = useI18n()`); add the key to both files (unit test checks parity and that used keys exist). No `@` or `|` in messages (vue-i18n syntax). Language comes from `user.locale` in the session (`plugins/locale.ts`); a null locale sends the user to `/welcome`. Server error messages, template YAML labels, status codes (`UP 3M`) and audit action ids stay English.
- Streams (logs, stats) are SSE; components that open an `EventSource` must skip it during SSR.
- Secrets: seal before storing, never log or return, never write to disk; pass only as child-process env.
- Secret files (`server/utils/secret-files.ts`, pure rules in `secret-render.ts`, driver `server/node/local/secrets.ts`): `${secret:<stack>/<VAR>}` in a stack's listed `SecretFile`s, filled into the tmpfs volume and mounted via `chronos.secrets.yml`. Call `renderSecretFiles(stack)` before anything that starts containers (up, start, restart); `node.secrets.clear` on down/delete. A stack may only use its own secret vars and those in `SecretShare`; changing either needs `stack:secrets`. Writable secret files mount a RAM copy of their folder (`folderCopyable`) so rename-saving apps work. Secret env (`SecretEnv`): `renderSecretFiles` returns the values and writes only the names into `chronos.secrets.yml`; `deployWork` passes them to `compose up` as child env.
- Staged deploys (`server/utils/staged.ts`, driver `server/node/local/staged.ts`, pure rules `staged-rules.ts`): only `startWithStaged` moves `staged/` into `volumes/` (check, stop, apply, render secrets, start); any new Chronos start path goes through it. `staged/` is never a bind source (`exposesStaged`); file access via `area: 'staged'` on `useNode().files`; gated by `Stack.staging`. Every start (up/start/restart) calls `prepareBinds` (`server/utils/deploy.ts`) first: bind sources are created without following links (search permission is enough), a link → 409 `bind_link`, no permission → 409 `bind_denied`.
- Compose project name `chr-<slug>`; never set `container_name`.
- Ports (`server/utils/ports.ts`): every host port a stack claims is a `PortAllocation` row (`var` / `extra` / `compose`, unique per node+port+protocol). Allocate through `allocatePorts` (pass the kinds you replace); raw compose saves go through `composeAllocations`. Anything writing `chronos.override.yml` needs the stack's `ports` (extra ports live there).
- Internal ports and shared networks (pure rules in `server/utils/network-rules.ts`, written by `stackOverride`): `Stack.internalPorts` (template port vars with no host port, no `PortAllocation`) and `Stack.networks` (names of `Network` rows, Docker `chr-net-<name>`, internal bridge, external in the override). Attaching needs `network:write` on top of `stack:edit`; raw compose may only name its own `chr-<slug>_*` networks.
- No new dependency without a one-line reason. Prefer what is installed.
- TypeScript strict; validate all input with zod.

## Definition of done (per milestone)
1. The milestone's acceptance criteria in `docs/PLAN.md` §6 are demonstrated (curl/e2e/manual).
2. `bun run typecheck && bun run lint && bun run test` are green.
3. Schema changes have a Prisma migration. API changes are reflected in PLAN §4.
4. Security-relevant code (scopes, tokens, pathGuard, linter, crypto) has table-driven unit tests.
