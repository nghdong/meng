#!/bin/sh
# Read the ledger of the run on <port> with sqlite3, read-only. With a lookup id, print that row only.
# Usage: ledger.sh <port> [lookup id]
set -eu
port=${1:?usage: ledger.sh <port> [lookup id]}
db=$(sed -n 's/^meng data //p' "/tmp/meng-verify/$port/server.log")
[ -n "$db" ] || { echo "ledger: no run for port $port" >&2; exit 1; }
where=''
[ $# -ge 2 ] && where="WHERE lookup_id = '$(printf '%s' "$2" | tr -cd '0-9a-f-')'"
sqlite3 -readonly -header -column "$db" "SELECT lookup_id, principal_kind, payer, contract, outcome, units, output_tokens FROM ledger $where ORDER BY at"
