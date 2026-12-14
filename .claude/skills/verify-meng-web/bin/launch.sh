#!/bin/sh
# Build the webapp and the extension, seed the vault of the fake Google user 'tester', then start the lane server on <port> and wait until GET /healthz answers 200.
# Usage: launch.sh <port> [seed args...]
# Seed args go to tests/reads/seed.ts. Default: --lookups 2000 --lemmas 300. A vault for one heavy word: --lookups 52000 --lemmas 300 --big 50000.
# The server also serves the fixture pages of ../fixtures at /fixtures/, and the fake dictionary sources listen on <port>+1.
# The extension is built into <run>/ext with backend http://localhost:<port>, the fake dictionary, and the pinned key of ../ext/key.b64,
# and the server lets exactly that extension id sign in (MENG_EXTENSION_IDS).
# Prints the run folder, /tmp/meng-verify-web/<port>, which holds server.pid, server.log, seed.json, sessions, ext/, web/ and data/.
set -eu
port=${1:?usage: launch.sh <port> [seed args...]}
shift
[ "$#" -gt 0 ] || set -- --lookups 2000 --lemmas 300
root=$(cd "$(dirname "$0")/../../../.." && pwd)
skill=$(cd "$(dirname "$0")/.." && pwd)
dictionary=$((port + 1))
run=/tmp/meng-verify-web/$port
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
: >"$run/sessions"
cd "$root"
if lsof -nP -iTCP:"$dictionary" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "launch: port $dictionary (the fake dictionary) is held by another process. Pick another port." >&2
  exit 1
fi
bun run --filter @meng/web build >"$run/build.log" 2>&1 || { echo "launch: the webapp build failed. Its log:" >&2; cat "$run/build.log" >&2; exit 1; }
bun apps/extension/build.ts --backend "http://localhost:$port" --dictionary "http://localhost:$dictionary" --key "$skill/ext/key.b64" --probe --out "$run/ext" >"$run/ext-build.log" 2>&1 \
  || { echo "launch: the extension build failed. Its log:" >&2; cat "$run/ext-build.log" >&2; exit 1; }
cp -R apps/web/dist "$run/web"
cp -R "$skill/fixtures" "$run/web/fixtures"
bun tests/reads/seed.ts --db "$run/data/meng.sqlite" "$@" >"$run/seed.json"
MENG_EXTENSION_IDS=$(cat "$skill/ext/id.txt") nohup bun tests/server/serve.ts --port "$port" --dir "$run/data" --web "$run/web" --dictionary-port "$dictionary" >"$run/server.log" 2>&1 &
echo $! >"$run/server.pid"
tries=0
while [ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$port/healthz")" != 200 ]; do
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
