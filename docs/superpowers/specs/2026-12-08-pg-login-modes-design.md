# More Postgres login types: take over a database, schemas in an existing database

**Why:** The Haven game server and Discord bot share the database `haven_dev` on `haven-postgres`. The game login
`haven_dev` must own that (already existing, superuser-owned) database; the bot login `discord_bot` must own the
schemas `bridge` and `discord` inside it. Today `create_db_login` can only make a schema named after the login in the
stack's main database, or a brand-new database, so both logins need manual SQL and then show up as "created
elsewhere" (not deletable, not handed off).

## Goals
- Database login that **takes over an existing database** of the same name, if the superuser owns it.
- New login type **schemas**: a login owning a list of new schemas in an existing database of the stack.
- Both are Chronos logins: listed with their database, handed to a stack as `DATABASE_URL`
  (`postgres://login:password@<stack>-<service>:5432/<database>`, the existing format), deletable, with `dropData`.

## Non-goals
- Grants between logins. Decided: the bot's Flyway migrations grant the game login what it needs (`${gameLogin}`
  placeholder); Chronos only creates logins and schemas.
- Taking over a database owned by another login, or adopting existing schemas.
- Other URL formats (JDBC). Both apps read the postgres URL.

## Approaches
- **Chosen:** extend `POST /pg/logins` (`adopt` flag for database mode, new mode `schemas` with `database` +
  `schemas`); mark schemas-mode roles with `COMMENT ON ROLE` (`chronos:schemas:<database>`), so the record lives in
  Postgres and survives without a Chronos table.
- A Prisma table of logins (rejected): drifts from the cluster after restores and manual changes; name/comment
  detection already works for the other modes.

## Design
- Take over (`mode: 'database', adopt: true`): allowed only when the database exists, is not the main database or
  `postgres`, and is owned by the superuser. SQL: `CREATE ROLE`, `ALTER DATABASE x OWNER TO x`,
  `REVOKE CONNECT ON DATABASE x FROM PUBLIC`. Rollback: owner back to the superuser, drop the role. Without `adopt`,
  an existing database name stays a 422 as today. `loginsOf` already treats it as mode `database`.
- Schemas (`mode: 'schemas', database, schemas: [1..8 names]`): database must exist and not be `postgres`; schema
  names pass `pgNameIssue` and must not exist in that database. SQL, connected to `database`, in one transaction:
  `CREATE ROLE`, `GRANT CONNECT ON DATABASE`, `CREATE SCHEMA s AUTHORIZATION x` each, `COMMENT ON ROLE x IS
  'chronos:schemas:<database>'`. Rollback: `DROP OWNED BY` in that database, drop the role.
- Inventory: roles carry their comment; `loginsOf` reports `{ mode: 'schemas', database }` for a role whose comment
  matches `^chronos:schemas:(<db name>)$` and whose database exists. Schema names listed for the UI come from a
  per-database query only when shown (`schemas` of the login's database, owner = the login).
- Delete: unchanged path (reassign + drop owned in every database, then the role). `dropData` for schemas mode runs
  `DROP OWNED BY x` in its database first. `dropIssue`: a schemas login's schemas in the main database are protected
  like schema-mode ones.
- UI: mode select gains "Schemas in a database" (database select of existing non-system databases + comma-separated
  schemas); database mode gains the take-over checkbox when the name matches a superuser-owned database. Login rows show
  mode and database. MCP `create_db_login` gets `adopt`, `database`, `schemas`; skill doc and PLAN §4 updated.
- Tests: table-driven unit tests for the new SQL builders, comment parsing and validation; `pg-api` int test creating
  both kinds, connecting with the handed-off URL, and deleting with `dropData`.

Left to the builder: wording, layout of the extra fields.
