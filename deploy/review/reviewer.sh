#!/usr/bin/env bash
# Review logins for people outside the team (an expert, the JV partner, an evaluator):
# each gets their own name and password at the review gate, and can be switched off alone.
#   bash /opt/zenithcore/deploy/review/reviewer.sh add <name>      # prints the password once
#   bash /opt/zenithcore/deploy/review/reviewer.sh remove <name>   # also signs every browser out of the gate
#   bash /opt/zenithcore/deploy/review/reviewer.sh list
# A password of your own: REVIEWER_PASS='…' bash … add <name>
set -euo pipefail
cd "$(dirname "$0")/../.."
DIR=deploy/review/reviewers; ENV=deploy/review/.env
DC="docker compose -f docker-compose.yml -f deploy/review/docker-compose.review.yml --env-file $ENV"
cmd="${1:-list}"; name="${2:-}"
valid() { [[ "$name" =~ ^[a-z0-9][a-z0-9._-]{2,31}$ ]] || { echo "Name: 3-32 small letters, digits, dot, dash or underscore." >&2; exit 1; }; }
case "$cmd" in
  add)
    valid
    [ "$name" != "$(grep '^REVIEW_USER=' "$ENV" | cut -d= -f2)" ] || { echo "That is the team's own login." >&2; exit 1; }
    [ ! -e "$DIR/$name.login" ] || { echo "Reviewer $name exists already (remove it first)." >&2; exit 1; }
    PASS="${REVIEWER_PASS:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-14)}"
    HASH=$($DC exec -T caddy caddy hash-password --plaintext "$PASS")
    mkdir -p "$DIR"; echo "$name $HASH" > "$DIR/$name.login"; chmod 600 "$DIR/$name.login"
    $DC exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1
    IP=$(curl -s --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')
    echo
    echo "Reviewer login created (the password is shown once):"
    echo "  Address:   http://$IP"
    echo "  Login box: $name / $PASS"
    echo "  Then sign in to ZenithCore with any demonstration account on the sign-in page; password Demo@2027"
    echo "Remove it after the review: bash $0 remove $name"
    ;;
  remove)
    valid
    [ -e "$DIR/$name.login" ] || { echo "No reviewer called $name." >&2; exit 1; }
    rm -f "$DIR/$name.login"
    # browsers that passed the gate keep a review cookie: a new one signs everybody out of the gate
    sed -i "s|^REVIEW_COOKIE=.*|REVIEW_COOKIE=$(openssl rand -hex 24)|" "$ENV"
    $DC up -d --force-recreate --wait caddy >/dev/null 2>&1
    echo "Reviewer $name removed. Everyone, the team included, enters the review password once more."
    ;;
  list)
    found=0
    for f in "$DIR"/*.login; do [ -e "$f" ] || continue; found=1; echo "  $(basename "$f" .login)   added $(date -r "$f" '+%Y-%m-%d %H:%M')"; done
    [ $found = 1 ] || echo "  No reviewer logins."
    ;;
  *) echo "Usage: $0 add <name> | remove <name> | list" >&2; exit 1 ;;
esac
