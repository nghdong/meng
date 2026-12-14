#!/bin/sh
# Start the image with the docker run line of design.md section 1, beside a fake Anthropic container, and wait until GET /healthz answers 200.
# Usage: container-launch.sh <name> <port> [--delay-ms <ms>] [--keep-data] [--tag <tag>]
# Names, with P=$MENG_CT_PREFIX (default meng-verify): container P-<name>, fake P-<name>-fake, network P-<name>-net, volumes P-<name>-data and P-<name>-backup.
# --delay-ms spaces the fake's four answer chunks, so a stream lasts about 4 x delay. --keep-data reuses the data volume of an earlier run.
# The server reaches the fake through ANTHROPIC_BASE_URL. The fake runs tests/fakes/anthropic.ts, mounted read-only into oven/bun:1.4.4-slim.
set -eu
usage='usage: container-launch.sh <name> <port> [--delay-ms <ms>] [--keep-data] [--tag <tag>]'
name=${1:?$usage}
port=${2:?$usage}
shift 2
prefix=${MENG_CT_PREFIX:-meng-verify}
delay=0
keep=0
tag=head
while [ $# -gt 0 ]; do
  case $1 in
    --delay-ms) delay=$2; shift 2 ;;
    --keep-data) keep=1; shift ;;
    --tag) tag=$2; shift 2 ;;
    *) echo "container-launch: unknown flag $1" >&2; exit 2 ;;
  esac
done
root=$(cd "$(dirname "$0")/../../../.." && pwd)
c=$prefix-$name
if docker ps -a --format '{{.Names}}' | grep -qx "$c"; then
  echo "container-launch: $c exists. Stop it, or run container-cleanup.sh $name first." >&2
  exit 1
fi
docker network inspect "$c-net" >/dev/null 2>&1 || docker network create "$c-net" >/dev/null
[ "$keep" = 1 ] || docker volume rm -f "$c-data" >/dev/null
docker volume create "$c-data" >/dev/null
docker volume create "$c-backup" >/dev/null
docker rm -f "$c-fake" >/dev/null 2>&1 || true
docker run -d --name "$c-fake" --network "$c-net" --network-alias fake -v "$root/tests/fakes:/fakes:ro" \
  oven/bun:1.4.4-slim bun /fakes/anthropic.ts --port 8080 --delay-ms "$delay" >/dev/null
docker run -d --name "$c" --network "$c-net" -p "127.0.0.1:$port:8787" --stop-timeout 40 \
  -v "$c-data:/data" -v "$c-backup:/backup" \
  -e MENG_PUBLIC_URL="http://localhost:$port" -e MENG_SIGNING_KEY=lane-signing-key-not-a-secret-0123456789 \
  -e GOOGLE_CLIENT_ID=fake -e GOOGLE_CLIENT_SECRET=fake \
  -e ANTHROPIC_API_KEY=fake-key -e ANTHROPIC_BASE_URL=http://fake:8080 -e MENG_PROJECT_UNITS_PER_MONTH=1000000 \
  -e MENG_GUEST_UNITS_LIFETIME="${MENG_GUEST_UNITS_LIFETIME:-1000}" -e MENG_GUEST_POOL_UNITS_PER_DAY=1000000 \
  -e MENG_TRUSTED_PROXY_HOPS=1 -e MENG_EXTENSION_IDS=abcdefghijklmnopabcdefghijklmnop \
  "$prefix-server:$tag" >/dev/null
tries=0
while [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/healthz")" != 200 ]; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$c")" != true ]; then
    echo "container-launch: $c exited with $(docker inspect -f '{{.State.ExitCode}}' "$c") before it was ready. Its log:" >&2
    docker logs "$c" >&2
    exit 1
  fi
  tries=$((tries + 1))
  if [ "$tries" -ge 100 ]; then
    echo "container-launch: GET /healthz did not answer 200 within 20 s" >&2
    exit 1
  fi
  sleep 0.2
done
echo "$c"
