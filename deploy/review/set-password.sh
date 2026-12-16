#!/usr/bin/env bash
# Sets a new review password (generated, or REVIEW_PASS=...) and a new review cookie, so
# every browser that knew the old password has to enter the new one. Prints it once.
#   bash /opt/zenithcore/deploy/review/set-password.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
ENV=deploy/review/.env
NEW="${REVIEW_PASS:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)}"
HASH=$(docker run --rm caddy:2.8.4-alpine caddy hash-password --plaintext "$NEW")
sed -i "s|^REVIEW_HASH=.*|REVIEW_HASH='$HASH'|" "$ENV"
if grep -q '^REVIEW_COOKIE=' "$ENV"; then sed -i "s|^REVIEW_COOKIE=.*|REVIEW_COOKIE=$(openssl rand -hex 24)|" "$ENV"
else echo "REVIEW_COOKIE=$(openssl rand -hex 24)" >> "$ENV"; fi
rm -f deploy/review/.review-password
docker compose -f docker-compose.yml -f deploy/review/docker-compose.review.yml --env-file "$ENV" up -d --force-recreate --wait caddy
echo "New review password for user $(grep '^REVIEW_USER=' "$ENV" | cut -d= -f2): $NEW"
echo "(shown once – copy it into a password manager; do not screenshot it)"
