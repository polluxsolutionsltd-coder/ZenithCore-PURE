#!/usr/bin/env bash
# Updates the review server to the latest code on its branch and reloads the demonstration data.
#   bash /opt/zenithcore/deploy/review/update.sh            # latest commit of the branch
#   KEEP_DATA=1 bash /opt/zenithcore/deploy/review/update.sh # keep what reviewers entered
set -euo pipefail
cd "$(dirname "$0")/../.."
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git fetch -q origin "$BRANCH" && git reset -q --hard "origin/$BRANCH"
# servers installed before the review cookie existed get one now
grep -q '^REVIEW_COOKIE=' deploy/review/.env || echo "REVIEW_COOKIE=$(openssl rand -hex 24)" >> deploy/review/.env
# the commit is built into the image and shown in the footer, so reviewers can see which version runs
export GIT_SHA=$(git rev-parse --short HEAD)
DC="docker compose -f docker-compose.yml -f deploy/review/docker-compose.review.yml --env-file deploy/review/.env"
$DC up -d --build --wait
$DC up -d --force-recreate --wait caddy   # picks up a changed Caddyfile or review settings
if [ "${KEEP_DATA:-0}" != 1 ]; then $DC exec -T api npm run -s db:seed; else $DC exec -T api npm run -s db:migrate; fi
echo "Updated to $(git log --oneline -1)"
echo "Check: the footer of the platform should now show build $GIT_SHA (reload the page with Ctrl+F5 if it does not)."
