#!/bin/sh
# Runs on the VM as root, under meng-deployer.service. Waits for a deploy request in the instance metadata
# `meng-deploy` ("<image> <request id>"), then backs up, switches, checks /healthz, and rolls back on failure.
# It reports each step in the guest attribute meng/deploy as "<state> <request id> <image> <detail>",
# which deploy.sh reads from the runner. States: running, ok, rolled-back, broken, failed.
#
# The VM needs no permission beyond what it has: it never writes the metadata. The image it runs is the file
# $STATE/image, which start.sh reads; the metadata `meng-image` is only the fallback for a VM with no such file.
set -u
META=http://metadata.google.internal/computeMetadata/v1
STATE=${MENG_STATE:-/var/lib/meng}
URL=${MENG_HEALTH_URL:-https://meng-app.nguyenhuydong.com/healthz}
TRIES=${MENG_HEALTH_TRIES:-30}
INTERVAL=${MENG_HEALTH_INTERVAL:-5}
BACKUP=${MENG_BACKUP_CMD:-/opt/meng/backup.sh}
# Tests set MENG_DEPLOYER_ONCE=1 to handle one answer of the metadata server and stop.
ONCE=${MENG_DEPLOYER_ONCE:-0}

log() { echo "meng-deployer: $*" >&2; }
report() {
  log "$*"
  curl -fsS -X PUT -H 'Metadata-Flavor: Google' --data "$* $(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$META/instance/guest-attributes/meng/deploy" >/dev/null 2>&1 || log 'could not write the guest attribute: is enable-guest-attributes set?'
}
running_image() { docker inspect -f '{{.Config.Image}}' meng 2>/dev/null; }

# Healthy: the meng container runs the image asked for, and /healthz answers ok through the tunnel.
healthy() {
  i=0
  while [ "$i" -lt "$TRIES" ]; do
    sleep "$INTERVAL"
    if [ "$(running_image)" = "$1" ] && [ "$(curl -fsS --max-time 5 "$URL" 2>/dev/null || true)" = ok ]; then return 0; fi
    i=$((i + 1))
  done
  return 1
}

switch() {
  printf '%s\n' "$1" > "$STATE/image.new" && mv "$STATE/image.new" "$STATE/image"
  # systemd stops the stack with SIGTERM: meng drains within its 40 s grace period.
  systemctl restart meng
}

deploy() {
  want=$1 id=$2
  previous=$(cat "$STATE/image" 2>/dev/null || true)
  if [ "$want" = "$previous" ] && [ "$(running_image)" = "$want" ]; then
    report "ok $id $want already-live"
    return
  fi
  report "running $id $want pull"
  # Pull before the stop, so the server is down only for the restart.
  if ! docker pull --quiet "$want" >/dev/null; then
    report "failed $id $want pull-failed"
    return
  fi
  if [ -z "$previous" ]; then
    switch "$want"
    if healthy "$want"; then report "ok $id $want first-image"; else report "broken $id $want first-image-unhealthy"; fi
    return
  fi
  report "running $id $want backup"
  tag=$(printf '%s' "${want##*/}" | sed 's/@.*//; s/^[^:]*://; s/[^A-Za-z0-9._-]/-/g')
  if ! backup=$("$BACKUP" "pre-$tag"); then
    report "failed $id $want backup-failed"
    return
  fi
  report "running $id $want switch $backup"
  switch "$want"
  if healthy "$want"; then
    report "ok $id $want $backup"
    return
  fi
  log "$want failed /healthz: rolling back to $previous"
  switch "$previous"
  if healthy "$previous"; then
    report "rolled-back $id $want $previous $backup"
  else
    # The old server refuses a file that a newer migration touched, so it fails here without writing.
    # A restore loses the writes made after the backup, so a person decides: deploy/gcp/README.md, "When a deploy breaks".
    report "broken $id $want $previous $backup"
  fi
}

mkdir -p "$STATE"
etag=0
while true; do
  headers=$(mktemp) body=$(mktemp)
  code=$(curl -sS -o "$body" -D "$headers" -w '%{http_code}' -H 'Metadata-Flavor: Google' \
    "$META/instance/attributes/meng-deploy?wait_for_change=true&timeout_sec=3600&last_etag=$etag" 2>/dev/null || echo 000)
  if [ "$code" = 200 ]; then
    etag=$(sed -n 's/^[Ee][Tt]ag: *//p' "$headers" | tr -d '\r')
    set -f
    # shellcheck disable=SC2046
    set -- $(cat "$body")
    set +f
    want=${1:-} id=${2:-}
    if [ -n "$want" ] && [ -n "$id" ] && [ "$id" != "$(cat "$STATE/handled" 2>/dev/null || true)" ]; then
      printf '%s\n' "$id" > "$STATE/handled"
      deploy "$want" "$id"
    fi
  else
    # 404: no request yet. Anything else: the metadata server is busy or the network is down.
    etag=0
    [ "$ONCE" = 1 ] || sleep 30
  fi
  rm -f "$headers" "$body"
  [ "$ONCE" = 1 ] && exit 0
done
