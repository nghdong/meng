#!/bin/sh
# Close the browser sessions open.sh started for <port>, stop the server launch.sh started, copy its log into the evidence folder, and delete the run folder.
# Usage: cleanup.sh <port>
# Evidence folder: $MENG_EVIDENCE, default /tmp/meng-evidence/verify-meng-web. Cleanup never deletes it.
set -eu
port=${1:?usage: cleanup.sh <port>}
run=/tmp/meng-verify-web/$port
evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-web}
[ -d "$run" ] || { echo "cleanup: nothing to clean for port $port"; exit 0; }
if [ -f "$run/sessions" ]; then
  while read -r session; do
    [ -n "$session" ] && agent-browser --session "$session" close >/dev/null 2>&1 || true
  done <"$run/sessions"
fi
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
echo "cleanup: closed the sessions of port $port, stopped its server, log kept at $evidence/server-$port.log"
