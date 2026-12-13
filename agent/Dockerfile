# syntax=docker/dockerfile:1
# INDUSTRIX device agent. Build context is the repository root (see docker-compose.yml):
#   docker build -f agent/Dockerfile -t industrix-agent .
#
# One container = one device. Serial devices need the port mapped in:
#   docker run --device /dev/ttyUSB0 --group-add dialout --env-file agent.env industrix-agent
# See docs/AGENT.md.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- manifests: every workspace manifest, so `npm ci` can validate the lockfile --------------------------
FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY backend/package.json backend/
COPY agent/package.json agent/
COPY frontend/package.json frontend/

# ---- build: full install of contracts + agent, compile both -------------------------------------------------
FROM manifests AS build
ENV npm_config_fund=false npm_config_audit=false SCARF_ANALYTICS=false
COPY packages/contracts/ packages/contracts/
RUN npm ci --workspace=@industrix/contracts --workspace=@industrix/agent --include-workspace-root=false
COPY agent/ agent/
RUN npm run build -w @industrix/contracts \
 && npm run build -w @industrix/agent

# ---- prod-deps: runtime dependencies only ---------------------------------------------------------------------
FROM manifests AS prod-deps
ENV npm_config_fund=false npm_config_audit=false SCARF_ANALYTICS=false
# Lifecycle scripts are skipped; the serial port binding ships prebuilt binaries for glibc/musl on x64 and arm64.
RUN npm ci --omit=dev --ignore-scripts --workspace=@industrix/contracts --workspace=@industrix/agent --include-workspace-root=false

# ---- runtime: non-root, no build tooling ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# Serial devices are owned by the "dialout" group; the unprivileged user needs to be a member.
RUN usermod -aG dialout node
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app ./
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/agent/dist ./agent/dist
WORKDIR /app/agent
USER node
CMD ["node", "dist/main.js"]
