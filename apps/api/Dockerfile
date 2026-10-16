# syntax=docker/dockerfile:1.7
#
# API image. Build from the REPOSITORY ROOT, not from apps/api:
#
#   docker build -f apps/api/Dockerfile .
#
# Stages: prune (turbo prune api --docker) -> build (frozen pnpm install,
# prisma generate, nest build, seed compile, pnpm deploy --prod) -> runtime
# (node:24-alpine with only production dependencies).

ARG NODE_IMAGE=node:24-alpine

# ─── Base: Node 24 + pnpm + turbo ─────────────────────────────────────────────
FROM ${NODE_IMAGE} AS base
# Keep in step with "packageManager" and the turbo devDependency in the root
# package.json.
ARG PNPM_VERSION=10.14.0
ARG TURBO_VERSION=2.11.7
# libc6-compat for prebuilt native binaries; openssl for the Prisma engine.
RUN apk add --no-cache libc6-compat openssl && \
    npm install -g pnpm@${PNPM_VERSION} turbo@${TURBO_VERSION} && \
    npm cache clean --force
ENV PNPM_HOME=/pnpm
# Coolify passes NODE_ENV=production at build time, which would make pnpm skip
# devDependencies (nest, swc, typescript). Builds always need them.
ENV NODE_ENV=development
WORKDIR /repo

# ─── Prune: only api and the workspace packages it depends on ────────────────
FROM base AS prune
COPY . .
RUN turbo prune api --docker

# ─── Build ───────────────────────────────────────────────────────────────────
FROM base AS build
# Dependency manifests and the pruned lockfile first, so source edits reuse
# the install layer.
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile

COPY --from=prune /repo/out/full/ .

# Workspace packages the API imports (@ocopus/domain) first: the API resolves
# them through their built dist/ entry points, at compile time and at runtime.
RUN pnpm --filter "api^..." run build

WORKDIR /repo/apps/api
# prisma7.config.ts reads DATABASE_URL through env(), which throws when unset.
# Generating the client never connects, so a placeholder is enough.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
# .swcrc is part of out/full (D4): it carries the `src/*` path rewrite, without
# which dist/ keeps 587 unresolvable `src/...` requires.
RUN test -f .swcrc && \
    pnpm exec prisma7 generate --generator client && \
    pnpm run build && \
    pnpm run build:seed && \
    test -f dist/main.js && test -f dist/prisma/seed.js && \
    ! grep -rqE "require\(\"src/" dist

# Production-only node_modules in a self-contained directory (D1: frozen
# lockfile). --legacy because workspace packages are not injected: legacy
# deploy copies each workspace dependency (@ocopus/domain) into the deployed
# store as a file: package, limited to its package.json "files" (dist,
# generated), so the built package ships and its sources don't. Turning on
# injectWorkspacePackages instead would also make every local install copy
# workspace packages rather than symlink them, so a rebuilt dist/ would not
# be seen by the API in dev until the next install.
WORKDIR /repo
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter=api deploy --prod --legacy /prod/api
WORKDIR /prod/api
# The generated client lives next to @prisma/client, so it has to be generated
# again inside the deployed node_modules.
RUN cp -r /repo/apps/api/prisma /repo/apps/api/prisma7.config.ts . && \
    ./node_modules/.bin/prisma7 generate --generator client && \
    sed -i 's/\r$//' /repo/apps/api/entrypoint.sh
# Smoke test against the production dependency set: loading the module graph
# fails here on any import that only resolved through dev dependencies or
# pnpm's hoisting (express did, via decorator metadata), or on an unrewritten
# `src/...` path (D4).
RUN rm -rf dist && cp -r /repo/apps/api/dist dist && \
    node -e "require('./dist/app.module'); require.resolve('./dist/prisma/seed.js')"

# ─── Runtime ─────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000

COPY --from=build --chown=node:node /prod/api/package.json ./package.json
COPY --from=build --chown=node:node /prod/api/node_modules ./node_modules
COPY --from=build --chown=node:node /prod/api/dist ./dist
# Schema, migrations and config for `prisma migrate deploy` at startup.
COPY --from=build --chown=node:node /repo/apps/api/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=build --chown=node:node /repo/apps/api/prisma/migrations ./prisma/migrations
COPY --from=build --chown=node:node /repo/apps/api/prisma7.config.ts ./prisma7.config.ts
COPY --from=build --chown=node:node --chmod=0755 /repo/apps/api/entrypoint.sh ./entrypoint.sh

# Liveness only (outside the api/v1 prefix): no dependency checks, so a DB or
# Redis outage never gets a healthy container replaced or rolled back.
# Readiness (DB required, Redis degradable) is /health/ready for the proxy and
# monitoring.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" >/dev/null || exit 1

EXPOSE 3000
USER node
ENTRYPOINT ["./entrypoint.sh"]
