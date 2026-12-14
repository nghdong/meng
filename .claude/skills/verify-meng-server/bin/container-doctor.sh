#!/bin/sh
# Read-only. Check that the container runs, that PID 1 inside it is `meng serve`, that GET /healthz answers 200, and that the fake runs.
# Usage: container-doctor.sh <name> <port>
set -eu
name=${1:?usage: container-doctor.sh <name> <port>}
port=${2:?usage: container-doctor.sh <name> <port>}
c=${MENG_CT_PREFIX:-meng-verify}-$name
[ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = true ] || { echo "doctor: $c is not running" >&2; exit 1; }
pid1=$(docker exec "$c" sh -c 'tr "\0" " " </proc/1/cmdline')
case $pid1 in
  *"/usr/local/bin/meng serve"*) ;;
  *) echo "doctor: PID 1 is '$pid1', not meng serve" >&2; exit 1 ;;
esac
health=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/healthz")
[ "$health" = 200 ] || { echo "doctor: GET /healthz answered $health" >&2; exit 1; }
[ "$(docker inspect -f '{{.State.Running}}' "$c-fake" 2>/dev/null)" = true ] || { echo "doctor: the fake provider $c-fake is not running" >&2; exit 1; }
echo "doctor: ok container=$c pid1='$pid1' port=$port fake=$c-fake"
