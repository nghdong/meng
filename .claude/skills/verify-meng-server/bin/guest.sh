#!/bin/sh
# Ask for a guest token and print it. Extra arguments go to curl, for example -H 'x-forwarded-for: 203.0.113.5'.
# Usage: guest.sh <port> [curl args...]
set -eu
port=${1:?usage: guest.sh <port> [curl args...]}
shift
out=$(curl -s -X POST "http://127.0.0.1:$port/oauth/token" -H 'content-type: application/json' -d '{"grant_type":"urn:meng:grant:guest"}' "$@")
printf '%s' "$out" | jq -er .access_token || { echo "guest: $out" >&2; exit 1; }
