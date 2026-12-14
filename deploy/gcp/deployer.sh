#!/bin/sh
# Runs on the VM as root, under meng-deployer.service. Polls the public GitHub API for the newest deployment of the
# environment `meng-vm` of nghdong/meng, whose payload names the image. Then it pulls, backs up, switches, checks
# /healthz inside the VM, and goes back to the previous image on failure.
# It reports each step in the guest attribute meng/deploy as "<state> <deployment id> <image> <detail>",
# which deploy.sh reads. States: running, ok, rolled-back, broken, failed, refused.
#
# GitHub needs no write permission on GCP for this: only a writer of the repository can create a deployment, and
# the VM runs only an image of docker.io/nghdong/meng-server pinned by digest. The image it runs is the file
# $STATE/image, which start.sh reads.
set -u
META=http://metadata.google.internal/computeMetadata/v1
STATE=${MENG_STATE:-/var/lib/meng}
API=${MENG_DEPLOY_API:-https://api.github.com/repos/nghdong/meng/deployments?environment=meng-vm&per_page=1}
ALLOWED=${MENG_IMAGE_PATTERN:-'^docker\.io/nghdong/meng-server:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$'}
TUNNEL=${MENG_TUNNEL_URL:-https://meng-app.nguyenhuydong.com/healthz}
TRIES=${MENG_HEALTH_TRIES:-30}
INTERVAL=${MENG_HEALTH_INTERVAL:-5}
POLL=${MENG_POLL_SECONDS:-60}
BACKUP=${MENG_BACKUP_CMD:-/opt/meng/backup.sh}
# Tests set MENG_DEPLOYER_ONCE=1 to handle one answer of the GitHub API and stop.
ONCE=${MENG_DEPLOYER_ONCE:-0}

log() { echo "meng-deployer: $*" >&2; }
report() {
  log "$*"
  curl -fsS -X PUT -H 'Metadata-Flavor: Google' --data "$* $(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$META/instance/guest-attributes/meng/deploy" >/dev/null 2>&1 || log 'could not write the guest attribute: is enable-guest-attributes set?'
}
running_image() { docker inspect -f '{{.Config.Image}}' meng 2>/dev/null; }
# The server inside the container, without the tunnel: a hiccup of Cloudflare must not roll back a good release.
local_ok() {
  docker exec meng bun -e 'const r = await fetch("http://127.0.0.1:8787/healthz"); process.exit((await r.text()) === "ok" ? 0 : 1)' >/dev/null 2>&1
}

healthy() {
  i=0
  while [ "$i" -lt "$TRIES" ]; do
    sleep "$INTERVAL"
    if [ "$(running_image)" = "$1" ] && local_ok; then return 0; fi
    i=$((i + 1))
  done
  return 1
}
tunnel_note() {
  if [ "$(curl -fsS --max-time 10 "$TUNNEL" 2>/dev/null || true)" = ok ]; then echo tunnel-ok; else echo tunnel-unreachable; fi
}

switch() {
  printf '%s\n' "$1" > "$STATE/image.new" && mv "$STATE/image.new" "$STATE/image"
  # systemd stops the stack with SIGTERM: meng drains within its 40 s grace period.
  systemctl restart meng
}

deploy() {
  want=$1 id=$2
  if ! printf '%s' "$want" | grep -Eq "$ALLOWED"; then
    report "refused $id $want not-an-allowed-image"
    return
  fi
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
    if healthy "$want"; then report "ok $id $want first-image $(tunnel_note)"; else report "broken $id $want first-image-unhealthy"; fi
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
    report "ok $id $want $backup $(tunnel_note)"
    # Keep only the images in use; the one just replaced is not needed again once the new one is healthy.
    docker image prune --all --force >/dev/null 2>&1 || true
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
etag=
while true; do
  headers=$(mktemp) body=$(mktemp)
  # A conditional request that answers 304 does not count against the 60 an hour GitHub allows without a token.
  code=$(curl -sS -o "$body" -D "$headers" -w '%{http_code}' --max-time 30 -H 'Accept: application/vnd.github+json' \
    ${etag:+-H "If-None-Match: $etag"} "$API" 2>/dev/null || echo 000)
  if [ "$code" = 200 ]; then
    etag=$(sed -n 's/^[Ee][Tt]ag: *//p' "$headers" | tr -d '\r')
    id=$(jq -r '.[0].id // empty' "$body")
    want=$(jq -r '.[0].payload.image // empty' "$body")
    if [ -n "$id" ] && [ -n "$want" ] && [ "$id" != "$(cat "$STATE/handled" 2>/dev/null || true)" ]; then
      printf '%s\n' "$id" > "$STATE/handled"
      deploy "$want" "$id"
    fi
  fi
  rm -f "$headers" "$body"
  [ "$ONCE" = 1 ] && exit 0
  sleep "$POLL"
done
