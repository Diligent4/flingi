#!/usr/bin/env bash
# Vercel's build step. Only production builds migrate the database: preview builds
# (every pushed branch) share production's DATABASE_URL, so migrating there would
# change the live database before the change is reviewed or merged.
set -euo pipefail

if [ "${VERCEL_ENV:-}" = "production" ]; then
  pnpm prisma migrate deploy
else
  echo "vercel-build: ${VERCEL_ENV:-local} build, skipping database migrations (production builds only)"
fi

pnpm build
