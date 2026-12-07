# Chronos: Implementation Plan

Self-hosted panel for game/proxy servers and Docker Compose infrastructure. Personal/small team, single Linux host, ready for a node agent later.

**Confirmed inputs (2026-12-03):** Postgres + Prisma, Bun as package manager and runtime, code in `panel/` (agent later in its own folder). Linux + Docker Engine in prod (Windows is dev only). Ports only, no ingress management in v1. Backups go to local disk, with S3 optional later. **No OIDC/Authentik for now**: local accounts in v1, with OIDC as a later slice.

## 1. Decisions

| Decision | Choice | Rationale | Rejected |
|---|---|---|---|
| Stack split | **Nuxt 4 full-stack (Nitro) on Bun**, TypeScript only | One language, one process, one container, ~110 MB RAM measured. Nitro handles REST and WebSocket. Agent later reuses the same TS driver code | Nuxt + Ktor: two languages, a JVM (~300 MB+), duplicated types |
| UI | Nuxt UI 4 + Tailwind | Given | — |
| Data store | **Postgres 18 + Prisma 7** (`@prisma/adapter-pg`, `prisma migrate`) | Chosen by owner. Native arrays/JSON, CHECK constraints, real concurrency for scheduler + API | SQLite + Drizzle (original proposal) |
| Validation | zod schemas in `shared/`, used by API and forms | One source for types and validation | — |
| Human auth | `CHRONOS_AUTH_METHODS` = `password`, `discord` or both. Password: scrypt via `nuxt-auth-utils`. Discord: OAuth (`identify` scope) via `nuxt-auth-utils`, **link-only** (an admin sets the Discord ID, or a logged-in user links on /account; unknown Discord accounts are rejected). Sessions: sealed cookie keyed by `NUXT_APP_SECRET`. **Break-glass**: `bun scripts/recover.ts <user>` on the host prints a single-use 15-min login link, works whatever methods are on, creates the first admin if none exist | Host shell access is already full trust, so recovery needs no extra secret and leaves no permanent backdoor password | Env-var master password (permanent backdoor); open Discord sign-up |
| Human authz | Roles `admin` / `operator` / `viewer`, each mapping to a fixed scope set | Same scope check for humans and tokens | Per-resource ACL for users (YAGNI) |
| Machine auth | Service accounts + tokens `chr_<32B base64url>`. Stored as sha256 (unique) + 12-char display prefix, shown once, revocable, with optional expiry and optional resource restriction | High-entropy tokens need no slow hash. Lookup is by hash; the prefix is only for display | Hashing tokens with argon2: slow per request and adds no security |
| Template model | **Template = compose.yml with `${VAR}` placeholders + variable/form spec + metadata.** Values are stored per stack and passed as env to `docker compose`. Compose does the interpolation, so there is no compiler | Your lean, but simpler: compose already does templating. "Eject" = switch to editing raw compose | Pterodactyl-style eggs with install scripts: a second runtime path |
| Server installs | Rely on images that install themselves: `itzg/minecraft-server` (TYPE=PAPER), `itzg/mc-proxy` (TYPE=VELOCITY), `eclipse-temurin` + jar for Husk. Optional one-shot `init` service with `service_completed_successfully` | No install engine to build | Custom installer containers |
| Servers vs stacks | **One entity: `stack`**. A "server" is a stack whose template has `kind: server` and marks a `primaryService` (console, files, power) | One runtime path, one table | Separate server model |
| Compose driver | **Shell out to the `docker compose` v2 CLI** (pinned in the panel image) with `--format json`. Use dockerode for container ops (attach, logs, stats, exec, signals) | The CLI is the reference implementation of compose-spec (depends_on, healthchecks, profiles, networks). Reimplementing it is months of work | Compose against the Engine API directly |
| Console (M2) | **SSE + POST**: output is the logs SSE stream (500 lines of history), input is `POST .../console {command}` which writes one line to stdin through a short Docker attach (`stdin_open` + `tty`, `StdinOnce=false`). Single line, no control characters, every command audited | Same auth and `requireScope` as every other endpoint, no second auth path for WS upgrades; attach works through the socket proxy | WebSocket (crossws) |
| Logs (M1) | **SSE** (`createEventStream`) from `docker compose logs -f` | One-way, reuses cookie/token auth and `requireScope` unchanged; EventSource reconnects by itself. WS stays for the bidirectional console (M2) | WS for logs too |
| Scheduler | In-process **croner**. Schedules in Postgres, loaded on boot. Per-stack mutex. Missed runs are skipped and logged | Single process, no broker | BullMQ/Redis, system cron |
| Secrets | AES-256-GCM in Postgres, key from `CHRONOS_MASTER_KEY` (32 B base64). Decrypted only into the child-process env of `docker compose`. Write-only in UI/API | No extra service. Never written to disk in plaintext | Vault (heavy), `.env` files on disk |
| Backups | Files: `tar` + gzip streamed by the panel from the bind dir. Postgres: `docker exec pg_dump -Fc`, stdout piped to a file. Stored in `BACKUP_ROOT/<stack>/`, sha256 recorded. S3 later via restic | No extra deps, restore is simple | restic from day 1: more moving parts before needed |
| Socket containment | **wollomatic/socket-proxy** (regex allowlist per method+path) + **compose policy linter** + panel never mounts the socket itself | See §2 Security | Raw socket in the panel |
| Ports | Panel allocates from `CHRONOS_PORT_RANGE`. Unique per (node, port, proto) in DB, checked against `docker ps` | Ports only (confirmed) | Traefik (later, optional) |
| Package mgr / tests | Bun. Vitest (unit + integration against real Docker), Playwright (one e2e smoke per slice) | Boring, fast | Jest |

## 2. Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS + WS, cookie| P
  CI[CI / agents] -->|Bearer chr_ token| P
  subgraph P[chronos container uid 1000]
    UI[Nuxt UI pages] --> API[Nitro API /api/v1 + WS]
    API --> AUTH[auth + requireScope + audit]
    API --> SVC[services: stacks, templates, schedules, backups]
    SCH[croner scheduler] --> SVC
    SVC --> ND{{NodeDriver}}
    SVC --> DB[(Postgres)]
  end
  ND --> LD[LocalDriver]
  LD -->|docker compose CLI + dockerode, tcp| SP[socket-proxy allowlist]
  SP --> DE[Docker Engine]
  LD --> FS[(DATA_ROOT, same path in and out)]
  ND -.later.-> RA[chronos-agent: LocalDriver behind h3 + token]
```

**Boundaries**
- `NodeDriver` (TS interface, `server/node/driver.ts`) is the **only** code that touches Docker or the filesystem. Methods: `compose.{up,down,pull,ps,config,logs}`, `container.{attach,logs,stats,signal,exec,inspect}`, `files.{list,stat,read,write,mkdir,move,remove,upload,download}`, `backup.{archive,restore,pgDump}`. Every path argument is relative to a stack root.
- `useNode(nodeId)` returns the driver. v1 always returns `LocalDriver`. A remote agent later = `RemoteDriver` (HTTP + WS client) talking to `chronos-agent`, which hosts the same `LocalDriver`.
- Services never import dockerode, `child_process` or `fs` directly (enforced by an ESLint `no-restricted-imports` rule outside `server/node/`).

**Filesystem layout (host = container path)**
`DATA_ROOT=/srv/chronos/data`: `stacks/<slug>/compose.yml` (written on deploy) and `stacks/<slug>/volumes/<service>/...` (bind mounts). `BACKUP_ROOT=/srv/chronos/backups`. Compose project name `chr-<slug>`, with labels `chronos.stack=<id>`.

**Security (socket containment)**
1. The panel never mounts `docker.sock`. Only `socket-proxy` does. The panel reaches it over an internal network as `DOCKER_HOST=tcp://socket-proxy:2375`.
2. Proxy allowlist: `_ping, version, info, containers/*, images/create|json|*/json, networks/*, volumes/*, exec/*, events`. Deny: `swarm, nodes, services, secrets, configs, plugins, build, session, system/df, auth, commit`.
3. **Compose linter** (`server/services/lint.ts`, run on every save and deploy, via `docker compose config --format json` for the normalized model). Reject: `privileged`, `network_mode: host`, `pid/ipc: host`, `devices`, `cap_add` outside an allowlist, `security_opt` with `unconfined`, `userns_mode: host`, `build`, bind sources outside `DATA_ROOT/stacks/<slug>/`, any mount of `docker.sock`, `/`, `/etc`, `/proc`, `/sys`, and `container_name` (it breaks namespacing).
4. `stack.unsafe=true` skips the linter. Only `admin` can set it, and it is audited.
5. File API: resolve with `realpath`, require the prefix `stackRoot + sep`, refuse symlinks that escape (lstat each segment on write), set a per-request upload size cap, and keep dotfiles visible but never `compose.yml` outside the compose endpoints.
6. An audit row for every mutating request, scheduler action and auth event (login, failure, token use with `lastUsedAt`).
7. **Residual risk: `stack:deploy` on a stack with `unsafe` set amounts to root on the host.** This is documented, and the scope is never granted to tokens by default.

## 3. Data model (Prisma, Postgres)

| Entity | Key fields |
|---|---|
| `user` | id, username (unique), passwordHash? (null = no password login), role → `role.name`, resourceIds[] (stacks the user may see; empty = all), disabledAt?, createdAt |
| `role` | name (PK, immutable), description, scopes[], builtin. Seeded: admin (always every scope, locked), operator, viewer |
| `invite` | id, hash (sha256 of the link token), role, resourceIds[], note, createdBy?, expiresAt, usedAt?, usedBy? |
| `user_identity` | id, userId, provider ('discord'), subject (Discord id), displayName, lastLoginAt. Unique (provider, subject) and (userId, provider) |
| `recovery_code` | id, hash (sha256, unique), userId, expiresAt, usedAt? |
| `service_account` | id, name, description, createdBy→user, disabledAt? |
| `api_token` | id, ownerType (user/service_account), ownerId, name, prefix (unique), hash, scopes json[], resourceIds json[]?, expiresAt?, lastUsedAt?, revokedAt?, createdAt |
| `node` | id, name, kind (local/agent), url?, tokenHash?. Seeded with `local` |
| `template` | id, slug, name, kind (server/stack), version, source (builtin/user), spec yaml: `{variables[{key,label,type,default,required,secret,options,pattern}], compose, primaryService?, consoleMode (attach/none), ports[{var,proto}], configFiles[], backupPaths[], pgService?}` |
| `stack` | id, slug (unique), name, kind, nodeId, templateId?, templateVersion?, ejected bool, composeYaml, primaryService?, desiredState, unsafe bool, createdAt, updatedAt |
| `stack_var` | stackId, key, value (plaintext or `enc:v1:` ciphertext), isSecret. PK (stackId, key) |
| `port_allocation` | nodeId, port, proto, stackId, kind (`var` template port variable / `extra` added on the Ports panel / `compose` published in a raw compose file), varKey (variable key, service name for compose, empty for extra), purpose (extra: what it is for). Unique (nodeId, port, proto): one stack per host port and protocol, also while that stack is stopped |
| `schedule` | id, stackId, name, cron, tz, action (restart/command/redeploy; backup_files/backup_pg in M5), params json {service?, command?}, retention {keepLast, keepDays} (M5), enabled, lastRunAt, nextRunAt |
| `job_run` | id, scheduleId?, stackId, action, trigger (schedule/manual/api), actorType, actorId, status (queued/running/success/failed/skipped), startedAt, finishedAt, output (last 64 KB) |
| `backup` | id, stackId, scheduleId?, jobRunId, kind (files/pg_dump), target (local), path, sizeBytes, sha256, pinned bool, status, createdAt |
| `audit_event` | id, at, actorType (user/token/scheduler/system), actorId, action, resourceType, resourceId, result (ok/denied/error), ip, detail json |

Sessions: sealed cookie with no table. Each request re-checks `user.disabledAt`.

## 4. API surface (`/api/v1`, cookie or `Authorization: Bearer`)

Scopes: `server:{power,console,files:read,files:write}` act on a stack's services (console, files, power). `stack:{read,create,edit,deploy,secrets,delete,unsafe}`, `schedule:{read,write,run}`, `backup:{read,create,restore,delete}`, `template:{read,write}`, `admin:{users,tokens,audit}`.
Roles live in the `role` table. Seeded: viewer = all `*:read` + `server:files:read`. operator = everything except `admin:*`, `stack:unsafe`, `template:write`. admin = all, always (also scopes added later), not editable. New scopes are not added to operator/viewer automatically.
A token's effective scopes = token scopes ∩ owner's role scopes (service accounts: the token scopes alone). Stack access: a user's `resourceIds` and a token's intersect (both empty = all; disjoint = none).
No escalation: creating or editing a role, an invite, a user (role, stack access, password, disable, delete) or a service-account token needs the actor to hold every scope and stack involved, including the target user's current ones.

| Resource | Verbs | Scope |
|---|---|---|
| `/auth/methods`, `/auth/login`, `/auth/logout`, `/auth/recover` | GET, POST, POST, POST | public / — / session / one-time code |
| `/auth/discord` (not under /api) | GET (OAuth start + callback; links if logged in) | public |
| `/me` | GET | any principal |
| `/account`, `/account/password`, `/account/identities/:provider` | GET, PUT, DELETE (refuses to remove the last usable login) | session |
| `/account/profile` | PUT `{displayName, locale: en|de}` (also the first-sign-in step; updates the session) | session |
| `/users`, `/users/:id` | GET POST PATCH DELETE (`role`, `resourceIds`; only within the editor's own scopes and stacks) | admin:users |
| `/roles` | GET (all roles, scopes, user count) / POST `{name, description, scopes}` | any principal / admin:users |
| `/roles/:name` | PATCH `{description?, scopes?}` (admin locked) / DELETE (custom, unused) | admin:users |
| `/invites` | GET / POST `{role, resourceIds, expiresInDays 1-30, note}` (returns the URL once) | admin:users |
| `/invites/:id` | DELETE (revoke an open invite) | admin:users |
| `/auth/invite` | GET `?token=` (valid? role, login methods) / POST `{token, username, password}` (creates the user, signs in; password method only). Discord: `/auth/discord?invite=<token>`. Rate-limited like login | public |
| `/service-accounts[/:id]` | GET POST PATCH DELETE | admin:tokens |
| `/tokens` (own), `/service-accounts/:id/tokens` | GET POST, DELETE `/:id` (revoke) | session / admin:tokens |
| `/oauth/register`, `/oauth/token`, `/.well-known/oauth-*` | MCP client sign-in (OAuth 2.1, see "MCP server for agents"); public | — |
| `/oauth/authorize` (GET, POST) under `/api/v1` | consent page data / decision → redirect URL with code | session |
| `/mcp` | MCP Streamable HTTP (stateless, JSON). Bearer only | per tool |
| `/tokens/:id/renew` | POST: expiry = now + 90 days, same token value. Session only (a token can't extend itself); 409 if revoked or never expiring | session (own) / admin:tokens |
| `/templates[/:slug]` | GET (built-ins from `server/assets/templates/*.yaml`; custom templates later) | template:read |
| `/stacks` POST `{template, values, extraPorts?, internalPorts?, networks?}` | Creates from a template: values validated against the spec (422 with per-field issues), ports allocated, secrets generated if empty (`generateFormat: key32` = 32 random bytes in base64), `extraPorts` `[{port?, protocol, purpose}]` added to the primary service | stack:create (+ stack:secrets if the template has secrets) |
| `/stacks/:id/values` | PUT (template stacks: form values; empty secret = keep; template ports re-allocated, extra ports kept) | stack:edit |
| `/stacks/:id/ports` | POST `{port?, protocol, purpose}`: extra port on the primary service, host port = container port (also env `CHRONOS_PORT_1..n` in port order) via `chronos.override.yml`; port left out = first free in `CHRONOS_PORT_RANGE`; 409 `port_taken` if another stack holds it or a container outside the stack publishes it; 409 `no_primary` without a primary service. `/stacks/:id/ports/:port` PATCH `{protocol, purpose}`, DELETE `?protocol=` (extra ports only). Applies on the next Up / Redeploy | stack:edit |
| `/stacks/:id/internal-ports` | PUT `{keys}`: template port variables that publish no host port (the override replaces the service's `ports` with `!override`, or `!reset []` when none are left). Going internal frees the `PortAllocation`; going public allocates again (stored value if free). Raw compose: remove the entry instead | stack:edit |
| `/networks` | GET (shared networks + member stacks the caller can see) / POST `{name}` (creates the Docker network `chr-net-<name>`, internal bridge) | network:read / network:write |
| `/networks/:name` | DELETE (409 `network_in_use` while a stack lists it or a container is still attached) | network:write |
| `/stacks/:id/networks` | PUT `{networks}`: every service (except `network_mode` ones) joins each shared network via the override, aliased `<slug>-<service>`, the primary (or only) service also `<slug>`. Networks are external there and re-created before up if missing. Raw compose may not name any `chr-*` network but its own (linter) | stack:edit + network:write |
| `/stacks` | GET / POST (from template+vars or raw compose; raw compose: every published host port must be free, 409 `port_taken`, and is recorded as a `compose` allocation; also on every compose PATCH) | stack:read / stack:create |
| `/stacks/:id` | GET / PATCH (name, compose, vars) / DELETE (`?purge=data`) | stack:read / stack:edit / stack:delete |
| `/stacks/:id/vars` | GET (secrets masked) / PUT | stack:read / stack:edit (+stack:secrets for secret keys) |
| `/stacks/:id/secrets` | GET `{slug, configured, own: [{key, sharedWith}], shared: [{slug, name, key}], files: [{path, writable}], env: [{name, ref}]}` (names only) | stack:read |
| `/stacks/:id/secrets/shares` | PUT `{key, stackIds}` (which stacks may use this stack's secret var `key`) | stack:secrets |
| `/stacks/:id/secrets/files` | PUT `{files: [{path, writable}]}` (files under volumes/ rendered on start) | stack:secrets |
| `/stacks/:id/secrets/env` | PUT `{env: [{name, ref}]}`: env vars of the primary service filled from a secret (`ref` = `<stack>/<VAR>`, own or shared) on Up. The override (`chronos.secrets.yml`) lists only the names; values reach `compose up` as child env. 422 for reserved names (`PATH`, `COMPOSE_*`, `DOCKER_*`...) or names of stack variables or custom env on the primary; 409 `no_primary` / `secret_files` if a ref isn't usable | stack:secrets |
| `/stacks/:id/eject` | POST: detaches from the template. Compose keeps its `${VAR}` references and values become plain stack variables (secrets stay sealed rather than being written into compose text) | stack:edit |
| `/stacks/:id/{up,down,pull,redeploy}` | POST | stack:deploy |
| `/stacks/:id/ps` | GET (services, state, ports, health) | stack:read |
| `/node/stats` | GET (host CPU %, cores, memory, data-root disk; read from /proc, so the whole machine even inside the container) | node:read |
| `/status` | GET (containers of every visible stack, keyed by stack id; one Docker call, drives the strip board and system bar) | stack:read |
| `/events` | GET, SSE (empty `change` message after every successful non-GET audited write; the UI refetches its loaded data) | browser session |
| `/usage` | GET `{[stackId]: {cpu: number[], mem: number[]}}`: CPU % (100 = one core) and memory bytes, sampled by the panel every 15 s, last 10 minutes, in memory (restart = empty) | stack:read |
| `/stacks/:id/services/:svc/{start,stop,restart,kill}` | POST | server:power |
| `/stacks/:id/kill` | POST: `compose kill` for every service (synchronous) | server:power |
| `/stacks/:id/services/:svc/logs` | GET, SSE (`?tail=&follow=`) | stack:read |
| `/stacks/:id/services/:svc/console` | POST `{command}` (output via logs SSE) | server:console |
| `/stacks/:id/services/:svc/stats` | GET, SSE (CPU %, memory, net, ~1/s) | stack:read |
| `/stacks/:id/files?path=&area=` | GET list / DELETE (recursive). `area` = `volumes` (default) or `staged` (needs staging on, else 409 `staging_disabled`); all file endpoints below take it too (query, or in the body for mkdir/move). In `volumes`, `.staged/` is denied (403 `path_denied`); audit detail gets `area: 'staged'` | server:files:read / server:files:write |
| `/stacks/:id/files/content?path=&area=` | GET download (always `attachment`, `application/octet-stream`, `nosniff`, CSP sandbox) / PUT raw body (streamed, temp file + rename, 2 GiB cap) | server:files:read / server:files:write |
| `/stacks/:id/files/mkdir`, `/files/move` | POST `{path, area?}` / `{from, to, area?}` (move never overwrites) | server:files:write |
| `/stacks/:id/files/extract` | POST `{path, dest?, area?}`: unpacks a zip / tar / tar.gz (detected by content) into `dest` (an existing folder, default the archive's) as a job, 202 + JobRun (`extract`). Replaces existing files; skips (and logs) entries leaving `dest`, links and `.staged`; caps 20 GiB written / 100k entries. 404 / 403 / 400 before the job | server:files:write |
| `/stacks/:id/files/chunk?path=&area=&upload=&offset=&last=` | PUT one piece of a chunked upload (raw body), for files a proxy would refuse in one request (Cloudflare: 100 MB). Appends to a hidden `.<name>.chronos-upload-<id>` next to the target (skipped by staged apply); `last=1` renames it over the target. Wrong offset: 409 `upload_offset` with `size` (resume); offset 0 starts over. 2 GiB cap; audited once (`files.write`, `chunked`) | server:files:write |
| `/stacks/:id/files/fetch` | POST `{url, path, area?}`: downloads an https URL to `path` as a job, 202 + JobRun (`fetch`). Only public addresses: every resolved IP checked and pinned per connection (no DNS rebinding), each of up to 5 redirects checked again; no credentials in the URL; 2 GiB cap. Query string left out of log and audit (`files.fetch`) | server:files:write |
| `/stacks/:id/staged` | GET `{count, files: [{path, action: replace\|delete}], conflicts}` (409 `staging_disabled` when staging is off) / DELETE discards the whole staged area (204, audit `stack.staged.discard`, allowed with staging off) | server:files:read / server:files:write |
| `/stacks/:id/staging` | PUT `{enabled}` (409 `staged_files` when turning off while files are staged) | stack:edit |
| `/schedules` | GET (all visible schedules + stack name, soonest first) | schedule:read |
| `/stacks/:id/schedules[/:sid]` | GET / POST PATCH DELETE | schedule:read / schedule:write |
| `/stacks/:id/schedules/:sid/run` | POST (202 JobRun, 409 if busy) | schedule:run |
| `/stacks/:id/runs`, `/runs/:id` | GET (job history; a run's output) | stack:read |
| `/stacks/:id/env` | PUT `{env: {service: {NAME: value}}}`: custom plain env per compose service (replaces the map), merged last into `chronos.override.yml` (wins over template env and JVM_OPTS; `$` escaped). 422 `invalid_env` for bad names, `CHRONOS_PORT_n`, names already secret env on the primary, unknown services, >100 vars, values >4096 chars. Applies on the next Up / Redeploy (a restart keeps the container's env). Stack DTOs carry `env` and `services` | stack:edit |
| `/stacks/:id/resources` | PUT `{cpus, memoryMb, options?}` (null = unlimited; options = memoryReservationMb, swapMb, oomKillDisable, cpuShares, restart, stopSignal, stopGraceSeconds, logMaxSizeMb, logMaxFiles, jvmOpts; omitted = keep) | stack:edit |
| `/stacks/:id/backups` | GET (`{items, kinds, offsite}`; `offsite` = a repository is set up) / POST (`{kind, offsite?}`, 202 JobRun) | backup:read / backup:create |
| `/stacks/:id/backups/:bid` | GET download / DELETE / PATCH pin | backup:read / backup:delete |
| `/stacks/:id/backups/:bid/restore` | POST (202 JobRun; pulls the off-site copy first when the local file is gone) | backup:restore |
| `/stacks/:id/backups/:bid/offsite` | POST (202 JobRun): upload this backup to the off-site repo | backup:create |
| `/offsite` | GET / PUT (`{repository: s3:https://host/bucket/path, accessKeyId, secretAccessKey?, password?, region?}`) / DELETE | admin:offsite |
| `/offsite/test` | POST: connect, create the repository if missing | admin:offsite |
| `/audit` | GET (filter actor, resource, from/to) | admin:audit |

Errors: h3 `createError` shape `{statusCode, statusMessage, data:{code,...}}` with HTTP 400/401/403/404/409/422. Long operations (up, pull, backup, restore) return `202 {runId}`, and their output streams over `/runs/:rid` (WS) or can be polled.

## 5. Repo layout

```
Chronos/
  CLAUDE.md  docs/PLAN.md
  deploy/              # docker-compose.yml (prod: panel + postgres + socket-proxy), .env.example
  docker-compose.yml   # dev infra (postgres + socket-proxy on localhost)
  panel/               # Nuxt app: own package.json, bun.lock, Dockerfile
    app/               # pages/, components/, layouts/, middleware/, utils/
    server/
      api/v1/...       # file routes, thin: zod parse -> requireScope -> prisma/service -> audit
      node/driver.ts   # NodeDriver interface
      node/local/      # dockerode (+ compose CLI from M1). Only place allowed to touch Docker/fs
      plugins/         # bootstrap: secret check, seed node, first admin
      utils/           # prisma, principal (requireScope), audit, tokens, users
      generated/       # Prisma client (gitignored)
    shared/utils/      # scopes + roles (auto-imported in app and server)
    prisma/            # schema.prisma, migrations/
    test/unit/
  agent/               # later: chronos-agent
```

The ready-to-paste CLAUDE.md is the repo-root `CLAUDE.md`.

## 6. Roadmap (vertical slices, one agent session each)

| M | Slice | Delivers | Acceptance | Tests |
|---|---|---|---|---|
| **M0** ✅ | Skeleton + auth + deploy | Nuxt 4/Nuxt UI app shell, Postgres + Prisma migrations, env admin bootstrap, login/logout, users CRUD, service accounts + tokens UI (shown once), `requireScope`, audit table + `/audit` list, Dockerfile, deploy compose with socket-proxy, `GET /api/v1/node/ping` via driver (Docker version) | `docker compose up` in `deploy/`, then log in, then a "Docker OK" badge. A created token with `stack:read` gets 200 on `/me`, a revoked one gets 401, a missing scope gets 403. Audit rows exist for each step | unit: token hash, scope intersection (crypto moves to M1 with secrets). API smoke via curl. Playwright e2e deferred to M6 |
| **M1** ✅ | Raw compose stacks | Create a stack from a pasted compose + env/secret vars, linter with inline errors, up/down/pull/redeploy, `ps` table, per-service logs (WS), service start/stop/restart/kill, delete (+purge) | Deploy an OpenObserve compose from the UI and reach it on its port. A linter rejects `privileged` and a bind to `/etc`. A secret never appears in GET responses or on disk (grep DATA_ROOT) | unit: linter table tests (≥15 cases). int: up/ps/down an `nginx:alpine` stack against real Docker |
| **M2** ✅ | Templates + game servers + console | Template spec loader, built-ins (Paper, Velocity, Husk, Postgres, OpenObserve; later Valkey, silofs), variable form generated from the spec, port allocation, eject, console WS (history + attach input), stats WS (CPU/mem/net sparkline) | Create Paper from the template via the form only. Console shows boot, `say hi` works, stop is graceful (world saved). Two servers get distinct ports. Eject shows the resolved compose | unit: template spec zod, port allocator. int: attach roundtrip with `alpine sh -c 'cat'`. e2e: create template stack form |
| **M3** ✅ | File manager + config editor | Tree/list, Monaco-lite editor (`@guolao/vue-monaco-editor` or CodeMirror 6) for text, upload (multipart, streaming), download, mkdir/rename/delete, "Config" shortcuts from the template's `configFiles` | Edit `server.properties`, restart, and the change takes effect. Path traversal (`../`, absolute, symlink to `/etc`) returns 403 and is audited | unit: pathGuard fuzz table. int: symlink escape attempt on a real temp dir |
| **M3.5** ✅ | SFTP | SSH/SFTP server in the panel process (`ssh2`, the only new dependency) on `CHRONOS_SFTP_BIND` (opt-in, empty = off; e.g. `127.0.0.1:2022`). Uploads always write a new file via temp + rename (no append or resume); access is checked at login, so a revoked token keeps an open session until it disconnects. Login `<username>.<stack-slug>` with the panel password, or an API token as password (the path for Discord-only users). Needs `server:files:read`, writes need `server:files:write`; token resource restrictions apply. Every operation goes through `NodeDriver.files` (same `pathGuard`, same volumes/ root); no shell, exec or port forwarding. Host key generated on first start, stored sealed in the DB. Failed logins rate-limited and audited; writes audited like the web file manager | FileZilla/WinSCP: list, upload, download, rename, delete on a Paper stack. Wrong stack or missing scope is refused at login. `../`, absolute paths and symlink escapes are denied. Disabled user or revoked token is cut off at login | unit: username parsing, auth table (password/token/scope/disabled). int: ssh2 client against the server on a temp dir |
| **M4** ✅ | Schedules + run history | Schedule CRUD (5-field cron + IANA timezone, next-5-runs preview via croner, client-side), actions restart/command/redeploy, run-now, job_run list with output and trigger, per-stack mutex (timer fires on a busy stack record a `skipped` run; run-now gets 409). Saving a schedule also needs the action's own scope (restart: server:power, command: server:console, redeploy: stack:deploy) so `schedule:write` cannot escalate. Missed runs while the panel is down are audited as `schedule.missed`, not caught up | A "say tick" every minute appears in the console. Overlapping runs give `skipped`. A disabled schedule never fires. Next runs survive a panel restart | unit: schedule service with fake clock. int: command action via attach |
| **M5** ✅ | Backups + restore + retention + resource budget | backup_files (tar.gz of `volumes/`; the template's `backup.files` lists excluded paths and console hooks: save-off / save-all flush, wait for the save line, save-on), backup_pg (`pg_dump -Fc` via exec, user/db from the template's `backup.pg` variables), manual + scheduled, retention prune per schedule (keepLast/keepDays, pinned exempt), download, restore (files: stop, extract to tmp, swap, start, excluded paths kept; pg: `pg_restore --clean --if-exists` via exec stdin). **Resource budget**: per-stack CPU + memory limits (stack Resources panel, applied as `deploy.resources.limits` in a panel-generated `chronos.override.yml` on the primary service, or on every service when there is none); optional node budget `CHRONOS_BUDGET_CPUS` / `CHRONOS_BUDGET_MEMORY`: when set, Up/redeploy refuse a stack without limits or one that would push the running stacks over budget; overview shows allocated vs budget (or host). Allocation counts the saved limits of stacks with a running container, so an edit shows before the next deploy applies it. Files are written to `<id>.part` and renamed when complete; sha256 is taken while streaming. Backup files outlive a stack purge (last resort); ceiling: a file tar cannot read (other uid, mode 600) fails the backup; a root helper container would lift that | Back up a world, break a file, restore, server boots with the original data. pg_dump of a seeded DB restores to the same row count. Retention leaves exactly N. With a budget of 2 CPUs, a second 1.5-CPU stack is refused | unit: retention table, budget check, override generation. int: tar roundtrip and checksum, pg dump/restore with `postgres:18-alpine` |
| **M6** ✅ | Hardening + polish | Audit UI filters, token expiry/`lastUsedAt` UI, rate limit on login, CSP headers, dark mode check, docs/README, CI pipeline (lint, typecheck, unit, int with Docker service). Done: login + recovery limited per IP (20) and per username (10) failures in 10 min, 429 + `Retry-After`, audited; `CHRONOS_TRUST_PROXY` for X-Forwarded-For. Security headers on every response, nonce CSP on pages (no inline script without the nonce). Nitro preset `node-server` run by Bun (the `bun` preset buffered whole request bodies and dropped the client IP). Times render in the browser's zone during SSR (`chronos_tz` cookie). `docs/INSTALL.md`, README, `.github/workflows/ci.yml` (check job, then fresh install + API smoke). Playwright e2e (`test/e2e/`): UI sign-in + welcome, overview without console errors (CSP/hydration), a stack through create, linter refusal, Up, files, backup, schedule, Down and run history, audit filters, language switch, phone-width overflow on list pages | Security checklist §2 verified by tests. Fresh-host install doc works end to end | e2e smoke across all slices |
| **M7** ✅ | Off-site backups + hardening | One restic repository on S3, set in the panel (secrets sealed): backups and schedules can send copies there, restore pulls a missing local file back, deletes and retention forget snapshots. File manager stops following symlinks (`O_NOFOLLOW` walk). Login rate limit in Postgres | Backup, delete local file, restore from S3 | MinIO round trip | — |
| **M8** ✅ | UI redesign ("Option D") | Navy/sky theme (IBM Plex), icon rail + top bar with breadcrumbs and caution/fault pills, account menu (language, settings, sign out). Overview: KPI cards with sparklines, needs-attention list, recent activity, filterable stack cards. Stacks table with filter chips. Stack page: header with status, meta and power group; tabs Console (+ stats, next up), Files, Services, Configuration (settings/variables, resources, compose), Schedules (+ run history), Backups (table, off-site). Global Schedules (all schedules + per-stack manager) and Backups (per stack + off-site settings) pages; Access with Users / Roles (read-only matrix) / API tokens / Service accounts tabs | Every page renders without console or hydration errors, phone width has no horizontal overflow | e2e updated (18 + new pages in the overflow check) | — |
| later | OIDC (nuxt-auth-utils OIDC provider, group→role map), Traefik ingress, `chronos-agent` + RemoteDriver | — | — | — |

### Backlog from the Option D design (shown in the mockup, no backend yet)

Left out of M8 on purpose. Each needs schema/API work before the UI:

- ~~**Secret sharing**~~ ✅: a stack's secret vars can be shared with other stacks (`SecretShare`). `${secret:<stack>/<VAR>}` in a listed secret file (`SecretFile`) is filled in on Up / Start / Restart into a tmpfs volume (`chronos_secrets`) and bind-mounted over the original via `chronos.secrets.yml` (read-only, or writable: then a RAM copy of the file's whole folder is mounted when the folder has only plain files, so apps that save by temp file + rename work; changes made inside the container are lost on the next start). Disk, SFTP and backups keep the placeholder. The panel refills the tmpfs on boot and starts containers that failed on the missing mount (exit 126–128; Docker reports 127 and creates an empty directory, which the refill replaces). "Insert secret" in the file editor. Secret env (`SecretEnv`): a shared secret as an env var of the primary service (e.g. Paper's `PAPER_VELOCITY_SECRET`), names in the override, values only as compose child env on Up. Not in compose files (own secret vars already work there as `${VAR}`); no rendered compose preview.
- ~~**More resource controls**~~ ✅: `Stack.resourceOptions` (OOM kill toggle, swap, memory reservation, `cpu_shares`, json-file log rotation, `JVM_OPTS` on the primary, restart policy, stop signal and grace period) goes into `chronos.override.yml`. CPU quota is the existing CPU limit (compose refuses both); the JVM heap stays the template's Memory setting.
- ~~**Editable roles**~~ ✅: `Role` table (enum migrated in place), matrix editor on the Roles tab (ticks save at once), custom roles, escalation guard. The session cookie carries the role's scopes for the UI and is rewritten when they change.
- ~~**Invite links + per-user stack access**~~ ✅: `User.resourceIds` (empty = all) applies to sessions, the user's tokens and SFTP; stacks a limited user creates are added. One-time invite links (7 days default) with role + stack access, accepted with a password or Discord; single use in one transaction.
- ~~**Stack-level Kill**~~ ✅: `POST /stacks/:id/kill` (server:power), in the header's More menu.
- ~~**Per-stack CPU/memory sparklines**~~ ✅: a Nitro plugin samples running stack containers every 15 s (one-shot stats; CPU from counter deltas), keeps 10 minutes in memory; `GET /usage`; two sparklines per running card.
- ~~**Token "Renew 90d"**~~ ✅: `POST /tokens/:id/renew`, button on tokens that expire.

### MCP server for agents (built)

Goal: AI agents (Claude Code, Claude Desktop, other MCP clients) operate Chronos through the same scopes, stack limits and audit trail as people. The user signs the agent in through the browser; the agent never sees a password or a long-lived manual token.

**Transport.** Streamable HTTP at `/mcp` on the panel (same origin, same TLS). Bearer access token on every request. No stdio variant: the panel is the server.

**Sign-in (OAuth 2.1, the MCP authorization flow).** The panel is both the MCP resource server and the authorization server.
1. Unauthenticated `/mcp` request returns 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource"` (RFC 9728).
2. The client reads `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` (RFC 8414).
3. Client registration: Client ID Metadata Documents (client id = HTTPS URL of its metadata) and Dynamic Client Registration (RFC 7591) for clients that only do that. Registered clients are rows, `redirect_uris` validated exactly (loopback ports may vary, per RFC 8252).
4. Authorization code + PKCE S256 only. `/oauth/authorize` opens in the user's browser: normal panel login (password, Discord, whatever `CHRONOS_AUTH_METHODS` allows; no new login path), then a consent page: client name and redirect host, scopes (pre-ticked from the request, capped by the user's role), stacks (capped by the user's stack access), lifetime (default 30 days). `resource` parameter required and checked (RFC 8707), so a token is only valid for this panel's `/mcp`.
5. `/oauth/token` issues a short access token (1 h) and a rotating refresh token (one use, reuse revokes the whole grant).

**Storage and checks.** A grant is an `ApiToken` row of kind `oauth` (client id, user, scopes, resourceIds, expiry, refresh hash), so `resolvePrincipal`, role capping, stack narrowing, `lastUsedAt`, revocation and the audit actor work unchanged. The Tokens page lists them as "Connected agents" with revoke. `stack:unsafe`, `admin:*` and `stack:secrets` are admin-level for agents: never advertised in `scopes_supported` or pre-ticked; the user ticks them in a separate box and confirms with a second click, and the consent POST refuses them without `confirmElevated`.

**Tools** (each one calls the same service code as the HTTP handlers, with `requireScope` / `loadStack` on the token's principal, and is audited with `via: 'mcp'`):
| Tool | Scope | Notes |
|---|---|---|
| `list_stacks`, `stack_status` | stack:read | `/status` + usage history; `stack_status` adds the staged plan (`GET /staged`) when staging is on and the sign-in has server:files:read, else `staged: null` |
| `service_logs` | stack:read | tail N lines, no follow |
| `console_command` | server:console | returns the next lines of output |
| `power` (start/stop/restart/kill), `deploy` (up/down/pull/redeploy) | server:power / stack:deploy | deploy starts a job and polls it; `destructiveHint` on stop/kill/down |
| `read_file`, `list_files`, `write_file` | server:files:read / write | through `useNode().files`; text only, size cap; secret files show placeholders; `area: staged` reads/writes the staged files (staging on; an empty `<path>.del` deletes that file or whole folder first, so `world.del` plus `world/...` swaps in a fresh folder) |
| `extract_archive` | server:files:write | `POST files/extract`, waits like `deploy`; destructive (replaces files) |
| `fetch_url` | server:files:write | `POST files/fetch`, waits like `deploy`; destructive (replaces the file) |
| `upload_file` | server:files:write | base64 (8 MiB decoded per call) to `PUT files/content`, or in pieces with an upload id to `PUT files/chunk`; a wrong offset names where to continue; destructive |
| Skills (`skills/list`, `skills/get`, `skill://<name>/SKILL.md`) | any agent token | Agent Skills (SEP-2640) from `server/assets/skills/<name>/SKILL.md`: how to operate stacks and files. Also readable as resources by 2025-era clients |
| `list_backups`, `create_backup`, `restore_backup` | backup:* | restore marked destructive |
| `list_schedules`, `run_schedule` | schedule:read / run | |
| `list_templates`, `create_stack` | template:read / stack:create (+ stack:secrets for templates with secrets) | templates only, no raw compose (that stays in the UI); `extraPorts` adds ports to the primary service; does not start the stack. Added 2026-12-05 |
| `add_port`, `remove_port` | stack:edit | extra ports only (template / compose ports change through their settings); remove is destructive |
Resources: stack compose (secrets masked) and the template list. No tool returns secret values.

**Built (2026-12-04).**
- Discovery: `/.well-known/oauth-protected-resource` (also `/mcp` suffixed) and `/.well-known/oauth-authorization-server`. CORS `*` on these, `/oauth/register`, `/oauth/token` and `/mcp` (no cookies there).
- `/oauth/register`: DCR for public clients; stores nothing, the client id is the registration signed with an HKDF key from the master key. Redirect URIs: https, or http to loopback (port may change later).
- Client ID Metadata Documents (`client_id_metadata_document_supported`): a client id that is an https URL is fetched on the consent page (https, public addresses only, no redirects, 5 s, 5 KB, cached 5 min); the document must name itself as `client_id` and list only redirect URIs DCR would accept. The consent page shows the publishing site next to the self-chosen name. Ceiling: the address is checked before the fetch resolves again (DNS rebinding window).
- `/oauth/authorize` is a panel page (login with `?next=` first, password or Discord), consent data and decision via `GET/POST /api/v1/oauth/authorize` (session only). Codes: 60 s, one use, in process memory.
- `/oauth/token`: code + PKCE S256 + exact redirect + client, then an `ApiToken` row `kind=oauth` (`clientIdHash`, `clientHost`, `grantExpiresAt`); refresh rotates, presenting the previous refresh token revokes the grant (audit `oauth.refresh_reused`).
- Agent tokens only work on `/mcp` (else 401). `/mcp` tools call the REST handlers in-process with the caller's token plus a per-process key (`x-chronos-mcp`), so scopes, stack limits, path guard and audit are the handler's own. Manual API tokens work on `/mcp` too.
- Tools: `list_stacks`, `stack_status`, `service_logs`, `list_files`, `read_file`, `list_backups`, `list_schedules`. Tokens page labels agent rows and hides Renew for them.
- Step 3 tools: `power` (start/stop/restart/kill a service; kill without service = whole stack), `deploy` (up/pull/redeploy/down), `console_command` (sends one line, returns the log lines after it), `write_file` (text, 1 MiB), `create_backup`, `restore_backup`, `run_schedule`, `job_status`. Jobs wait up to 45 s (MCP clients time out at 60 s), then return the run id for `job_status`. `destructiveHint` on everything that can stop, overwrite or roll back; `create_backup` is additive. Later: `list_templates` + `create_stack` (template + values only; 422 field issues are passed to the agent). Log output loses terminal escapes.
- Audit: entries written by a REST handler called from `/mcp` carry `detail.via = 'mcp'` and the agent's IP (passed with the per-process key, so not spoofable from outside).
- Step 4: "Connected agents" section on the Tokens page (`AgentGrants.vue`): active sign-ins with client, return host, scopes (admin-level in amber), stacks, last used, signed-in-until, Disconnect (= revoke), and the connect command for this panel. The API token list no longer shows agent rows.
- Connect: `claude mcp add --transport http chronos <panel>/mcp`, then `/mcp` in Claude Code to sign in.

**Build.** `@modelcontextprotocol/sdk` (reason: protocol + Streamable HTTP transport; the OAuth endpoints are our own, small). Steps: OAuth tables + endpoints + consent page, then `/mcp` with read-only tools, then mutating tools, then the Connected agents UI (all built). Tests: unit tables for PKCE, redirect URIs, resource / client / redirect checks of the authorize request, scope capping, metadata URL shape, address filter and document parsing (`test/unit/oauth.test.ts`); `test/int/mcp.test.ts` against a running panel: discovery, DCR, consent (session, caps, elevated confirmation, deny), one-use codes, PKCE, exact redirect, agent token refused on REST, tool denied without its scope, refresh rotation, cross-client refresh, reuse revokes the grant; e2e drives the consent page in the browser (`access.spec.ts`). Not covered: a live CIMD fetch (needs a public https host).

## 7. Risks and open questions

| Item | Impact | Default |
|---|---|---|
| OIDC dropped from v1; Discord instead | Original "Decided" item changed | Identities live in `user_identity`, so OIDC is another provider row later |
| Discord outage or misconfiguration locks everyone out | No login | Host-side `recover` script works regardless of `CHRONOS_AUTH_METHODS`. The panel refuses to start if Discord is enabled without credentials |
| `stack:deploy` with `unsafe` ≈ host root | Escape from containment | Linter on by default, `unsafe` admin-only + audited, never in default token scopes |
| Compose CLI needs endpoints the proxy denies | Deploy failures | M0 integration test runs `compose up/pull/down` through the proxy. Adjust the allowlist there, not ad hoc |
| Same-path bind convention (`DATA_ROOT` identical inside/outside) | Compose resolves bind paths in the panel, and Docker resolves them on the host | Enforced at boot: the panel checks a marker file via a throwaway container mount. Fail fast if it is missing |
| File ownership (itzg runs uid 1000) | Files the panel writes are unreadable | The panel runs as uid 1000 and the data root is chowned 1000 by the install doc. Templates set `UID/GID=1000` |
| Secrets visible in `docker inspect` env | Readable by anyone with Docker access on the host | Accepted for a single trusted host. Docker secrets require swarm |
| `CHRONOS_MASTER_KEY` loss | All secrets unrecoverable | Startup refuses to run without the key. The install doc says to store it offline |
| Husk jar source | Template can't self-install | Template var `HUSK_JAR_URL` (downloaded by the init service), or upload via file manager |
| Copying a live Postgres data dir | Corrupt backups | Postgres backups only via pg_dump. The files backup excludes services that set `pgService` |
| Docker Desktop dev: port 2375 (Docker's own TCP endpoint) and Windows reserved ranges are taken | Dev proxy is published on 127.0.0.1:12375 |
| Docker creates missing bind sources as root | Panel (uid 1000) can't manage or purge them | Panel pre-creates bind dirs before `up`; purge falls back to a root `alpine` helper container bound only to the stack dir. Files written by containers as other uids (postgres 999, root) get a clear 403 `permission_denied` in the file manager; game templates run as 1000:1000. A root helper write path can come later if needed |
| Compose escape routes beyond the obvious | Host file read / panel secret leak | Raw-YAML pass rejects `env_file`, `include`, `extends.file`, `build` before the CLI runs. The compose process gets only stack vars + PATH/DOCKER_HOST (no panel env). Linter also rejects `container:` namespaces, `volumes_from container:`, volume `driver_opts`, the panel's networks |
| Socket proxy bind check ignores Windows paths | Dev on Docker Desktop only; the panel linter still applies | Production paths are `/...` and are enforced (verified: `/etc` bind 403) |
| Port held by a host process (not a container) | Allocator can't see it (panel runs in its own network namespace); `up` fails with Docker's "port is not available", shown in the run output | Change the port in Settings. Template ports left empty take the default if free, else the next free port in `CHRONOS_PORT_RANGE` |
| Ejected template stacks | No upgrade path from template changes | One-way by design; ejecting is explicit and audited |
| File manager root | Writing the stack dir would let `server:files:write` add `.env` (compose interpolates it after the linter ran) or edit `compose.yml` past the linter | Root is `stacks/<slug>/volumes/` only. Binds outside `./volumes/` in raw stacks are not browsable |
| Symlink race in the file manager | A container process could swap a checked directory for a symlink between check and use | Fixed: symlinks are never followed. On Linux every step opens the next directory with `O_NOFOLLOW` relative to the already-open parent (`/proc/self/fd/<fd>/<name>`, Node's stand-in for `openat`). Links can be listed, renamed and deleted, not entered. Remaining window: inside a recursive delete |
| Login rate limit | Brute force on web, recovery and SFTP logins | Counted in Postgres (`LoginFailure`), so restarts don't reset it and replicas share it. Valkey was considered: same result plus a container to run |
| Console input via attach | dockerode sends attach options as a request body; after the hijack the daemon forwarded those bytes into stdin | Dial with an empty body (`Content-Length: 0`), verified 0 leaks over repeated commands |
| Single process: a scheduler crash takes down the panel | Downtime | Acceptable at this scale. The container has `restart: unless-stopped` |
