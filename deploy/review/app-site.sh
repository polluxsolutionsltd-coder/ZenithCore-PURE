#!/usr/bin/env bash
# Gives another platform on this server its own address behind the front door (Caddy owns 80/443).
#   bash /opt/zenithcore/deploy/review/app-site.sh erp.example.co.ke zenithcore-web:80
#   bash /opt/zenithcore/deploy/review/app-site.sh --remove erp.example.co.ke
# The platform's web container must be on Caddy's Docker network (zenithcore_default), or, for a
# service running on the server itself, use host.docker.internal:PORT. The address gets its own
# HTTPS certificate and no review password (the platform has its own sign-in).
# Writes deploy/review/site.d/apps/<address>.caddy (not in git), checks the whole configuration
# and reloads Caddy without a restart. If the check fails, the previous file is put back.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
cd "$(dirname "$0")/../.."
DC="docker compose -f docker-compose.yml -f deploy/review/docker-compose.review.yml --env-file deploy/review/.env"
DIR=deploy/review/site.d/apps
mkdir -p "$DIR"

REMOVE=0
if [ "${1:-}" = --remove ]; then REMOVE=1; shift; fi
DOMAIN="${1:-}"; UPSTREAM="${2:-}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Usage: app-site.sh <address> <container:port>  |  app-site.sh --remove <address>" >&2; exit 1; }
FILE="$DIR/$DOMAIN.caddy"
[ -f "$FILE" ] && cp "$FILE" "$FILE.prev"

if [ $REMOVE = 1 ]; then
  [ -f "$FILE" ] || { echo "No site for $DOMAIN."; exit 0; }
  rm -f "$FILE"
else
  [[ "$UPSTREAM" =~ ^[A-Za-z0-9._-]+:[0-9]+$ ]] || { echo "The second argument is container:port, for example zenithcore-web:80" >&2; exit 1; }
  cat > "$FILE" <<CADDY
# $DOMAIN -> $UPSTREAM (app-site.sh, $(date -u +%F))
$DOMAIN {
	encode gzip
	reverse_proxy $UPSTREAM
}
CADDY
fi

# A Caddy started before this file had the apps import still runs the old Caddyfile.
if ! $DC exec -T caddy grep -q 'site.d/apps' /etc/caddy/Caddyfile; then
  $DC up -d --force-recreate --wait caddy
fi

if $DC exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/app-site.log 2>&1 \
   && $DC exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >>/tmp/app-site.log 2>&1; then
  rm -f "$FILE.prev"
  if [ $REMOVE = 1 ]; then echo "Removed $DOMAIN."; else echo "https://$DOMAIN now goes to $UPSTREAM (certificate issued once DNS points here)."; fi
else
  if [ -f "$FILE.prev" ]; then mv "$FILE.prev" "$FILE"; else rm -f "$FILE"; fi
  echo "Caddy rejected the change; put the previous settings back. Details:" >&2
  tail -20 /tmp/app-site.log >&2
  exit 1
fi
