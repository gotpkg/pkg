# The personal app store's images, built from the repository root:
#
#   docker build -f apps/server/Dockerfile .                                  # the store (default)
#   docker build -f apps/server/Dockerfile --target apns-sender .             # the APNs Container
#   docker build -f apps/server/Dockerfile --build-arg STORE_IMAGE_ROLE=apns-sender .
#
# The build argument exists for Wrangler, which builds Cloudflare Containers without --target.
# Both images run self-contained bundles as the unprivileged `node` user and need no node_modules.
# Each carries pkg's LICENSE and THIRD_PARTY_NOTICES.md, the bundled packages' notices, in /app.
# Plain Dockerfile syntax only, so the classic builder and BuildKit both build it; the APNs stages
# come first so the classic builder reaches `--target apns-sender` without building the store.

ARG NODE_IMAGE=node:26.13.1-bookworm-slim
ARG STORE_IMAGE_ROLE=store

FROM ${NODE_IMAGE} AS dependencies
RUN npm install --global pnpm@12.21.0
WORKDIR /repo
# Manifests first, so dependency installation is cached until they change. Every workspace
# member's manifest is present, as the frozen lockfile describes all of them.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY site/package.json site/
COPY packages/store-core/package.json packages/store-core/
COPY services/api/package.json services/api/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter "@gotpkg/store-server..." --filter "@gotpkg/store-web..."

FROM dependencies AS build-apns-sender
COPY packages/store-core packages/store-core
COPY apps/server apps/server
RUN STORE_BUILD=apns-sender pnpm --filter @gotpkg/store-server exec rolldown --config rolldown.config.ts

FROM ${NODE_IMAGE} AS apns-sender
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY --from=build-apns-sender /repo/apps/server/dist/apns-sender /app
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
USER node
EXPOSE 8080
CMD ["node", "/app/apns-sender.js"]

FROM dependencies AS build-store
COPY packages/store-core packages/store-core
COPY services/api services/api
COPY apps/web apps/web
COPY apps/server apps/server
# The web app's Node page handler first: the server's build copies it beside main.js.
RUN pnpm --filter @gotpkg/store-web exec vite build --mode node
RUN pnpm --filter @gotpkg/store-server exec rolldown --config rolldown.config.ts

FROM ${NODE_IMAGE} AS store
ENV NODE_ENV=production \
    STORE_DATA_DIR=/data \
    PORT=3000
WORKDIR /app
COPY --from=build-store /repo/apps/server/dist/store /app
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
COPY apps/server/docker/pkg-store-recover /usr/local/bin/pkg-store-recover
# The SQLite database and artifacts live on this volume; the server runs as `node` (uid 1000).
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "/app/main.js"]

FROM ${STORE_IMAGE_ROLE}
