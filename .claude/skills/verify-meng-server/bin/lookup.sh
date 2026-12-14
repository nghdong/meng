#!/bin/sh
# Stream one quota lookup and print the SSE as it arrives, then an "http <status>" line.
# Usage: lookup.sh <port> <token> [body file]     The body comes from stdin when no file is given.
# Extra curl flags go in LOOKUP_CURL, for example LOOKUP_CURL='--max-time 1' to hang up mid-stream.
set -eu
port=${1:?usage: lookup.sh <port> <token> [body file]}
token=${2:?usage: lookup.sh <port> <token> [body file]}
body=${3:--}
# shellcheck disable=SC2086
curl -sN -X POST "http://127.0.0.1:$port/v1/lookups" -H "authorization: Bearer $token" -H 'content-type: application/json' \
  --data-binary "@$body" -w '\nhttp %{http_code}\n' ${LOOKUP_CURL:-} || echo "curl exit $?"
