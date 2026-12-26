# Built on the runner's own CPU, not under QEMU: .output is plain JS + wasm (Prisma 7's query compiler), the same for
# every architecture. Only the runtime stage below is per-arch.
FROM --platform=$BUILDPLATFORM oven/bun:1.4 AS build
WORKDIR /app
# prisma.config.ts requires DATABASE_URL even for `prisma generate`; never used to connect.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
# Dependencies in their own layer: a source-only change reuses it. Scripts run below, once the sources are there.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
# Fails if a native addon or a platform package ever lands in .output: that build would only run on the build CPU.
RUN bun run postinstall && bun run build \
 && ! find .output \( -name '*.node' -o -path '*linux-x64*' -o -path '*linux-arm64*' \) | grep .

FROM oven/bun:1.4-slim
ARG TARGETARCH
ARG DOCKER_VERSION=29.10.1
ARG COMPOSE_VERSION=5.8.1
ARG RESTIC_VERSION=0.20.0
# Docker CLI + compose plugin: the panel runs `docker compose` against the socket proxy (DOCKER_HOST).
# restic: off-site backups to S3 (server/node/local/offsite.ts).
RUN set -eux;     apt-get update; apt-get install -y --no-install-recommends ca-certificates curl bzip2;     case "${TARGETARCH:-amd64}" in amd64) a=x86_64 ;; arm64) a=aarch64 ;; *) echo "unsupported $TARGETARCH"; exit 1 ;; esac;     curl -fsSL "https://github.com/restic/restic/releases/download/v$RESTIC_VERSION/restic_${RESTIC_VERSION}_linux_${TARGETARCH:-amd64}.bz2" | bunzip2 > /usr/local/bin/restic;     chmod +x /usr/local/bin/restic; restic version;     curl -fsSL "https://download.docker.com/linux/static/stable/$a/docker-$DOCKER_VERSION.tgz" | tar -xz -C /usr/local/bin --strip-components=1 docker/docker;     mkdir -p /usr/local/lib/docker/cli-plugins;     curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose "https://github.com/docker/compose/releases/download/v$COMPOSE_VERSION/docker-compose-linux-$a";     chmod +x /usr/local/lib/docker/cli-plugins/docker-compose;     apt-get purge -y curl bzip2; apt-get autoremove -y; rm -rf /var/lib/apt/lists/*;     docker --version; docker compose version
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
# Below Docker's 10s stop grace: open SSE streams never finish on their own, so Nitro would wait (30s) until SIGKILL.
ENV NITRO_SHUTDOWN_TIMEOUT=4000
# Prisma CLI only, for `migrate deploy` at startup.
RUN echo '{"type":"module"}' > package.json && bun add prisma@7.10.1 && rm -rf ~/.bun/install/cache
COPY prisma ./prisma
COPY prisma.config.ts ./
# Break-glass login: docker compose exec chronos bun scripts/recover.ts <username>
COPY scripts ./scripts
COPY --from=build /app/.output ./.output
USER bun
EXPOSE 3000
CMD ["sh", "-c", "bun --bun x prisma migrate deploy && exec bun .output/server/index.mjs"]
