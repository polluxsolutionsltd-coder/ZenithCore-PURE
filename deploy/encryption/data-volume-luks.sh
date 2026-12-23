#!/usr/bin/env bash
# ZenithCore SIFMIS – encryption at rest of the database volume (GS 1.5.9): AES-256 (XTS) with LUKS2.
#
# Run once, as root, on the database server, on an EMPTY block device, before PostgreSQL's data directory
# is placed on it. Everything PostgreSQL writes – tables, indexes, write-ahead log, temporary files – is then
# encrypted with AES-256; the key is unlocked at boot from a key file kept off the volume (or a TPM / HSM /
# key-management service in production, as the Ministry's security policy decides).
#
#   DEVICE=/dev/sdb KEYFILE=/root/zc-data.key MOUNT=/var/lib/postgresql deploy/encryption/data-volume-luks.sh
#
# Backups are encrypted separately (scripts/backup.sh, AES-256) and the network with TLS 1.2+ (Caddy).
set -euo pipefail
DEVICE="${DEVICE:?the empty block device, e.g. /dev/sdb}"
KEYFILE="${KEYFILE:-/root/zc-data.key}"
MOUNT="${MOUNT:-/var/lib/postgresql}"
NAME="${NAME:-zcdata}"
[ "$(id -u)" = 0 ] || { echo "Run as root" >&2; exit 1; }
if blkid "$DEVICE" >/dev/null 2>&1; then echo "$DEVICE is not empty: refusing to format it" >&2; exit 1; fi
command -v cryptsetup >/dev/null || apt-get install -y cryptsetup
[ -f "$KEYFILE" ] || { umask 077; head -c 64 /dev/urandom > "$KEYFILE"; }
cryptsetup luksFormat --batch-mode --type luks2 --cipher aes-xts-plain64 --key-size 512 --hash sha512 --pbkdf argon2id --key-file "$KEYFILE" "$DEVICE"
cryptsetup open --key-file "$KEYFILE" "$DEVICE" "$NAME"
mkfs.ext4 -q -L zcdata "/dev/mapper/$NAME"
mkdir -p "$MOUNT"
UUID="$(blkid -s UUID -o value "$DEVICE")"
grep -q "^$NAME " /etc/crypttab 2>/dev/null || echo "$NAME UUID=$UUID $KEYFILE luks,discard" >> /etc/crypttab
grep -q "/dev/mapper/$NAME" /etc/fstab || echo "/dev/mapper/$NAME $MOUNT ext4 defaults,noatime 0 2" >> /etc/fstab
mount "$MOUNT"
cryptsetup status "$NAME" | grep -E "cipher|keysize"
echo "Encrypted volume ready at $MOUNT (AES-256 XTS, LUKS2). Keep a copy of $KEYFILE with the key custodian."
