#!/bin/sh
# Runs on the VM as root. Writes a backup of the live database into the meng-backup volume and keeps the newest $KEEP
# of its kind: the kind is the label up to its first dash, so nightly backups and pre-deploy ones (pre-<version>)
# never push each other out. Nightly and pre-deploy backups also go once they are $DAYS days old, whatever their number,
# because the webapp tells whoever deletes something how long a backup may still hold it (MENG_BACKUP_DAYS in
# compose.yaml: change both together). A kind made by hand (cap, before-restore) is not touched by age.
#
#   /opt/meng/backup.sh <label> [image]      e.g. nightly, or pre-0.3.0 before a deploy
#
# When the meng container does not answer (a server that crashes at start, say after a failed migration), the copy is
# made by a one-off container of [image], or of the image in /var/lib/meng/image, over the same volumes. The backup
# opens the file without the migration check of the server, so an image older than the file can still copy it.
#
# `meng backup` copies a consistent snapshot of the running server (VACUUM INTO) and puts it in place only after
# it passes SQLite's integrity check, so a file listed here is always a whole, readable database.
# Prints the path of the new backup inside the container (/backup/<file>) on stdout.
set -eu
label=${1:?usage: backup.sh <label> [image]}
image=${2:-$(cat "${MENG_STATE:-/var/lib/meng}/image" 2>/dev/null || true)}
KEEP=${MENG_BACKUPS_KEPT:-7}
DAYS=${MENG_BACKUP_DAYS:-14}
VOLUME=${MENG_BACKUP_DIR:-/var/lib/docker/volumes/meng-backup/_data}
case $label in
  *[!A-Za-z0-9._-]*) echo "backup.sh: the label may hold only letters, digits, dot, dash and underscore: $label" >&2; exit 2 ;;
esac
file=$label-$(date -u +%Y%m%dT%H%M%SZ).sqlite
write_backup() {
  docker exec meng meng backup "/backup/$file" >&2 && return
  [ -n "$image" ] || { echo 'backup.sh: meng does not answer and no image is known for a one-off backup' >&2; return 1; }
  echo "backup.sh: meng does not answer; backing up with a one-off container of $image" >&2
  docker run --rm --entrypoint meng -v meng-data:/data -v meng-backup:/backup "$image" backup "/backup/$file" >&2
}
failed=0
write_backup || failed=$?
# Also after a failed backup, or what people deleted would outlive the days they were told. The newest one stays whatever
# its age: while no new one can be written, it may be the only copy left.
# shellcheck disable=SC2012
newest=$(ls -1t "$VOLUME"/nightly-*.sqlite "$VOLUME"/pre-*.sqlite 2>/dev/null | head -n 1 || true)
find "$VOLUME" -maxdepth 1 -type f \( -name 'nightly-*.sqlite' -o -name 'pre-*.sqlite' \) -mmin +"$((DAYS * 1440))" | while read -r old; do
  [ "$old" != "$newest" ] || continue
  rm -f -- "$old"
  echo "backup.sh: pruned $(basename "$old"), older than $DAYS days" >&2
done
[ "$failed" -eq 0 ] || { echo "backup.sh: no backup was written" >&2; exit "$failed"; }
kind=${label%%-*}
# Newest first by modification time; a .tmp left by a cut run is not a backup and is not counted.
# shellcheck disable=SC2012
ls -1t "$VOLUME/$kind"-*.sqlite 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "backup.sh: pruned $(basename "$old")" >&2
done
echo "/backup/$file"
