#!/bin/sh
# Open a fresh browser session with the run's extension loaded, on a page of the lane server, and wait until the content script answered.
# Usage: ext-open.sh <port> <name> [path]   path defaults to /fixtures/story.html
# Branded Google Chrome 137+ ignores --load-extension (agent-browser --extension), so the session starts with --enable-unsafe-extension-debugging
# and the extension is loaded over CDP (Extensions.loadUnpacked) before the first page opens. The id must be the one ext/key.b64 pins.
# Prints the session name, e<port>-<name>, listed in the run's sessions file for cleanup.sh.
set -eu
port=${1:?usage: ext-open.sh <port> <name> [path]}
name=${2:?usage: ext-open.sh <port> <name> [path]}
path=${3:-/fixtures/story.html}
run=/tmp/meng-verify-web/$port
bin=$(dirname "$0")
[ -d "$run/ext" ] || { echo "ext-open: no extension build for port $port: run launch.sh $port" >&2; exit 1; }
session=e$port-$name
want=$(cat "$bin/../ext/id.txt")
grep -qx "$session" "$run/sessions" || echo "$session" >>"$run/sessions"
t() { perl -e 'alarm shift; exec @ARGV' "$@"; }
headed=
[ "${MENG_HEADED:-0}" = 1 ] && headed=--headed
t 120 "$bin/ab.sh" "$session" $headed --args "--enable-unsafe-extension-debugging" open about:blank >/dev/null
cdp=$(t 30 "$bin/ab.sh" "$session" get cdp-url | sed -E 's#^ws://127\.0\.0\.1:([0-9]+)/.*#\1#')
echo "$cdp" >"$run/cdp-$session"
id=$(t 30 bun "$bin/cdp.mjs" "$cdp" load "$run/ext" | sed -E 's/.*"id":"([a-p]{32})".*/\1/')
[ "$id" = "$want" ] || { echo "ext-open: the extension loaded as $id, not $want" >&2; exit 1; }
t 60 "$bin/ab.sh" "$session" open "http://localhost:$port$path" >/dev/null
echo "$session"
