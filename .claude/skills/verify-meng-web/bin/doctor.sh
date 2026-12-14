#!/bin/sh
# Read-only check that the run on <port> is the one launch.sh started, that it serves the webapp, and, given a session, that the session is healthy:
# a webapp session (w<port>-<name>, from open.sh) shows the webapp root; an extension session (e<port>-<name>, from ext-open.sh) runs the
# extension's service worker under the pinned id of ../ext/id.txt.
# Usage: doctor.sh <port> [session]
# Exit 0 prints one "doctor: ok" line. Any other exit names what is wrong.
set -eu
port=${1:?usage: doctor.sh <port> [session]}
session=${2:-}
run=/tmp/meng-verify-web/$port
base=http://localhost:$port
fail() { echo "doctor: $1" >&2; exit 1; }
[ -f "$run/server.pid" ] || fail "no run for port $port: run launch.sh $port"
pid=$(cat "$run/server.pid")
kill -0 "$pid" 2>/dev/null || fail "process $pid from $run/server.pid is not running"
owner=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1)
[ "$owner" = "$pid" ] || fail "port $port is held by pid ${owner:-none}, not by $pid that launch.sh started"
health=$(curl -s -o /dev/null -w '%{http_code}' "$base/healthz")
[ "$health" = 200 ] || fail "GET /healthz answered $health"
headers=$(curl -s -D - -o "$run/index.html" "$base/")
printf '%s' "$headers" | head -n 1 | grep -q ' 200' || fail "GET / did not answer 200: $(printf '%s' "$headers" | head -n 1)"
printf '%s' "$headers" | grep -qi "^content-security-policy: script-src 'self'" || fail "GET / has no script-src 'self' CSP"
grep -q '<div id="root">' "$run/index.html" || fail "GET / is not the webapp index.html"
line="doctor: ok pid=$pid port=$port db=$(sed -n 's/^meng data //p' "$run/server.log")"
[ -f "$run/ext/manifest.json" ] || fail "no extension build in $run/ext"
bin=$(dirname "$0")
case "$session" in
e*)
  id=$(cat "$bin/../ext/id.txt")
  [ -f "$run/cdp-$session" ] || fail "no CDP port recorded for $session: open it with ext-open.sh"
  bun "$bin/cdp.mjs" "$(cat "$run/cdp-$session")" targets | grep -qx "service_worker chrome-extension://$id/background.js" \
    || fail "session $session has no service worker for chrome-extension://$id"
  url=$("$bin/ab.sh" "$session" get url)
  echo "$line session=$session worker=chrome-extension://$id/background.js url=$url"
  exit 0
  ;;
esac
if [ -n "$session" ]; then
  url=$("$bin/ab.sh" "$session" get url)
  case "$url" in "$base/"*) ;; *) fail "session $session is on $url, not on $base/" ;; esac
  roots=$("$bin/ab.sh" "$session" get count '[data-meng-web]')
  [ "$roots" = 1 ] || fail "session $session shows $roots [data-meng-web] roots, not 1"
  screen=$("$bin/ab.sh" "$session" get attr '[data-meng-screen]' data-meng-screen 2>/dev/null || echo none)
  line="$line session=$session screen=$screen"
fi
echo "$line"
