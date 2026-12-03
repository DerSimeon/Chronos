FROM oven/bun:1.4 AS build
WORKDIR /app
# prisma.config.ts requires DATABASE_URL even for `prisma generate`; never used to connect.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY . .
RUN bun install --frozen-lockfile && bun run build

FROM oven/bun:1.4-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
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
