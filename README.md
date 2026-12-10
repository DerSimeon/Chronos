<img src="panel/public/logo.svg" alt="" width="96">

# Chronos

A self-hosted panel for game servers and Docker Compose stacks on one Linux host.

- **Stacks** from templates (Paper / Minecraft, PostgreSQL) or from raw compose files. Each save passes a policy linter that blocks host mounts, privileged containers, host networking and similar escapes.
- **Live operation**: Up, Down, Redeploy and per-service power. Live logs, console input and CPU/memory/network stats. A run history with full output.
- **Files**: a browser file manager and optional SFTP, both limited to the stack's own `volumes/` directory.
- **Schedules**: cron jobs for restarts, console commands, redeploys and backups, each in its own timezone.
- **Backups**: tar.gz of a stack's files, with console hooks that flush the world first, and `pg_dump` for databases. Restore, retention, pinning and download.
- **Resources**: CPU and memory limits per stack, with an optional node budget.
- **Access**: users with roles, service accounts, scoped API tokens, optional Discord login, and a complete audit log. The UI is in English and German.

The panel never touches the Docker socket directly. It talks to an allowlisting socket proxy, the only container that mounts the socket.

## Install

See **[docs/INSTALL.md](docs/INSTALL.md)**. In short: set up `deploy/.env`, create the data directory, then run `docker compose pull && docker compose up -d` in `deploy/`. Upgrades: **[docs/UPGRADING.md](docs/UPGRADING.md)**.

## Develop

The app lives in `panel/` (Nuxt 4, Nuxt UI, Bun, Prisma, Postgres). You need Bun, plus Docker with the compose plugin.

```sh
cd panel && cp .env.example .env     # CHRONOS_DATA_ROOT: a local dir; put DEV_DATA_ROOT=<same path> in a root .env
bun install
bun run dev:infra                    # root docker-compose.yml: Postgres + socket proxy on localhost
bunx prisma migrate deploy
bun run dev                          # http://localhost:3000
```

Checks: `bun run typecheck && bun run lint && bun run test`. To run the API smoke test against a running panel, set `CHRONOS_SMOKE_URL=http://localhost:3000 CHRONOS_SMOKE_PASSWORD=<admin password>` and run `bun run test`. Browser e2e (Playwright): `CHRONOS_E2E_URL=http://localhost:3000 CHRONOS_E2E_PASSWORD=<admin password> bun run test:e2e` (first time: `bunx playwright install chromium`). It creates a throwaway `e2e-*` admin and removes it afterwards. CI (`.github/workflows/ci.yml`) runs the checks, then a fresh install with the smoke test and the browser e2e.

Design, data model, API and roadmap: [docs/PLAN.md](docs/PLAN.md). Conventions for contributors and agents: [CLAUDE.md](CLAUDE.md).
