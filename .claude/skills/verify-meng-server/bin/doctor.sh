#!/bin/sh
# Read-only check that the instance on <port> is the one launch.sh started and that it answers.
# Usage: doctor.sh <port>
# Exit 0 prints one "doctor: ok" line. Any other exit names what is wrong.
set -eu
port=${1:?usage: doctor.sh <port>}
run=/tmp/meng-verify/$port
fail() { echo "doctor: $1" >&2; exit 1; }
[ -f "$run/server.pid" ] || fail "no run for port $port: run launch.sh $port"
pid=$(cat "$run/server.pid")
kill -0 "$pid" 2>/dev/null || fail "process $pid from $run/server.pid is not running"
owner=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1)
[ "$owner" = "$pid" ] || fail "port $port is held by pid ${owner:-none}, not by $pid that launch.sh started"
config=$(curl -s -w '\n%{http_code}' "http://127.0.0.1:$port/v1/config")
status=$(printf '%s' "$config" | tail -n 1)
[ "$status" = 200 ] || fail "GET /v1/config answered $status: $(printf '%s' "$config" | sed '$d')"
body=$(printf '%s' "$config" | sed '$d')
printf '%s' "$body" | jq -e '.api.version == 1' >/dev/null || fail "GET /v1/config has no api.version 1: $body"
db=$(sed -n 's/^meng data //p' "$run/server.log")
echo "doctor: ok pid=$pid port=$port db=$db project=$(printf '%s' "$body" | jq -c .payers.project) quota=$(printf '%s' "$body" | jq -c .quota)"
