# syntax=docker/dockerfile:1
# INDUSTRIX operations console (Next.js standalone).
# Build context is the repository root (see docker-compose.yml):
#   docker build -f frontend/Dockerfile -t industrix-frontend .

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- deps: install only what the contracts package and the frontend need -------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    npm_config_fund=false \
    npm_config_audit=false
# Every workspace manifest is copied so that `npm ci` can validate the lockfile; only the
# contracts and frontend workspaces are installed.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY backend/package.json backend/
COPY simulator/package.json simulator/
COPY frontend/package.json frontend/
# The contracts package compiles itself in its `prepare` script, so its sources must be present.
COPY packages/contracts/ packages/contracts/
RUN npm ci --workspace=@industrix/contracts --workspace=frontend --include-workspace-root=false

# ---- build -------------------------------------------------------------------------------------------
FROM deps AS build
# Baked into the build: rewrites (/api -> backend) and the public Socket.IO URL.
ARG BACKEND_INTERNAL_URL=http://backend:4000
ARG NEXT_PUBLIC_SOCKET_URL=http://localhost:4000
ENV BACKEND_INTERNAL_URL=${BACKEND_INTERNAL_URL} \
    NEXT_PUBLIC_SOCKET_URL=${NEXT_PUBLIC_SOCKET_URL}
COPY frontend/ frontend/
RUN npm run build -w @industrix/contracts \
 && npm run build -w frontend

# ---- runtime: standalone server only, non-root ---------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# outputFileTracingRoot is the repository root, so the server lives under frontend/ in the standalone tree.
COPY --from=build --chown=node:node /app/frontend/.next/standalone ./
COPY --from=build --chown=node:node /app/frontend/.next/static ./frontend/.next/static
COPY --from=build --chown=node:node /app/frontend/public ./frontend/public
USER node
EXPOSE 3000
CMD ["node", "frontend/server.js"]
