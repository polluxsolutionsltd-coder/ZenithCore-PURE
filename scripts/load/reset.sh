#!/usr/bin/env bash
# Restores the load-test database from its snapshot (made once after generate.ts).
set -euo pipefail
ADMIN=${ADMIN_URL:-postgresql://zc:zc@localhost:5432/zenithcore}
psql -qAt "$ADMIN" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'zenithcore_load' AND pid <> pg_backend_pid()" >/dev/null
psql -q "$ADMIN" -c "DROP DATABASE IF EXISTS zenithcore_load" -c "CREATE DATABASE zenithcore_load TEMPLATE zenithcore_load_base"
# bring the schema up to date (new migrations since the snapshot)
DATABASE_URL=${LOAD_URL:-postgresql://zc:zc@localhost:5432/zenithcore_load} npx tsx apps/api/src/db/migrate.ts
psql -qAt "${LOAD_URL:-postgresql://zc:zc@localhost:5432/zenithcore_load}" -c "ANALYZE"
