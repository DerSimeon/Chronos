# Installing Chronos on a fresh host

One Linux host with Docker. Chronos runs as three containers: the panel, its Postgres, and a socket proxy (the only container that sees the Docker socket).

## 1. Requirements

- Linux x86_64 or arm64, Docker Engine 24+ with the compose plugin (`docker compose version`)
- `git` and `openssl`
- Ports: 3000 for the panel (bound to 127.0.0.1 by default), plus the range you hand out to game servers (default 25565-26565)

## 2. Get the code and configure

Either the prebuilt image (no build on the server, `linux/amd64` and `linux/arm64`):

```sh
mkdir -p /opt/chronos/deploy && cd /opt/chronos/deploy
base=https://raw.githubusercontent.com/DerSimeon/Chronos/main/deploy
curl -fsSL -O $base/docker-compose.yml -O $base/docker-compose.ghcr.yml
curl -fsSL $base/.env.example -o .env
echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.ghcr.yml' >> .env
```

`latest` follows `main`; set `CHRONOS_VERSION=x.y.z` in `.env` to pin a release tag.

Or build from source:

```sh
git clone https://github.com/DerSimeon/Chronos.git /opt/chronos
cd /opt/chronos/deploy
cp .env.example .env
```

Edit `.env` and set these values. Generate each secret separately:

| Variable | Value |
|---|---|
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` (hex: it goes into a database URL unescaped) |
| `NUXT_APP_SECRET` | `openssl rand -base64 32` (session cookies) |
| `CHRONOS_MASTER_KEY` | `openssl rand -base64 32`, which encrypts stack secrets. **Store a copy offline.** Without it, stored secrets cannot be recovered. |
| `CHRONOS_ADMIN_PASSWORD` | Password of the first admin. It is used only when the database has no users yet. |
| `DOCKER_GID` | `getent group docker \| cut -d: -f3` (lets the proxy read the socket) |

Optional: `CHRONOS_PORT_RANGE`, `CHRONOS_AUTH_METHODS` (with Discord: `NUXT_OAUTH_DISCORD_*`), `CHRONOS_SFTP_BIND=0.0.0.0:2022` with `CHRONOS_SFTP_PUBLISH`, and the resource budget `CHRONOS_BUDGET_CPUS` / `CHRONOS_BUDGET_MEMORY`.

## 3. Data directory

Stack files, bind mounts and backups live under `CHRONOS_DATA_ROOT`. The panel uses the same path inside its container as on the host, and runs as uid 1000:

```sh
sudo mkdir -p /srv/chronos/data
sudo chown 1000:1000 /srv/chronos/data
```

If you change `CHRONOS_DATA_ROOT`, use the new path in both commands.

## 4. Start

```sh
docker compose up -d --build   # prebuilt image: docker compose pull && docker compose up -d
docker compose ps          # chronos, postgres and socket-proxy are up
docker compose logs chronos | tail
```

The panel applies database migrations on start. Open `http://127.0.0.1:3000` (through an SSH tunnel, or see §5) and sign in as `admin` with `CHRONOS_ADMIN_PASSWORD`. The first sign-in asks for a display name and language.

Check that it works: the overview shows **Docker** with a version and the host gauges. Then create a stack from the **Paper** template and press Up.

## 5. Public access (TLS)

Keep `CHRONOS_BIND=127.0.0.1:3000` and put a reverse proxy in front (Caddy, nginx, Traefik). For example, Caddy:

```
panel.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Then set these in `.env` and run `docker compose up -d`:

```
CHRONOS_PUBLIC_URL=https://panel.example.com
CHRONOS_TRUST_PROXY=true
```

**nginx**: `deploy/nginx/chronos.conf` is a ready template (TLS, real client IP, streaming logs, large uploads). Copy it to `/etc/nginx/sites-available/` (or `conf.d/`), replace `panel.example.com`, then run `nginx -t && systemctl reload nginx`.

**Cloudflare**: proxy the panel record (orange cloud) and set SSL/TLS to **Full (strict)**. Create an origin certificate under SSL/TLS > Origin Server and save it as `/etc/ssl/cloudflare/chronos.pem` and `chronos.key` (mode 600). Browsers only trust this certificate through Cloudflare. Then let only Cloudflare reach 443: enable Authenticated Origin Pulls (commented lines in the template), or allow only Cloudflare's IP ranges in the firewall. Cloudflare Free/Pro stop uploads at 100 MB, so use SFTP for bigger files. Cloudflare only proxies HTTP: game ports and SFTP need DNS-only records (grey cloud), which show the server's IP.

**SFTP**: SSH is not HTTP, so it skips nginx and Cloudflare. In `.env`, set `CHRONOS_SFTP_BIND=0.0.0.0:2022` (inside the container) and `CHRONOS_SFTP_PUBLISH=0.0.0.0:2022` (on the host), and open 2022/tcp. Point a DNS-only record such as `sftp.example.com` at the server. Log in with `<username>.<stack-slug>` on port 2022. Clients see the panel's host key on first connect.

`CHRONOS_TRUST_PROXY=true` makes the login rate limit and the audit log use the client IP from `X-Forwarded-For`. Set it only when the proxy is the sole way to reach the panel. With an `https://` public URL, the panel also sends HSTS.

## 6. Upgrades

```sh
cd /opt/chronos/deploy && docker compose pull && docker compose up -d   # prebuilt image
cd /opt/chronos && git pull && cd deploy && docker compose up -d --build   # from source
```

Migrations run on start. Game server containers keep running while the panel restarts.

## 7. Backing up Chronos itself

Stack backups (the Backups tab) cover game data. For the panel, keep these three:

```sh
docker compose exec -T postgres pg_dump -U chronos -Fc chronos > chronos-$(date +%F).dump
```

- the dump above
- `deploy/.env`, which contains `CHRONOS_MASTER_KEY`
- `/srv/chronos/data`, which holds stack files and stack backups under `backups/`

## 8. Locked out

This prints a one-time login link (valid 15 minutes), whatever the configured login methods are:

```sh
docker compose exec chronos bun scripts/recover.ts admin
```

## Security notes

- Only `socket-proxy` mounts `/var/run/docker.sock`. Its allowlist and the compose linter keep stacks from mounting host paths, using host networking, or running privileged.
- A stack marked **unsafe** skips the linter. Only admins can set it, and deploying such a stack is equivalent to root on the host.
- After repeated failed logins, the IP (20 failures) or the username (10 failures) is blocked for 10 minutes. The response is 429 with `Retry-After`, and the block is audited.
