#!/bin/sh
# Start the lane server on 127.0.0.1:<port> with an empty data folder, and wait until GET /healthz answers 200.
# Usage: launch.sh <port> [--delay-ms <ms>]
# Environment variables set by the caller reach parseConfig. Set one to the empty string to unset it.
# Prints the run folder, /tmp/meng-verify/<port>, which holds server.pid, server.log and data/.
set -eu
port=${1:?usage: launch.sh <port> [--delay-ms <ms>]}
shift
root=$(cd "$(dirname "$0")/../../../.." && pwd)
run=/tmp/meng-verify/$port
if [ -f "$run/server.pid" ] && kill -0 "$(cat "$run/server.pid")" 2>/dev/null; then
  echo "launch: a run already owns port $port ($run). Run cleanup.sh $port first." >&2
  exit 1
fi
if lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "launch: port $port is held by a process this skill did not start. Pick another port." >&2
  exit 1
fi
rm -rf "$run"
mkdir -p "$run/data"
cd "$root"
nohup bun tests/server/serve.ts --port "$port" --dir "$run/data" "$@" >"$run/server.log" 2>&1 &
echo $! >"$run/server.pid"
tries=0
while [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/healthz")" != 200 ]; do
  if ! kill -0 "$(cat "$run/server.pid")" 2>/dev/null; then
    echo "launch: the server exited before it was ready. Its log:" >&2
    cat "$run/server.log" >&2
    exit 1
  fi
  tries=$((tries + 1))
  if [ "$tries" -ge 100 ]; then
    echo "launch: GET /healthz did not answer 200 within 20 s" >&2
    exit 1
  fi
  sleep 0.2
done
echo "$run"
