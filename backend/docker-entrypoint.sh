#!/bin/sh
# Applies pending migrations (idempotent, safe to run on every start), then starts the API.
# Set RUN_MIGRATIONS=false when migrations are applied by a separate release step.
set -eu
cd /app/backend
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  /app/node_modules/.bin/prisma migrate deploy
fi
exec node dist/main.js
