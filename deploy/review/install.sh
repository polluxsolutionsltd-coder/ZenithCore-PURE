#!/usr/bin/env bash
# ZenithCore review server – one-time install on a fresh Ubuntu 22.04/24.04 VPS (e.g. Contabo).
#
# Run as root on the server:
#   curl -fsSL https://raw.githubusercontent.com/... (or copy this file) > install.sh
#   GITHUB_TOKEN=<read-only token> DOMAIN=review.example.com ACME_EMAIL=it@example.com bash install.sh
#
# Settings (environment variables):
#   GITHUB_TOKEN   fine-grained token with read access to ZenithCore-PURE (the repository is private)
#   DOMAIN         optional. With a domain whose DNS A record points here: HTTPS at https://DOMAIN
#                  and the CBS sandbox at https://cbs.DOMAIN. Without: http://<server-ip> and :8090.
#   ACME_EMAIL     e-mail for the HTTPS certificate (needed with DOMAIN)
#   REVIEW_USER    shared review login (default: millenium)
#   REVIEW_PASS    shared review password (default: generated and printed once)
#   BRANCH         branch to deploy (default: main)
#
# What it does: installs Docker, opens only ports 22/80/443/8090, clones the repository to
# /opt/zenithcore, writes deploy/review/.env with random secrets, starts the stack behind
# Caddy (HTTPS + password), loads the demonstration data, and adds a nightly reset at 03:00.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
: "${GITHUB_TOKEN:?Set GITHUB_TOKEN (read access to ZenithCore-PURE)}"
DOMAIN="${DOMAIN:-}"; BRANCH="${BRANCH:-main}"; REVIEW_USER="${REVIEW_USER:-millenium}"
if [ -n "$DOMAIN" ]; then : "${ACME_EMAIL:?Set ACME_EMAIL for the HTTPS certificate}"; fi
DIR=/opt/zenithcore

echo "== Docker"
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
docker compose version >/dev/null

echo "== Firewall"
if command -v ufw >/dev/null; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 8090/tcp >/dev/null
  ufw --force enable >/dev/null
fi

echo "== Code"
if [ -d "$DIR/.git" ]; then git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q -B "$BRANCH" "origin/$BRANCH"
else git clone -q --branch "$BRANCH" "https://x-access-token:${GITHUB_TOKEN}@github.com/polluxsolutionsltd-coder/ZenithCore-PURE.git" "$DIR"; fi
git -C "$DIR" remote set-url origin "https://x-access-token:${GITHUB_TOKEN}@github.com/polluxsolutionsltd-coder/ZenithCore-PURE.git"
cd "$DIR"

echo "== Settings"
ENV=deploy/review/.env
if [ ! -f "$ENV" ]; then
  rnd() { openssl rand -hex 24; }
  REVIEW_PASS="${REVIEW_PASS:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)}"
  HASH=$(docker run --rm caddy:2.8.4-alpine caddy hash-password --plaintext "$REVIEW_PASS")
  IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')
  if [ -n "$DOMAIN" ]; then SITE="$DOMAIN"; CBS_ADDR="cbs.$DOMAIN"; CBS_PUB="https://cbs.$DOMAIN"
  else SITE=":80"; CBS_ADDR=":8090"; CBS_PUB="http://$IP:8090"; fi
  umask 077
  cat > "$ENV" <<EOF
SITE_ADDRESS=$SITE
CBS_ADDRESS=$CBS_ADDR
CBS_PUBLIC_URL=$CBS_PUB
ACME_EMAIL=${ACME_EMAIL:-admin@localhost}
REVIEW_USER=$REVIEW_USER
REVIEW_HASH='$HASH'
REVIEW_COOKIE=$(rnd)
DB_PASSWORD=$(rnd)
JWT_SECRET=$(rnd)
SIGNING_SECRET=$(rnd)
TOTP_KEY=$(rnd)
COUNTRY_PACK=sy
EOF
  echo "$REVIEW_PASS" > deploy/review/.review-password
  NEW_PASS=1
fi

echo "== Start"
DC="docker compose -f docker-compose.yml -f deploy/review/docker-compose.review.yml --env-file $ENV"
$DC up -d --build --wait
$DC exec -T api npm run -s db:seed

echo "== Nightly reset of the demonstration data (03:00 server time)"
cat > /etc/cron.d/zenithcore-reset <<EOF
0 3 * * * root cd $DIR && $DC exec -T api npm run -s db:seed >> /var/log/zenithcore-reset.log 2>&1
EOF

. "$ENV"
URL=$([ -n "$DOMAIN" ] && echo "https://$DOMAIN" || echo "http://$(curl -fsS https://api.ipify.org)")
echo
echo "ZenithCore review server is up: $URL"
echo "CBS sandbox:                    $CBS_PUBLIC_URL"
echo "Review login:                   $REVIEW_USER / $(cat deploy/review/.review-password)"
[ "${NEW_PASS:-0}" = 1 ] && echo "(Password saved in $DIR/deploy/review/.review-password – share it, then delete that file.)"
echo "Demo sign-in accounts are listed on the sign-in page; their password is Demo@2027."
echo "Update to the latest code: bash $DIR/deploy/review/update.sh"
