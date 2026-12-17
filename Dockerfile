FROM oven/bun:1.4.4-slim AS bun
WORKDIR /app

FROM bun AS web
COPY . .
RUN bun install --frozen-lockfile && bun run --filter @meng/web build

FROM bun AS deps
COPY package.json bun.lock bunfig.toml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/
COPY packages/client/package.json packages/client/
COPY packages/core/package.json packages/core/
COPY packages/domain/package.json packages/domain/
COPY packages/prompt/package.json packages/prompt/
COPY packages/providers/package.json packages/providers/
COPY packages/store-idb/package.json packages/store-idb/
COPY packages/store-sqlite/package.json packages/store-sqlite/
COPY packages/ui/package.json packages/ui/
COPY packages/wire/package.json packages/wire/
RUN bun install --frozen-lockfile --production --filter @meng/server

FROM oven/bun:1.4.4-slim
# "Release server" passes the version it tags, so /v1/config says which release is running.
ARG MENG_VERSION=dev
ENV NODE_ENV=production MENG_VERSION=$MENG_VERSION
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/server/node_modules apps/server/node_modules
COPY --from=deps /app/packages/core/node_modules packages/core/node_modules
COPY --from=deps /app/packages/prompt/node_modules packages/prompt/node_modules
COPY --from=deps /app/packages/providers/node_modules packages/providers/node_modules
COPY --from=deps /app/packages/store-sqlite/node_modules packages/store-sqlite/node_modules
COPY --from=deps /app/packages/wire/node_modules packages/wire/node_modules
COPY package.json bunfig.toml ./
COPY apps/server apps/server
COPY packages/core packages/core
COPY packages/domain packages/domain
COPY packages/prompt packages/prompt
COPY packages/providers packages/providers
COPY packages/store-sqlite packages/store-sqlite
COPY packages/wire packages/wire
COPY --from=web /app/apps/web/dist apps/web/dist
RUN ln -s /app/apps/server/src/main.ts /usr/local/bin/meng && mkdir /data /backup && chown bun:bun /data /backup
# `bun` has uid 1000, like `node` in the image before, so volumes made by the old image stay writable.
USER bun
VOLUME ["/data", "/backup"]
EXPOSE 8787
# `meng serve` runs as PID 1, so it receives the SIGTERM from `docker stop`.
ENTRYPOINT ["meng"]
CMD ["serve"]
