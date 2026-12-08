# Deleting Postgres data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete a login's schema/database together with the login, and delete databases/schemas no Chronos login owns, from the Databases tab.

**Architecture:** One pure rule `dropIssue` plus two SQL builders in `server/utils/pg-sql.ts`; three thin handlers use them (`dropData` on the existing login delete, two new DELETE endpoints); `pg.get` exposes `droppable` flags the UI reads.

**Tech Stack:** Nuxt 4 / Nitro on Bun, zod, vitest, Nuxt UI, @nuxtjs/i18n.

**Spec:** `docs/superpowers/specs/2026-12-08-pg-drop-data-design.md`

## Global Constraints

- Every handler: `loadStack(event, 'stack:edit')` + `requireScope(event, 'database:write', stack.id)`, then `audit(...)` (enforced by `test/unit/security.test.ts`).
- Errors: `createError({ statusCode, statusMessage, data: { code } })`; refused drops are 409 `protected`, unknown names 404 `not_found`.
- Never droppable: the stack's main database (`pg.db`), `postgres`, `public`; anything a Chronos login (mode `schema`/`database` in `loginsOf`) owns by name.
- Identifiers always through `ident()`. Database drops: `DROP DATABASE … WITH (FORCE);` as its own statement (no transaction), run connected to `pg.db`.
- Every UI string via `t('db.…')`, added to both `i18n/locales/en.json` and `de.json`; no `@` or `|` in messages.
- Orphan drops are not exposed over MCP. `delete_db_login` gets `dropData`.

## Review Focus

- A login whose data drop fails after the role was dropped: the leftover must show up as droppable (role deleted first, so the schema/database is superuser-owned and no longer a login's). Pinned in Task 2's int test by checking the list after the delete.
- An app still connected to a login's database: `WITH (FORCE)` must still drop it. Pinned in Task 2 (the handed-off app stack is running during the drop).
- Names with uppercase or `-` from restores: `ident()` quoting must hold; `dropIssue` looks names up in the inventory instead of applying `PG_NAME`. Pinned in Task 1 unit test.
- Dropping a database named like the superuser or the main database by a different case (`Haven` vs `haven`): only exact match counts, Postgres names are case-sensitive when quoted. Pinned in Task 1.
- Double click / stale list: dropping a name that is already gone answers 404, not 422. Pinned in Task 2.

---

### Task 1: Drop rules and SQL

**Files:**
- Modify: `panel/server/utils/pg-sql.ts`
- Test: `panel/test/unit/pg-sql.test.ts`

**Interfaces:**
- Produces:
  - `dropSchemaSql(name: string): string` → `DROP SCHEMA "<name>" CASCADE;`
  - `dropDatabaseSql(name: string): string` → `DROP DATABASE "<name>" WITH (FORCE);`
  - `dropIssue(kind: 'database' | 'schema', name: string, inv: PgInventory, home: string): { code: 'not_found' | 'protected', message: string } | null`

- [ ] **Step 1: Write the failing tests** in a new `describe('drop rules', …)`, with an inventory fixture: databases `haven` (main), `postgres`, `app1` (owner `app1`, a database login), `Old-Restore` (owner `haven`); schemas `public`, `svc` (owner `svc`, a schema login), `leftover` (owner `haven`); roles `haven` (superuser), `app1`, `svc` (login).
  - `it('refuses the main database, postgres, public and login data; allows leftovers', …)` table-driven:
    `['database','haven'] → protected`, `['database','postgres'] → protected`, `['database','app1'] → protected` (message names the login), `['database','Old-Restore'] → null`, `['database','HAVEN'] → not_found`, `['database','nope'] → not_found`, `['schema','public'] → protected`, `['schema','svc'] → protected`, `['schema','leftover'] → null`.
  - `it('drop SQL quotes names and forces database drops', …)`: `dropDatabaseSql('Old-Restore')` === `'DROP DATABASE "Old-Restore" WITH (FORCE);'`; `dropSchemaSql('a"b')` === `'DROP SCHEMA "a""b" CASCADE;'`.

- [ ] **Step 2: Run, expect FAIL** — `cd panel && bunx vitest run test/unit/pg-sql.test.ts` → "dropIssue is not a function" (or import error).

- [ ] **Step 3: Implement** the three functions in `pg-sql.ts` next to `rollbackLoginSql`. `dropIssue` checks existence in `inv.databases`/`inv.schemas` first (exact match), then the fixed names, then `loginsOf(inv, home)` for a `database`/`schema` login with that name.

- [ ] **Step 4: Run, expect PASS** — same command.

- [ ] **Step 5: Commit** — `git add panel/server/utils/pg-sql.ts panel/test/unit/pg-sql.test.ts && git commit -m "feat(db): rules for dropping databases and schemas"`

### Task 2: API — dropData on login delete, drop endpoints, droppable flags

**Files:**
- Modify: `panel/server/api/v1/stacks/[id]/pg/logins/[name].delete.ts`
- Create: `panel/server/api/v1/stacks/[id]/pg/databases/[name].delete.ts`
- Create: `panel/server/api/v1/stacks/[id]/pg/schemas/[name].delete.ts`
- Modify: `panel/server/api/v1/stacks/[id]/pg.get.ts`
- Modify: `docs/PLAN.md` (§4 table rows near lines 136 and 250)
- Test: `panel/test/int/pg-api.test.ts`

**Interfaces:**
- Consumes: Task 1's `dropIssue`, `dropSchemaSql`, `dropDatabaseSql`.
- Produces (HTTP):
  - `DELETE /api/v1/stacks/:id/pg/logins/:name?dropData=1` → `{ name, envRemoved, dropped: 'schema' | 'database' | null }`
  - `DELETE /api/v1/stacks/:id/pg/databases/:name` → `{ name }`; `DELETE …/pg/schemas/:name` → `{ name }`
  - `GET /api/v1/stacks/:id/pg` adds `databases[].droppable: boolean` and `schemas: { name, owner, droppable }[]`

- [ ] **Step 1: Write the failing int tests** in `pg-api.test.ts` before `cleanup`:
  - `it('delete with dropData removes the login and its database while the app is connected', …)`: create a database login handed to the app stack, redeploy the app, `DELETE …/pg/logins/<n>?dropData=1` → 200 with `dropped: 'database'`; `GET …/pg` has no database `<n>` and no login `<n>`.
  - `it('drops leftover databases and schemas, refuses protected ones', …)`: via `shIn`, `psql -c 'CREATE DATABASE "Left-<tag>"'` and `CREATE SCHEMA left_<tag>`; `GET …/pg` shows both `droppable: true` and the main database `droppable: false`; DELETE each → 200, a second DELETE → 404; `DELETE …/pg/databases/<main db>` → 409; `DELETE …/pg/schemas/public` → 409.

- [ ] **Step 2: Run, expect FAIL** — `cd panel && CHRONOS_PG_IT=1 CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=… bun --bun vitest run test/int/pg-api.test.ts` → 404 on the new routes / `dropped` undefined.

- [ ] **Step 3: Implement.**
  - Login delete: read `dropData` with `getValidatedQuery` (`z.object({ dropData: z.enum(['0','1']).optional() })`); take the login's `mode` from `loginsOf` before deleting; run the existing role deletion first, then `dropSchemaSql`/`dropDatabaseSql` (so a failed drop leaves superuser-owned data that is droppable as a leftover). Audit detail gains `dropped`.
  - New endpoints: router param `name` (length 1–63, else 400 `invalid_name`); `pgInventory`; `dropIssue` → 404/409 with its message; `pgRun`; `audit` actions `pg.database.drop` / `pg.schema.drop`, `detail: { name }`.
  - `pg.get`: map flags with `!dropIssue(kind, name, inv, pg.db)`.
  - PLAN §4: add the two routes and the `dropData` query to both tables.

- [ ] **Step 4: Run, expect PASS** — same int command, plus `bunx vitest run test/unit/security.test.ts`.

- [ ] **Step 5: Commit** — `git add -A panel/server/api/v1/stacks docs/PLAN.md panel/test/int/pg-api.test.ts && git commit -m "feat(db): drop a login's data, leftover databases and schemas"`

### Task 3: Databases tab UI

**Files:**
- Modify: `panel/app/components/DatabasesPanel.vue`
- Modify: `panel/i18n/locales/en.json`, `panel/i18n/locales/de.json` (`db.*`)

**Interfaces:**
- Consumes: Task 2's `pg.get` shape and DELETE routes.

- [ ] **Step 1: Login delete dialog** — a `UCheckbox` bound to `dropData` (reset with `confirmName`), label `db.dropData` ("Also delete its schema/database. The data is lost; make a pg backup first."). With it checked, the confirm button calls `?dropData=1`. Update `db.deleteHint` to say the data stays unless the box is ticked.
- [ ] **Step 2: Drop buttons** — trash `UButton` (neutral ghost, like the login one) on rows with `droppable`; a new `db.schemas` list under Databases with name, owner. One shared confirm `UModal` (type the name) for database/schema drops: title `db.dropTitle` ("Delete {kind} {name}?"), hint `db.dropHint` ("Everything in it is lost. Make a pg backup first. Type the name to confirm."), toasts `db.dropped` / `db.dropFailed`. Wrap the modal in the same `canEdit` gate.
- [ ] **Step 3: Verify** — `cd panel && bun run typecheck && bun run lint && bun run test` all green (i18n parity test included). Manual: on a dev postgres stack, drop a leftover schema and a login with its data in the browser.
- [ ] **Step 4: Commit** — `git commit -am "feat(ui): delete databases, schemas and login data in the Databases tab"`

### Task 4: MCP dropData

**Files:**
- Modify: `panel/server/routes/mcp.ts` (`delete_db_login`, ~line 441)
- Modify: `panel/server/assets/skills/chronos-stacks/SKILL.md` (line 28)
- Test: `panel/test/int/mcp.test.ts` only if an existing `delete_db_login` test exists to extend; otherwise the unit suite's skill test suffices.

- [ ] **Step 1:** Input schema gains `dropData: z.boolean().default(false).describe('Also delete its schema/database (data is lost)')`; pass `query: dropData ? { dropData: '1' } : undefined`. Description: data stays unless `dropData`.
- [ ] **Step 2:** SKILL.md line: `delete_db_login` keeps the data unless `dropData` (then it is gone): both only on the user's explicit request.
- [ ] **Step 3: Verify** — `bun run typecheck && bun run lint && bun run test`; run `test/int/mcp.test.ts` against the dev panel → all pass.
- [ ] **Step 4: Commit** — `git commit -am "feat(mcp): delete_db_login can drop the login's data"`
