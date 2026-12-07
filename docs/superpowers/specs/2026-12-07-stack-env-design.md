# Custom env vars on stacks + persistent data for the Discord bot template

## Intent

Template stacks can only set the env vars their template declares (plus secret env and `JVM_OPTS`). Bots and apps
need extra plain settings (`LOG_LEVEL`, `DATA_DIR`, feature flags) without ejecting the stack to raw compose.
Trigger: the Discord bot (jda-bot template, v1.10.0) needs `DATA_DIR` pointing at a folder that survives restarts.

## Goals

1. Any stack (template or raw) can have custom plain env vars per service, set in the UI, the API and over MCP.
2. The jda-bot template ships a persistent data folder and `DATA_DIR` pointing at it.

## Non-goals

- Chronos-managed named Docker volumes. `./volumes/...` binds already persist across down/redeploy/image updates and
  are visible in the file browser, SFTP and backups; named volumes would be invisible to all three.
- Secret values in custom env. Secrets keep going through secret env (`SecretEnv`, sealed, `stack:secrets`).
- Env for one-off containers, build args, `env_file`.

## Anti-goals

- A custom value silently losing to another Chronos source with no error (secret env, extra-port vars).
- Values containing `$` being interpolated by compose.
- A stale service name in the stored env breaking `compose up`.

## Approaches

- **A, chosen: write into `chronos.override.yml`.** Stored on the stack, merged into each service's `environment:`
  by `resourceOverride`, which already carries `JVM_OPTS` and the `CHRONOS_PORT_n` vars. Compose merges override
  `environment` maps over the service's own, so custom values win over the template's. One place, already rewritten on
  every start and settings save.
- B: a generated `chronos.env` file plus `env_file:` in the override. Same effect, one more file to keep in sync, and
  compose still interpolates `$` in env files. No gain.
- C: templates declare more variables. Only covers keys a template author foresaw; not custom.

## Design

### Data

`Stack.env Json @default("{}")`, shape `{ [service: string]: { [NAME: string]: string } }`. Migration adds the column.
Parsed with a zod schema (`stackEnvSchema`) that falls back to `{}` like `optionsOf` does for a row that no longer parses.

### Rules (pure, `server/utils/env-rules.ts`, table-driven unit tests)

- Name: `^[A-Za-z_][A-Za-z0-9_]{0,127}$`.
- Reserved and refused: `CHRONOS_PORT_<n>` (extra ports set these); any name that is a secret env name when the service
  is the primary service (chronos.secrets.yml would win, see anti-goals).
- Allowed to override template env, including `JVM_OPTS`: custom env is applied after the options block, so it wins.
- Value: string, up to 4096 chars, no NUL. Line breaks allowed (YAML quotes them).
- Limits: up to 100 vars per stack in total.
- Service must exist in the stack's compose when saving (422 `unknown_service`). On override writing, services no
  longer in the compose are skipped (compose would otherwise create an imageless service and fail).
- `$` in values is written as `$$` so compose passes it through literally.

The reverse check: `secrets/env.put.ts` also refuses a secret env name already set as custom env on the primary service.

### Override

`resourceOverride` gains an `env` argument (`Record<service, Record<name, value>>`, already filtered to existing
services, `$` escaped). For each service, `environment` = `{ ...JVM_OPTS / CHRONOS_PORT_n, ...custom }`. The header
comment mentions Environment.

### API

`PUT /api/v1/stacks/:id/env`, body `{ env: { [service]: { [NAME]: value } } }` (replaces the whole map; an empty
service map is dropped). `loadStack(event, 'stack:edit')`, rules above, update the row, rewrite the override via
`writeCompose` (same as `resources.put.ts`), `audit` action `stack.env` with detail = names per service, never values.
Returns `toStackDto`, which now includes `env`. Applies on the next Up / Redeploy (`compose restart` keeps a container's env; corrected after the final review). PLAN §4 gets the row.

### UI

`EnvPanel.vue` on the stack page next to Resources / Ports / Networks: one row per var (service select, defaulting to
the primary service, name, value), add/remove rows, save. Hint: "Run Up or Redeploy to apply. Use secret env for
tokens and passwords." i18n en/de.

### MCP

Tool `set_env` (`stack`, `service?` defaulting to the primary, `env` record, `replace?`). Without `replace`, it merges
into that service's current map (an empty string value removes a name); it calls the REST handler through `api()`.
`chronos-stacks` skill gets a short "Environment" part, pointing tokens to secret env.

### jda-bot template (version 2)

Mount `./volumes/data:/data`, set `DATA_DIR: /data`. Existing jda-bot stacks keep their compose (stacks copy it on
create); they can add the mount by recreating, or `DATA_DIR` via custom env plus a folder under `app/`.

## Calls made after the builder check

- Env covers every compose service, not only `limitTargets` (which is just the primary when one is set):
  `stackOverride` reads the service names from the compose itself.
- Stale rows (service removed by a compose edit or eject) stay stored, are skipped when writing the override and show in
  the panel marked "not in compose" so they can be deleted. No pruning on compose save.
- If a custom name and a secret env name collide anyway (primary service changed later), secret env wins:
  chronos.secrets.yml is the last compose file. Saves check both ways.
- `$` → `$$` applies to custom env only; `jvmOpts` keeps refusing `$`. Verified with `docker compose config`
  in an int test.
- Reserved for custom env: only `CHRONOS_PORT_<n>`. Container env does not reach compose's own child env, so the secret
  env list (`COMPOSE_*`, `PATH`, stack var keys) does not apply; overriding `PATH` in a container is the user's choice.
- Scope `stack:edit`: it can already change compose-relevant settings; env stays inside the container.
- MCP `set_env` reads the current env through `GET /stacks/:id` (DTO has `env`), merges, then `PUT`s.

## Left to the builder

Exact component layout, test file names, error message wording.
