#!/bin/sh
# Container start (adr/06-zero-downtime-migrations.md):
#   1. ONLY blocking, backward-compatible schema migrations (prisma migrate deploy);
#   2. exec the API so it receives SIGTERM directly from the platform.
# Never here: data backfills (db:migrate:data), CONCURRENTLY indexes
# (db:migrate:indexes) and the seed (db:seed) - they are separate manual steps.
set -eu

echo "{\"level\":30,\"traceId\":\"system\",\"version\":\"${GIT_SHA:-dev}\",\"msg\":\"entrypoint: prisma migrate deploy\"}"
npx --no-install prisma migrate deploy

echo "{\"level\":30,\"traceId\":\"system\",\"version\":\"${GIT_SHA:-dev}\",\"msg\":\"entrypoint: starting API\"}"
exec node dist/src/index.js
