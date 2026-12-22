# syntax=docker/dockerfile:1
# Werkbank server with the built web app and the embedded runner (PLAN 15).
# Debian (glibc) so that the prebuilt native modules (better-sqlite3, argon2) work.
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

FROM ${NODE_IMAGE} AS base
WORKDIR /app
# Keep in sync with "packageManager" in package.json.
RUN npm install --global pnpm@12.29.0

# Fills the pnpm store from the lockfile alone, so source changes do not download again and new
# workspace packages need no change here.
FROM base AS store
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch --frozen-lockfile

FROM store AS build
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build

# Production dependencies of the server, the built-in plugins and the workspace packages they use.
# `pnpm fetch` also unpacks development packages into node_modules/.pnpm, so that goes first.
FROM store AS prod
COPY . .
RUN rm -rf node_modules && pnpm install --offline --frozen-lockfile --prod --filter "@werkbank/server..." --filter "./plugins/*..."

FROM ${NODE_IMAGE} AS tools
ARG WERKBANK_VERSION
ARG WERKBANK_REVISION
LABEL org.opencontainers.image.version=${WERKBANK_VERSION} \
      org.opencontainers.image.revision=${WERKBANK_REVISION}
# Refresh Debian security fixes and remove the build-time npm distribution.
RUN export DEBIAN_FRONTEND=noninteractive && apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends ca-certificates git openssh-client tini \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && mkdir -m 0700 /data && chown node:node /data
WORKDIR /app

# Ephemeral workers have no server code, server credentials or shared worktrees.
FROM tools AS worker
COPY --from=build /app/apps/runner/dist/werkbank-runner.mjs /app/runner.mjs
USER node
ENV WERKBANK_SINGLE_RUN=1 HOME=/work
ENTRYPOINT ["/usr/bin/tini","--","node","/app/runner.mjs","runner","--data","/work/state","--max-parallel","1","--token-file","-"]

FROM tools AS runtime
# The server uses the same pinned standalone pnpm binary as the build for plugin downloads.
COPY --from=base /usr/local/lib/node_modules/pnpm/pnpm /usr/local/bin/pnpm
ENV WERKBANK_PLUGIN_INSTALLER=pnpm
RUN pnpm --version && ! command -v npm
# Checkouts created with umask 077 still need to be readable by the node user.
# Keep the application root-owned and preserve executable bits.
COPY --from=prod --chmod=u=rwX,go=rX /app ./
COPY --from=build --chmod=u=rwX,go=rX /app/apps/web/dist ./apps/web/dist
COPY --from=build --chmod=u=rwX,go=rX /app/apps/runner/dist/werkbank-runner.mjs ./apps/runner/dist/werkbank-runner.mjs
ENV NODE_ENV=production \
  WERKBANK_REVISION=${WERKBANK_REVISION} \
  WERKBANK_HOST=0.0.0.0 \
  WERKBANK_PORT=4317 \
  WERKBANK_DATA=/data
USER node
VOLUME ["/data"]
EXPOSE 4317
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.WERKBANK_PORT+'/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# tini reaps the processes that agent runs leave behind.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/src/main.ts", "serve"]
