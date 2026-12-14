#!/bin/sh
# Run the restore chain (lane 1's drive) and lanes 2 to 10 of features/restore.md through drive.sh, each into its own evidence file,
# and print one pass or FAIL line per lane.
# Usage: restore.sh [evidence folder]   (default $MENG_EVIDENCE, else /tmp/meng-evidence/verify-meng-device)
# A lane passes when drive.ts exits 0 and its output matches every pattern of the lane (grep -E, one pattern per line of the output).
# Each file is emptied first, since drive.sh appends. Lane 1's trunk side and its bun commands are run by hand (features/restore.md).
set -u
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}}
mkdir -p "$dir"
failed=0

# lane <number> <file> "<flags>" <pattern>...
lane() {
  n=$1 file=$dir/$2 flags=$3
  shift 3
  : >"$file"
  out=$("$here/drive.sh" "$file" restore $flags)
  status=$?
  missing=
  for pattern in "$@"; do
    printf '%s\n' "$out" | grep -E -- "$pattern" >/dev/null || missing="$missing [$pattern]"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    echo "pass lane $n: restore $flags -> $file"
  else
    echo "FAIL lane $n: restore $flags (exit $status) missing:$missing -> $file"
    failed=1
  fi
}

lane 1 l1-restore-chain.txt "--scenario hide-after-backup" \
  '^ok the hide is lost' \
  '^ok the second sync compares equal' \
  '^ok device A: replica equals vault in rev and content'
lane 2 l2-behind.txt "--scenario behind" \
  '^ok compare returns again through the rev check' \
  '^ok L2 and L3 return to the server' \
  '^ok device A: replica equals vault in rev and content'
lane 3 l3-moved-past.txt "--scenario moved-past" \
  '^ok the rev check does not fire .* \(again\)$' \
  '^ok the lost rows L2 and L3 return to the server' \
  '^ok device A: replica equals vault in rev and content'
lane 4 l4-erase-stays.txt "--scenario erase-stays" \
  '^ok the lookup is erased on both sides' \
  '^ok device A: replica equals vault in rev and content'
lane 5 l5-hide-lost.txt "--scenario hide-lost" \
  '^ok the device takes the server row \(hidden=false\) and sends nothing carrying L1 \(0 requests\)' \
  '^ok device A: replica equals vault in rev and content'
lane 6 l6-twice.txt "--scenario twice" \
  '^ok device A after the next sync: replica equals vault in rev and content' \
  '^ok device A: replica equals vault in rev and content'
lane 7 l7-parked.txt "--scenario parked" \
  '^ok L2 is parked after five tries' \
  '^ok the queue is not blocked' \
  '^ok device A: replica equals vault in rev and content: .* skipped lookup '
lane 8 l8-wait.txt "--scenario wait" \
  '^ok the change waits while L2 is not offered back' \
  '^ok the change reaches the server only after L2 is offered back'
lane 9 l9-diverged.txt "--scenario diverged" \
  '^ok the first mismatch opens a new generation' \
  '^ok no further full pull: compare equal, pending\(\)\.replica=diverged' \
  '^ok the rev check still notices the later restore' \
  'pending\(\): .*"replica":"diverged"'
lane 10 l10-crash-page.txt "--scenario crash-page" \
  '^sync after the restore: crashed after main:fetch' \
  '^ok L2 and L3 returned after the reopen' \
  '^reopened device A rows outside generation [0-9]+: 0$' \
  '^ok reopened device A: replica equals vault in rev and content'
exit "$failed"
