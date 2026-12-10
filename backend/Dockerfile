# syntax=docker/dockerfile:1
# INDUSTRIX backend API (NestJS). Build context is the repository root (see docker-compose.yml):
#   docker build -f backend/Dockerfile -t industrix-backend .

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- manifests: every workspace manifest, so `npm ci` can validate the lockfile --------------------------
FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY backend/package.json backend/
COPY simulator/package.json simulator/
COPY frontend/package.json frontend/

# ---- build: full install of contracts + backend, compile both ---------------------------------------------
FROM manifests AS build
ENV npm_config_fund=false npm_config_audit=false SCARF_ANALYTICS=false
COPY packages/contracts/ packages/contracts/
RUN npm ci --workspace=@industrix/contracts --workspace=backend --include-workspace-root=false
COPY backend/ backend/
RUN npm run build -w @industrix/contracts \
 && npm run build -w backend

# ---- prod-deps: runtime dependencies only (prisma CLI included for `migrate deploy`) -----------------------
FROM manifests AS prod-deps
ENV npm_config_fund=false npm_config_audit=false SCARF_ANALYTICS=false
# Lifecycle scripts are skipped, then run only for the packages that need them (native argon2 binding,
# Prisma schema engine for migrations).
RUN npm ci --omit=dev --ignore-scripts --workspace=@industrix/contracts --workspace=backend --include-workspace-root=false \
 && npm rebuild argon2 prisma @prisma/engines

# ---- runtime: non-root, no build tooling ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app ./
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
COPY --chown=node:node backend/prisma ./backend/prisma
COPY --chown=node:node backend/prisma.config.ts backend/docker-entrypoint.sh ./backend/
# Operational commands run from here, e.g.  docker compose exec backend node dist/cli/seed.js
WORKDIR /app/backend
USER node
EXPOSE 4000
ENTRYPOINT ["/app/backend/docker-entrypoint.sh"]
