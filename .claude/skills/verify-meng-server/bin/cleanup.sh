#!/bin/sh
# Stop the server that launch.sh started on <port>, copy its log into the evidence folder, and delete the run folder and its data.
# Usage: cleanup.sh <port>
# Evidence folder: $MENG_EVIDENCE, default /tmp/meng-evidence/verify-meng-server. Cleanup never deletes it.
set -eu
port=${1:?usage: cleanup.sh <port>}
run=/tmp/meng-verify/$port
evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-server}
[ -d "$run" ] || { echo "cleanup: nothing to clean for port $port"; exit 0; }
if [ -f "$run/server.pid" ]; then
  pid=$(cat "$run/server.pid")
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid"
    tries=0
    while kill -0 "$pid" 2>/dev/null && [ "$tries" -lt 50 ]; do sleep 0.2; tries=$((tries + 1)); done
    kill -0 "$pid" 2>/dev/null && kill -KILL "$pid"
  fi
fi
mkdir -p "$evidence"
[ -f "$run/server.log" ] && cp "$run/server.log" "$evidence/server-$port.log"
rm -rf "$run"
echo "cleanup: stopped port $port, server log kept at $evidence/server-$port.log"
