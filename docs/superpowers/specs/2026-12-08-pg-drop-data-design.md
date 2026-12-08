# Deleting Postgres data from the Databases tab

**Why:** Logins can be deleted today, but their schema/database stays (owned by the superuser), and leftovers
(restored or hand-made databases and schemas) can't be removed from the panel at all.

## Goals
- Deleting a login can also delete its data (its schema or database). Off by default.
- Databases and schemas no Chronos login owns can be deleted from the Databases tab.

## Non-goals
- Schemas inside databases other than the stack's main one (the inventory only sees the main one).
- Dropping orphans over MCP.
- Forcing a backup before a drop (the dialog points to pg backups).

## Anti-goals
- Never drop the stack's main database, `postgres`, templates, `public`, `pg_*`, `information_schema`.
- Never drop a Chronos login's schema/database on its own (the login would become `other` and undeletable).

## Approaches
1. **Chosen:** `dropData` option on the existing login delete + `DELETE /pg/databases/:name` and
   `DELETE /pg/schemas/:name` for unowned ones. Fits the REST layout; login + data go in one step.
2. A standalone drop for everything, login data included. Rejected: dropping a login's data first leaves a login
   `loginsOf` no longer recognises, so the panel refuses to delete it.

## Design
- `pg-sql.ts` (pure, unit-tested): `dropSchemaSql`, `dropDatabaseSql` (`WITH (FORCE)`), and
  `dropIssue(kind, name, inv, home, logins)` returning why a database/schema may not be dropped, or null.
  Used by the endpoints and (through `pg.get` flags) by the UI.
- `DELETE /pg/logins/:name?dropData=1`: the existing role deletion first, then schema login → `DROP SCHEMA …
  CASCADE` in the main database; database login → `DROP DATABASE … WITH (FORCE)` (own statement, no transaction).
  Role first, so a failed drop leaves superuser-owned data that shows up as a droppable leftover.
- New endpoints: `loadStack(stack:edit)` + `database:write`, `dropIssue` check (409 `protected`), run, `audit`
  (`pg.database.drop` / `pg.schema.drop`).
- `pg.get` returns `schemas` of the main database and a `droppable` flag on databases and schemas.
- UI (`DatabasesPanel.vue`): checkbox in the login delete dialog; delete buttons on droppable databases and a new
  Schemas list; type-the-name confirm; en/de keys.
- MCP `delete_db_login` gets `dropData` (destructive); skill doc updated. PLAN §4 updated.
- Tests: table-driven unit tests for `dropIssue` and the SQL; int test in `pg-api.test.ts`.

Left to the builder: exact i18n wording, layout of the Schemas list.
