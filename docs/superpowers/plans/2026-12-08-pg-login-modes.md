# Postgres login types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a login that takes over an existing database, or owns new schemas in an existing database, so `haven_dev` and `discord_bot` need no manual SQL.

**Architecture:** Pure SQL builders and rules in `server/utils/pg-sql.ts`; `POST /pg/logins` gains `adopt` and mode `schemas`; schemas-mode roles are marked with `COMMENT ON ROLE 'chronos:schemas:<db>'`, which `loginsOf` reads from the inventory.

**Tech Stack:** Nitro on Bun, zod, vitest, Nuxt UI, @nuxtjs/i18n.

**Spec:** `docs/superpowers/specs/2026-12-08-pg-login-modes-design.md`

## Global Constraints

- Branch `feat/pg-login-modes` builds on `feat/pg-drop-data` (PR #1): `dropIssue`, `dropData` exist.
- Names: login and schema names pass `pgNameIssue`; the target database is looked up exactly in the inventory.
- Marker: `chronos:schemas:<database>` exactly; anything else in a comment is ignored.
- `adopt` only for a database owned by the superuser, not `pg.db`, not `postgres`.
- `schemas`: 1 to 8 names, unique, none existing in the target database.
- Hand-off URL unchanged (`connectionUrl`), with `database` = the login's database.
- Every UI string in `en.json` and `de.json`.

## Review Focus

- `adopt` on a database owned by another login or by a non-superuser role: 409, nothing changed. Pinned in Task 1 unit test.
- Schemas mode where one schema name already exists in the target database: 422 before any SQL runs. Pinned in Task 2 int test.
- A role whose comment was edited by hand to `chronos:schemas:postgres` or to a missing database: reported as `other`, never deletable through Chronos with `dropData`. Pinned in Task 1 unit test.
- Deleting a schemas login with `dropData` while the bot is connected to `haven_dev`: `DROP OWNED BY` waits on locks; acceptable, documented. Not tested.
- Leftover check: schemas owned by any Chronos login are not droppable on their own. Pinned in Task 1 unit test.

---

### Task 1: Rules and SQL

**Files:**
- Modify: `panel/server/utils/pg-sql.ts`
- Test: `panel/test/unit/pg-sql.test.ts`

**Interfaces:**
- Produces:
  - inventory `roles[].comment: string | null` (`shobj_description(oid, 'pg_authid')` in `inventorySql`, nullable in `inventorySchema`)
  - `PgLogin.mode: 'schema' | 'database' | 'schemas' | 'other'`
  - `adoptDatabaseSql(name: string, verifier: string): string`, `rollbackAdoptSql(name: string, superuser: string): string`
  - `createSchemasLoginSql(name: string, verifier: string, database: string, schemas: readonly string[]): string`
  - `dropOwnedSql(name: string): string` → `DROP OWNED BY "<name>";`
  - `adoptIssue(name: string, inv: PgInventory, home: string, superuser: string): string | null`
  - `schemasMarker(database: string): string` → `chronos:schemas:<database>`
  - `dropIssue` additionally protects schemas whose owner is a Chronos login of any mode.

- [ ] **Step 1: Failing tests** (table-driven where marked):
  - `loginsOf` with roles carrying comments: `chronos:schemas:game` + existing `game` → `{ mode: 'schemas', database: 'game' }`; `chronos:schemas:postgres` → `other`; `chronos:schemas:missing` → `other`; `hello` → `other`.
  - `adoptIssue` table: superuser-owned `game` → null; `app` (main) → issue; `postgres` → issue; owned by login `x` → issue; missing → issue.
  - `createSchemasLoginSql('bot', v, 'game', ['bridge', 'discord'])`: one `BEGIN;`/`COMMIT;`, contains `GRANT CONNECT ON DATABASE "game" TO "bot";`, `CREATE SCHEMA "bridge" AUTHORIZATION "bot";`, `CREATE SCHEMA "discord" AUTHORIZATION "bot";`, `COMMENT ON ROLE "bot" IS 'chronos:schemas:game';`, password only as `:'pw'`.
  - `adoptDatabaseSql('game', v)`: `CREATE ROLE "game" LOGIN PASSWORD :'pw';`, `ALTER DATABASE "game" OWNER TO "game";`, `REVOKE CONNECT ON DATABASE "game" FROM PUBLIC;`.
  - `dropIssue('schema', 'bridge', …)` with `bridge` owned by a schemas login → `protected`.
- [ ] **Step 2:** `cd panel && bunx vitest run test/unit/pg-sql.test.ts` → FAIL.
- [ ] **Step 3:** Implement in `pg-sql.ts`.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** `git commit -m "feat(db): rules for taking over a database and schemas logins"`

### Task 2: API and MCP

**Files:**
- Modify: `panel/server/api/v1/stacks/[id]/pg/logins.post.ts` (body: `adopt: z.boolean().default(false)`, `mode` adds `'schemas'`, `database: z.string().max(63).optional()`, `schemas: z.array(z.string().max(63)).min(1).max(8).optional()`; refine: `schemas` mode needs both; `pgNameIssue` for the login skips the database name when `adopt`; schemas checked against `pgNameIssue` plus the schemas of the target database (`pgRun(stack, pg, inventorySql, database)`); run the SQL with `db = database` for schemas mode; rollbacks per mode; `database` in the answer and hand-off = the login's database)
- Modify: `panel/server/api/v1/stacks/[id]/pg/logins/[name].delete.ts` (`dropData` for `schemas` runs `dropOwnedSql` in the login's database before the role deletion; answer `dropped: 'schemas'`)
- Modify: `panel/server/routes/mcp.ts` (`create_db_login`: `mode` adds `'schemas'`, `adopt`, `database`, `schemas`; description), `panel/server/assets/skills/chronos-stacks/SKILL.md`, `docs/PLAN.md` §4 (`/pg/logins` rows)
- Test: `panel/test/int/pg-api.test.ts`

**Interfaces:**
- Consumes: Task 1 builders, `adoptIssue`, `loginsOf` modes.
- Produces: `POST /pg/logins` `{ name, mode: 'schema'|'database'|'schemas', adopt?, database?, schemas?, password?, targetStackId?, envName? }` → `{ name, mode, database, password?, redeploy }`.

- [ ] **Step 1: Failing int tests** before `cleanup`:
  - `it('takes over a superuser-owned database', …)`: `psql -c 'CREATE DATABASE game_<tag>'`; POST `{ name: 'game_<tag>', mode: 'database' }` → 422; with `adopt: true` → 200 `database: 'game_<tag>'`; login listed with mode `database`; `psql` as the new login with its password creates a table in `public`.
  - `it('creates a schemas login in another database, handed to the app', …)`: POST `{ name: 'bot', mode: 'schemas', database: 'game_<tag>', schemas: ['bridge', 'discord'], targetStackId: app.id }` → 200; listed as `{ mode: 'schemas', database: 'game_<tag>' }`; redeploy both; from the app `psql "$DATABASE_URL" -Atc "create table bridge.t(x int); select current_database()"` → `game_<tag>`; POST again with `schemas: ['bridge']` and another name → 422.
  - `it('deletes a schemas login with its data', …)`: DELETE `…/logins/bot?dropData=1` → `dropped: 'schemas'`; `bridge` gone from `game_<tag>`.
- [ ] **Step 2:** `CHRONOS_PG_IT=1 CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=… bun --bun vitest run test/int/pg-api.test.ts` → new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → all pass; `bunx vitest run test/unit/security.test.ts` → pass.
- [ ] **Step 5:** `git commit -m "feat(db): take over a database, schemas logins in an existing database"`

### Task 3: Databases tab

**Files:**
- Modify: `panel/app/components/DatabasesPanel.vue`, `panel/i18n/locales/en.json`, `panel/i18n/locales/de.json`

- [ ] **Step 1:** Mode select adds "Schemas in a database" (`db.modeSchemas`); with it, a `USelect` of `info.databases` minus `postgres` (`db.inDatabase`) and a `UInput` for comma-separated schemas (`db.schemaNames`), sent as a trimmed array. Database mode shows a `UCheckbox` `db.adopt` ("Take over the existing database {name}") when the typed name equals a database owned by `info.superuser`. Rows show `t('db.mode_schemas')`. Hint text mentions the new type.
- [ ] **Step 2:** `cd panel && bun run typecheck && bun run lint && bun run test` → green.
- [ ] **Step 3:** `git commit -am "feat(ui): new login types in the Databases tab"`
