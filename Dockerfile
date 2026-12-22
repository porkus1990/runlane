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

# Keep the intermediate dependency trees out of the image layers. The
# fetched store is read-only and the temporary build runs without a network.
FROM base AS build
RUN --network=none --mount=type=bind,target=/src \
    --mount=type=bind,from=store,source=/root/.local/share/pnpm/store,target=/fetched \
    --mount=type=bind,from=store,source=/root/.cache/pnpm,target=/root/.cache/pnpm \
    --mount=type=tmpfs,target=/work \
    cp -a /fetched /work/store && cp -a /src/. /work/project/ && cd /work/project \
    && pnpm install --store-dir /work/store --offline --frozen-lockfile && pnpm build \
    && cp -a /src/. /app/ && cp -a apps/web/dist /app/apps/web/ \
    && mkdir -p /app/apps/runner/dist && cp apps/runner/dist/werkbank-runner.mjs /app/apps/runner/dist/ \
    && cd /app && pnpm install --store-dir /work/store --offline --frozen-lockfile --prod \
       --filter "@werkbank/server..." --filter "./plugins/*..."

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
# Isolated standard-library reader for approved SharePoint DOCX files.
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
  && /usr/bin/python3 -I -S -B -c "import resource, zipfile, xml.etree.ElementTree" \
  && rm -rf /var/lib/apt/lists/*
# The server uses the same pinned standalone pnpm binary as the build for plugin downloads.
COPY --from=base /usr/local/lib/node_modules/pnpm/pnpm /usr/local/bin/pnpm
ENV WERKBANK_PLUGIN_INSTALLER=pnpm
RUN pnpm --version && ! command -v npm
# Checkouts created with umask 077 still need to be readable by the node user.
# Keep the application root-owned and preserve executable bits.
COPY --from=build --chmod=u=rwX,go=rX /app ./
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
