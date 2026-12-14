#!/bin/sh
# Open the webapp of the run on <port> in a new browser session, a fresh profile, and wait for the [data-meng-web] root.
# Usage: open.sh <port> <name>
# The session is named w<port>-<name> and listed in the run's sessions file, so cleanup.sh closes it. Prints the session name.
set -eu
port=${1:?usage: open.sh <port> <name>}
name=${2:?usage: open.sh <port> <name>}
run=/tmp/meng-verify-web/$port
[ -f "$run/sessions" ] || { echo "open: no run for port $port: run launch.sh $port" >&2; exit 1; }
session=w$port-$name
bin=$(dirname "$0")
grep -qx "$session" "$run/sessions" || echo "$session" >>"$run/sessions"
"$bin/ab.sh" "$session" open "http://localhost:$port/" >/dev/null
"$bin/ab.sh" "$session" wait '[data-meng-screen]' >/dev/null
echo "$session"
