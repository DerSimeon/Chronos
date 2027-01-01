# Upgrading Chronos

Chronos runs from one file, `deploy/docker-compose.yml`, with settings in `deploy/.env`. Upgrading restarts the panel. Game server containers keep running, but the console, schedules and backups pause until the panel is back, usually within a minute.

## Versions

`CHRONOS_VERSION` in `.env` selects the image tag (`ghcr.io/dersimeon/chronos`):

| Value | Tracks |
|---|---|
| `latest` | every commit on `main` that passed CI |
| `1.1` | the newest `1.1.x` patch release |
| `1.1.0` | exactly one release, never changes |

On a server you care about, pin a release (`1.1.0`) or a minor line (`1.1`). Upgrade by changing the value. Releases are listed at https://github.com/DerSimeon/Chronos/releases: read the notes for every version you skip.

## Before you upgrade

1. Back up the database. Migrations run when the panel starts and only go forward, so this dump is your way back:

   ```sh
   cd /opt/chronos/deploy
   docker compose exec -T postgres pg_dump -U chronos -Fc chronos > chronos-$(date +%F).dump
   ```

2. Keep a copy of `.env`. It holds `CHRONOS_MASTER_KEY`, and stored secrets cannot be decrypted without it.
3. Compare `docker-compose.yml` and `.env.example` with the new version. A release can add services, volumes or settings (see "Compose file changes" below).

## Upgrade

Prebuilt image:

```sh
cd /opt/chronos/deploy
# optional: set CHRONOS_VERSION=x.y.z in .env
docker compose pull
docker compose up -d
```

From source:

```sh
cd /opt/chronos
git pull            # or: git checkout vX.Y.Z
cd deploy
docker compose up -d --build
```

## Check

```sh
docker compose ps                      # chronos, postgres, socket-proxy: running
docker compose logs chronos | tail -30 # "migrate deploy" applied or "No pending migrations", then the server start
```

Sign in. The overview should show Docker with a version, and your stacks with their state.

## Compose file changes

If you installed with curl (only the `deploy/` folder on the server), fetch the new compose file and example env for the version you upgrade to, then compare:

```sh
v=main   # or a tag such as v1.1.0
base=https://raw.githubusercontent.com/DerSimeon/Chronos/$v/deploy
cp docker-compose.yml docker-compose.yml.bak
curl -fsSL -O $base/docker-compose.yml
curl -fsSL $base/.env.example | diff .env - # lines only in the example (">") are new or changed settings
```

Copy new settings into `.env` and fill them in. A `git pull` updates the compose file for source installs, but `.env` still needs the same comparison against `.env.example`.

From 1.2.1, `docker compose up` refuses to start without `CHRONOS_MASTER_KEY` in `.env`, and the panel exits at startup if the key is not 32 bytes of base64. Earlier versions started anyway and failed on the first secret. If yours has no key yet, add one (`openssl rand -base64 32`) and store a copy offline.

From 1.3.0, a raw compose file may not name a `chr-*` network other than the stack's own (`chr-<slug>_*`). Stacks that joined another stack's network by hand keep running, but their next compose save is rejected: move them onto a shared network on the Networks page instead.

From 1.4.0, the Velocity, PostgreSQL, Valkey, OpenObserve and Silofs templates run their containers as `user: "1000:1000"`, so the panel can edit their files. Stacks created earlier keep their compose file and still write files as root (Velocity, OpenObserve) or uid 70/999 (PostgreSQL, Valkey). To switch one over, stop it, add `user: "1000:1000"` to the service in its compose file, hand the existing files to uid 1000 on the host, then start it:

```sh
chown -R 1000:1000 /srv/chronos/data/stacks/<slug>/volumes   # your CHRONOS_DATA_ROOT
```

## Rolling back

Without database migrations in between, set `CHRONOS_VERSION` back (or `git checkout` the old tag) and run the upgrade commands again.

Once a newer panel has migrated the database, the old version may not start against it. Restore the dump you made before upgrading:

```sh
docker compose stop chronos
docker compose exec -T postgres pg_restore -U chronos -d chronos --clean --if-exists < chronos-YYYY-MM-DD.dump
# set the old CHRONOS_VERSION, then:
docker compose up -d
```

Anything you changed in the panel after the upgrade (new stacks, users, schedules) is lost with the restore. Stack files under `CHRONOS_DATA_ROOT` are not touched.

## Moving from the three-file layout

Before December 2026, `deploy/` had three compose files: `docker-compose.yml`, `docker-compose.ghcr.yml` (prebuilt image) and `docker-compose.dev.yml` (dev infra). Now the prebuilt image is part of `docker-compose.yml`, and dev infra lives in the repository root. To move over:

1. Get the new `docker-compose.yml` (`git pull`, or curl as above).
2. In `.env`, delete the `COMPOSE_FILE=...` line and add `CHRONOS_VERSION=latest` (or a release).
3. Delete `docker-compose.ghcr.yml` and `docker-compose.dev.yml` if they are still there.
4. `docker compose pull && docker compose up -d` (from source: `docker compose up -d --build`).

The project name stays `chronos`, so containers, the database volume and the secrets volume are reused.

**Developers:** `bun run dev:infra` now starts the root `docker-compose.yml` as project `chronos-dev`, with a fresh database volume. First stop the old dev containers, which still hold ports 5432 and 12375: `cd deploy && docker compose stop postgres socket-proxy`. Then run `bun run dev:infra` and `bunx prisma migrate deploy`. `DEV_DATA_ROOT` and `DOCKER_GID` now go in a `.env` next to the root compose file (optional; defaults `/srv/chronos/data` and `0`).

## Staged deploys

Staging defaults to off for existing stacks; turn it on per stack (Configuration) where CI stages files (e.g. haven-dev, haven-prod). The Paper and Velocity templates create new stacks with staging on.

## Database logins (M9)

No manual steps. Things that change:

- New Postgres backups are `.pg.tar` files: the roles plus one dump per database. Older `.dump` backups still restore as before.
- Stack and template variables named `CHRONOS_DB_<NAME>_URL` are reserved for the Databases panel. A raw stack that already has one keeps it, hidden from the variable list; a custom template that declares one no longer loads until the variable is renamed.
- The new scopes `database:read` and `database:write` go to admin only. Give them to other roles under Access → Roles.
- Since 1.12.1, downloading a pg backup also needs `database:read` (the archive holds every database and the logins' password hashes). Viewers and operators keep listing and restoring them.
- Since 1.12.1, a restore loads each table as its owner; 1.12.0 pg backups restore with their roles read as data.
- Since 1.12.2, restoring a pg backup drops each database in it first and disconnects its clients (the restore then recreates it), and every object is restored by its owner. Owners without LOGIN get it for the moment their objects load, then lose it again. Restores refuse an archive whose sha256 differs from the one recorded when it was made, and pg backups without a recorded sha256. Pre-1.12 single-database dumps go through the same owner-by-owner restore (no more `--no-owner`): every role that owns objects in them must exist.

## Secret files after a host reboot (after 1.31)

Stacks that could not start after a reboot (`EACCES: permission denied, rm '/run/chronos/secrets/...'`) repair themselves. Only stacks with **writable** secret files need manual steps. Until then, a reboot can start their containers with an empty config folder:

1. If the host rebooted while such a stack was set up, remove the empty folders Docker may have left on disk under the secrets volume. The check makes sure the volume is unmounted first (your `CHRONOS_SECRETS_HOST_DIR`):

   ```sh
   docker compose stop chronos
   mountpoint /var/lib/docker/volumes/chronos_secrets/_data   # must say "is not a mountpoint"
   sudo sh -c 'rm -rf /var/lib/docker/volumes/chronos_secrets/_data/*'
   docker compose up -d
   ```

2. Run **Up** once on each of these stacks.

The first Up after the upgrade recreates the containers of every stack with secret files, even if they are running: their mounts changed.

## Read-only database queries (after 1.33)

No manual steps (one migration runs on start), and no stack needs a restart or redeploy. Queries are off until you switch them on:

1. Create a login role in Postgres that has only `SELECT` on what may be seen (`CREATE ROLE reader LOGIN NOINHERIT CONNECTION LIMIT 3;` plus `GRANT USAGE ON SCHEMA` and `GRANT SELECT`). It needs no password. Superusers, roles with CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS, and members of other roles are refused.
2. Stack → Databases tab → Read-only queries: enter the role, pick the database, save. The stack must be running.
3. The new scope `database:query` goes to admin only (admin always holds every scope); no other role, token or agent sign-in gets it. A role applies to all stacks its user can access, so make one for this (Access → Roles, e.g. `stack:read` + `database:query`) and limit the user to the stack (Access → Users).
4. The person signs their agent in again and ticks `database:query` under "Admin-level" on the consent page.

The new MCP tools are `describe_database` and `query_database`. Every query is in the audit log as `pg.query` with its SQL text. The Postgres image must have `nc` (the alpine images of the built-in templates do).

## Backups on restart and off-site retention (after 1.34)

No manual steps (one migration runs on start), and nothing changes until you switch it on. Don't upgrade the panel while a stack is restarting. New under Backups → Backup settings, per stack:

- **Back up on restart**: every restart of the primary service or the whole stack and every redeploy through Chronos stops the stack, backs up its files, applies staged files, then starts it. The stack is down for that long. Optionally at most every N hours, also dumping the databases of another stack (picking it needs `backup:create` there), and sending both off-site once the stack runs again. If the backup fails (or takes over 10 minutes), staged files are not applied, the old state starts and the job is marked failed. The stack's own database can't be dumped this way: it is stopped too.
- With it on, `POST /stacks/:id/services/:service/restart` for the primary service answers `202` with the job run (`ok: true` plus its fields) instead of waiting. Scripts that need the result poll `GET /runs/:id`.
- After such a restart a second job uploads and prunes. Until it ends, another restart of the stack is refused (409 `busy`), and a scheduled one skipped.
- **Keep off-site copies (days)**: a limit or a schedule's retention then removes only the local file; the backup stays listed as off-site only, can be restored but not downloaded, and no longer counts towards the limits. Copies past the period are removed after the stack's next backup. Set it on the database stack too: each stack's own settings apply to its backups.
- An old panel does not know off-site-only backups: after a rollback it shows them like normal ones, and its limits may remove them together with their off-site copy.

## Encrypted backup downloads (1.28)

No manual steps (one migration runs on start). New:

- Stack → Configuration → Backup recipients: age public keys (`age1...`, from `age-keygen`; the private key stays with whoever keeps the copies). Needs `stack:edit`.
- MCP tool `create_download_url`: a one-time link (15 minutes) to a finished backup, age-encrypted to those keys. Without a recipient the tool refuses; plaintext never leaves this way. The download is checked again as the agent's token, so revoking the agent kills open links.
- Scope for an agent that only keeps copies: an account (or role) with `stack:read` and `backup:read`, limited to the stacks it copies. Leave out `database:read` until pg dumps may leave the server too: without it, pg backups are refused.

## Backup limits, filters and schedule tools (1.27)

No manual steps (one migration runs on start). Things that change:

- Backups → Backup settings: the most file and database backups to keep per stack, and what happens at the limit (delete the oldest, or stop making new ones). Pinned backups are never deleted and only count towards the limit when you switch that on. Changing the settings needs `backup:delete`.
- File backups can leave paths out of volumes/ or take only some paths. The template's own exclusions still apply. A file backup made from now on remembers what it left out, and restoring it keeps exactly those paths from the current files. Backups from before 1.27 restore as before.
- Restoring a file backup no longer carries a left-out path over when a folder on its way is a link.
- New MCP tools: `delete_backups`, `create_schedule`, `update_schedule`, `delete_schedule`. Agents signed in before the upgrade see them after reconnecting; they still need the matching scopes.

## Database management and upload URLs (1.14)

No manual steps. Things that change:

- The Databases tab can delete data: a login together with its schema or database (a checkbox, off by default), and databases or schemas that no Chronos login owns. Make a pg backup first; a drop can't be undone.
- Two new login types: "Own database" can take over an existing, empty database of the same name owned by the superuser, and "Schemas in a database" gives a login new schemas in an existing database (for apps that share one). Logins of the new type are marked with a role comment and are carried in pg backups.
- MCP clients without the files extension get `create_upload_url`: the agent uploads with `curl -T` to `PUT /uploads/<id>`, which takes no credentials (the single-use URL is the credential). A reverse proxy in front of the panel must pass `PUT /uploads/*` with large bodies (up to 2 GiB), like `/mcp/uploads/*`.

## Minecraft overview and MCP file uploads (1.13)

No manual steps. Things that change:

- New scopes `mc:read` (the Minecraft page) and `mc:report` (the Velocity plugin's token) go to admin only. Give `mc:read` to other roles under Access → Roles if they should see the page. Give `mc:report` only to the plugin's service-account token.
- The Velocity plugin is a separate jar attached to the GitHub release (`chronos-velocity-<version>.jar`); see `plugins/velocity/README.md`.
- MCP clients that declare the `io.modelcontextprotocol/files` extension get `upload_file` with a `file` argument. Others keep the base64 variant. A reverse proxy in front of the panel must pass `PUT /mcp/uploads/*` with large bodies (up to 2 GiB) for out-of-band uploads.
