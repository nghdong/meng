#!/bin/sh
# Run the "You see" drive and lanes 1 (head half) to 10 of features/discard.md through drive.sh, each into its own evidence file
# under <evidence folder>/discard/, and print one pass or FAIL line per lane.
# Usage: discard.sh [evidence folder]   (default $MENG_EVIDENCE, else /tmp/meng-evidence/verify-meng-device)
# A lane passes when drive.ts exits 0 and its output matches every pattern of the lane (grep -E, one pattern per line of the output).
# Each file is emptied first, since drive.sh appends. Lane 1's bun commands and its trunk side are run by hand (features/discard.md).
# Lane 8 keeps the server database next to its evidence file and reads its ledger with ledger.sh (sqlite3).
set -u
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}}/discard
mkdir -p "$dir"
failed=0
out=

# lane <name> <file> "<flags>" <pattern>...
lane() {
  n=$1 file=$dir/$2 flags=$3
  shift 3
  : >"$file"
  out=$("$here/drive.sh" "$file" discard $flags)
  status=$?
  missing=
  for pattern in "$@"; do
    printf '%s\n' "$out" | grep -E -- "$pattern" >/dev/null || missing="$missing [$pattern]"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    echo "pass $n: discard $flags -> $file"
  else
    echo "FAIL $n: discard $flags (exit $status) missing:$missing -> $file"
    failed=1
  fi
}

lane you-see you-see.txt "--upload-landed" \
  '^lost: POST /v1/drafts reached the server \(200' \
  'live lookups with this id 0, tombstone yes' \
  '^ok lane 2: '
lane 'lane 1' l1-regression.txt "" \
  '^changes push: \[lookup\.erase ' \
  '^ok lane 1: a discarded signed-in draft'
lane 'lane 2' l2-erase-after.txt "--upload-landed" \
  '^before the discard: draft status=ready .*; server lookup rev=' \
  '^ok lane 2: '
lane 'lane 3' l3-erase-before.txt "--erase-first" \
  '^the erase reached the server first: server lookup\.erased' \
  '^late: POST /v1/drafts reaches the server only now -> 200$' \
  '^ok lane 3: '
lane 'lane 4' l4-discard-stream.txt "--discard-stream" \
  '^before the last chunk: server lookup\.erased .*; ledger personal_quota reserved units=1$' \
  '^ledger at the end of the stream: personal_quota completed units=1$' \
  '^ok lane 4: '
lane 'lane 5' l5-second-device.txt "--second-device" \
  'after the erase: \{"entity":\{"type":"lookup\.erased"' \
  '^ok lane 5: '
lane 'lane 6' l6-crash.txt "--crash-between" \
  'the draft delete ran \(draft gone\)' \
  '^ok lane 6: '
lane 'lane 7' l7-page.txt "--page" \
  '^history page=https://example\.com/story: 3 items' \
  '^ok lane 7: '

rm -f "$dir/l8-ledger.sqlite"
lane 'lane 8 (drive)' l8-ledger.txt "--ledger --keep-db $dir/l8-ledger.sqlite" \
  '^ok lane 8: '
id=$(printf '%s\n' "$out" | sed -n 's/^erased lookup \([^:]*\):.*/\1/p')
if [ -z "$id" ] || [ ! -f "$dir/l8-ledger.sqlite" ]; then
  echo "FAIL lane 8 (sqlite3): no erased id or no kept database -> $dir/l8-ledger.txt"
  failed=1
elif "$here/record.sh" "$dir/l8-ledger.txt" "$here/ledger.sh" "$dir/l8-ledger.sqlite" | grep -E -- "^$id +user +personal_quota .* completed +1 " >/dev/null; then
  echo "pass lane 8 (sqlite3): the ledger row of the erased lookup $id is still there -> $dir/l8-ledger.txt"
else
  echo "FAIL lane 8 (sqlite3): no completed ledger row for $id -> $dir/l8-ledger.txt"
  failed=1
fi

lane 'lane 9' l9-guest.txt "--guest" \
  '^after the discard: draft none; drafts \[\] changes \[\]' \
  '^ok lane 9: '
lane 'lane 10' l10-offline.txt "--offline" \
  '^change erase .* while offline: .* queued$' \
  '^ok lane 10: '
exit "$failed"
