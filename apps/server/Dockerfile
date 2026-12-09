# The pkg server's images, built from the repository root:
#
#   docker build -f apps/server/Dockerfile .                                  # the server (default)
#   docker build -f apps/server/Dockerfile --target apns-sender .             # the APNs Container
#   docker build -f apps/server/Dockerfile --build-arg PKG_SERVER_IMAGE_ROLE=apns-sender .
#
# The build argument exists for Wrangler, which builds Cloudflare Containers without --target.
# Both images run self-contained bundles as the unprivileged `node` user and need no node_modules.
# Each carries pkg's LICENSE and THIRD_PARTY_NOTICES.md, the bundled packages' notices, in /app.
# Plain Dockerfile syntax only, so the classic builder and BuildKit both build it; the APNs stages
# come first so the classic builder reaches `--target apns-sender` without building the server.

ARG NODE_IMAGE=node:26.13.1-bookworm-slim
ARG PKG_SERVER_IMAGE_ROLE=server

FROM ${NODE_IMAGE} AS dependencies
RUN npm install --global pnpm@12.21.0
WORKDIR /repo
# Manifests first, so dependency installation is cached until they change. Every workspace
# member's manifest is present, as the frozen lockfile describes all of them.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY site/package.json site/
COPY packages/server-core/package.json packages/server-core/
COPY services/api/package.json services/api/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter "@gotpkg/server-node..." --filter "@gotpkg/server-web..."

FROM dependencies AS build-apns-sender
COPY packages/server-core packages/server-core
COPY apps/server apps/server
RUN PKG_SERVER_BUILD=apns-sender pnpm --filter @gotpkg/server-node exec rolldown --config rolldown.config.ts

FROM ${NODE_IMAGE} AS apns-sender
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY --from=build-apns-sender /repo/apps/server/dist/apns-sender /app
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
USER node
EXPOSE 8080
CMD ["node", "/app/apns-sender.js"]

FROM dependencies AS build-server
COPY packages/server-core packages/server-core
COPY services/api services/api
COPY apps/web apps/web
COPY apps/server apps/server
# The website's Node page handler first: the server's build copies it beside main.js.
RUN cd apps/web && PKG_SERVER_WEB_BUILD=node pnpm exec astro build
RUN pnpm --filter @gotpkg/server-node exec rolldown --config rolldown.config.ts

FROM ${NODE_IMAGE} AS server
ENV NODE_ENV=production \
    PKG_SERVER_DATA_DIR=/data \
    PORT=3000
WORKDIR /app
COPY --from=build-server /repo/apps/server/dist/server /app
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
COPY apps/server/docker/pkg-server-recover /usr/local/bin/pkg-server-recover
# The SQLite database and artifacts live on this volume; the server runs as `node` (uid 1000).
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "/app/main.js"]

FROM ${PKG_SERVER_IMAGE_ROLE}
