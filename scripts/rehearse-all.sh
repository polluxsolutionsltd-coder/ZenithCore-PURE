#!/usr/bin/env bash
# The "demo always green" gate: runs every browser rehearsal against a freshly
# seeded server, in order. Run it before pushing any change, product or demo.
#
#   scripts/rehearse-all.sh                 # starts CBS sandbox + API itself
#   API=http://host:8080 CBS=http://host:8090 scripts/rehearse-all.sh   # use running servers
#
# Needs DATABASE_URL (the API's database) and a built web app (npm run build:web).
set -euo pipefail
cd "$(dirname "$0")/.."
API="${API:-}"; CBS="${CBS:-}"; OUT="${OUT:-shots}"
started=()
# each server runs in its own process group so npm and its children stop together
cleanup() { for p in "${started[@]:-}"; do [ -n "$p" ] && kill -- "-$p" 2>/dev/null || true; done; }
trap cleanup EXIT

if [ -z "$API" ]; then
  API=http://localhost:8080; CBS=http://localhost:8090
  if curl -sf "$API/api/health" >/dev/null; then echo "Something is already listening on $API: stop it or set API=…" >&2; exit 1; fi
  setsid npm run -s start:cbs > "${OUT}-cbs.log" 2>&1 & started+=($!)
  npm run -s db:seed >/dev/null
  DEMO_MODE=1 CBS_URL="$CBS" JWT_SECRET="${JWT_SECRET:-rehearsal-only-secret}" setsid npm -s start > "${OUT}-api.log" 2>&1 & started+=($!)
  for i in $(seq 1 60); do curl -sf "$API/api/health/deep" >/dev/null && break; sleep 1; done
fi

run() { local name=$1; shift; echo "── $name"; npm run -s db:seed >/dev/null; node "$@"; }
run D1      scripts/e2e-d1.mjs    "$API" "$OUT/d1"
run D2/D3   scripts/e2e-d2d3.mjs  "$API" "$CBS" "$OUT/d2d3"
run D4/D5   scripts/e2e-d4d5.mjs  "$API" "$OUT/d4d5"
run Syria   scripts/e2e-syria.mjs "$API" "$OUT/syria"
# product modules: FMIS items and GRP modules, each with its own rehearsal
for f in scripts/e2e-fmis-*.mjs scripts/e2e-grp-*.mjs; do
  [ -e "$f" ] || continue
  run "$(basename "$f" .mjs | sed 's/e2e-//')" "$f" "$API" "$OUT/$(basename "$f" .mjs)"
done
# data migration from the legacy systems
run migration scripts/e2e-migration.mjs "$API" "$OUT/e2e-migration"
# the joined-up story: one budget line through every module, on the same data
run story scripts/e2e-story.mjs "$API" "$OUT/e2e-story"
# security: two-step sign-in, enrolment required by role, the access review
run security scripts/e2e-security.mjs "$API" "$OUT/e2e-security"
# printed forms: every official form in Arabic (and one in English and French), copies, public check
run print scripts/e2e-print.mjs "$API" "$OUT/e2e-print"
# guides and API documentation: the Help screen by role and language, the API reference page
run docs scripts/e2e-docs.mjs "$API" "$OUT/e2e-docs"
# accessibility: every screen and tab, WCAG 2.1 A/AA with axe-core, in Arabic and English/French
run a11y scripts/e2e-a11y.mjs "$API" "$OUT/e2e-a11y"
echo "All rehearsals passed."
