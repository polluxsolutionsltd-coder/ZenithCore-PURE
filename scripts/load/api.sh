#!/usr/bin/env bash
# Starts the CBS sandbox (if not running) and the API on the load-test database, in the background.
set -euo pipefail
curl -sf localhost:8090/sandbox/state >/dev/null 2>&1 || (setsid npm run -s start:cbs > "${LOG:-/tmp}/cbs-load.log" 2>&1 &)
pkill -f "apps/api/src/main.ts" || true; sleep 1
DATABASE_URL=${LOAD_URL:-postgresql://zc:zc@localhost:5432/zenithcore_load} DEMO_MODE=1 CBS_URL=http://localhost:8090 \
  JWT_SECRET=load-test-only-secret-0123456789abcdef DB_POOL_MAX=${DB_POOL_MAX:-20} setsid npm -s start > "${LOG:-/tmp}/api-load.log" 2>&1 &
for i in $(seq 1 60); do curl -sf localhost:8080/api/health >/dev/null && exit 0; sleep 1; done
echo "API did not start" >&2; exit 1
