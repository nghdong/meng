#!/bin/sh
# Runs on the VM as root. Writes a backup of the live database into the meng-backup volume and keeps the newest $KEEP
# of its kind: the kind is the label up to its first dash, so nightly backups and pre-deploy ones (pre-<version>)
# never push each other out.
#
#   /opt/meng/backup.sh <label>      e.g. nightly, or pre-0.3.0 before a deploy
#
# `meng backup` copies a consistent snapshot of the running server (VACUUM INTO) and puts it in place only after
# it passes SQLite's integrity check, so a file listed here is always a whole, readable database.
# Prints the path of the new backup inside the container (/backup/<file>) on stdout.
set -eu
label=${1:?usage: backup.sh <label>}
KEEP=${MENG_BACKUPS_KEPT:-7}
VOLUME=${MENG_BACKUP_DIR:-/var/lib/docker/volumes/meng-backup/_data}
case $label in
  *[!A-Za-z0-9._-]*) echo "backup.sh: the label may hold only letters, digits, dot, dash and underscore: $label" >&2; exit 2 ;;
esac
file=$label-$(date -u +%Y%m%dT%H%M%SZ).sqlite
docker exec meng meng backup "/backup/$file" >&2
kind=${label%%-*}
# Newest first by modification time; a .tmp left by a cut run is not a backup and is not counted.
# shellcheck disable=SC2012
ls -1t "$VOLUME/$kind"-*.sqlite 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "backup.sh: pruned $(basename "$old")" >&2
done
echo "/backup/$file"
