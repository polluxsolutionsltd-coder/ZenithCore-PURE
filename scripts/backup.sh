#!/usr/bin/env bash
# ZenithCore FMIS – database backup.
# Usage: DATABASE_URL=... [BACKUP_DIR=backups] [BACKUP_KEEP_DAYS=14] [BACKUP_GPG_RECIPIENT=key | BACKUP_PASSPHRASE_FILE=file] scripts/backup.sh
# Writes a pg_dump custom-format archive with a SHA-256 checksum, checks the archive can be read,
# encrypts it with AES-256 (GS 1.5.9) and deletes backups older than the retention period.
#   BACKUP_GPG_RECIPIENT     public-key encryption to the custodian's key; the session key is AES-256
#   BACKUP_PASSPHRASE_FILE   symmetric AES-256 with a passphrase kept in a file (or a key vault mount)
# In production one of the two is required (BACKUP_REQUIRE_ENCRYPTION=1 refuses to write a clear backup).
set -euo pipefail
URL="${DATABASE_URL:?DATABASE_URL is required}"
DIR="${BACKUP_DIR:-backups}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
mkdir -p "$DIR"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$DIR/zenithcore-$TS.dump"

pg_dump --format=custom --no-owner --no-privileges --file="$FILE.part" "$URL"
pg_restore --list "$FILE.part" > /dev/null          # the archive is complete and readable
mv "$FILE.part" "$FILE"
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  gpg --batch --yes --cipher-algo AES256 --personal-cipher-preferences AES256 --recipient "$BACKUP_GPG_RECIPIENT" --output "$FILE.gpg" --encrypt "$FILE"
  rm -f "$FILE"
  FILE="$FILE.gpg"
elif [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$FILE.gpg" "$FILE"
  rm -f "$FILE"
  FILE="$FILE.gpg"
elif [ "${BACKUP_REQUIRE_ENCRYPTION:-0}" = "1" ]; then
  rm -f "$FILE"
  echo "Refusing to keep an unencrypted backup: set BACKUP_GPG_RECIPIENT or BACKUP_PASSPHRASE_FILE" >&2
  exit 2
fi
( cd "$DIR" && sha256sum "$(basename "$FILE")" > "$(basename "$FILE").sha256" )
find "$DIR" -name 'zenithcore-*.dump*' -mtime +"$KEEP" -delete
echo "$FILE"
