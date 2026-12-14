#!/bin/sh
# Read the server database a drive kept with --keep-db, with sqlite3, read-only: every ledger row, then the number of lookup rows in the vault.
# A guest's quota lookup closes one ledger row and writes no lookup row: a guest has no vault.
set -eu
db=${1:?usage: ledger.sh <kept db file>}
[ -f "$db" ] || { echo "ledger: no file $db" >&2; exit 1; }
# The server runs in WAL mode; immutable=1 lets a read-only open skip the -shm file the copy does not have.
uri="file:$db?immutable=1"
sqlite3 -readonly -header -column "$uri" "SELECT lookup_id, principal_kind, payer, contract, outcome, units, output_tokens FROM ledger ORDER BY at"
echo "lookup rows: $(sqlite3 -readonly "$uri" 'SELECT count(*) FROM lookups')"
