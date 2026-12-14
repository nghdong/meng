#!/bin/sh
# Run the "You see" drive and lanes 1 (head half) to 10 of features/expired.md through drive.sh, each into its own evidence file
# under <evidence folder>/expired/, and print one pass or FAIL line per lane.
# Usage: expired.sh [evidence folder]   (default $MENG_EVIDENCE, else /tmp/meng-evidence/verify-meng-device)
# A lane passes when drive.ts exits 0 and its output matches every pattern of the lane (grep -E, one pattern per line of the output).
# Each file is emptied first, since drive.sh appends. Lane 1's bun commands and its trunk side are run by hand (features/expired.md).
set -u
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}}/expired
mkdir -p "$dir"
failed=0

# lane <name> <file> "<flags>" <pattern>...
lane() {
  n=$1 file=$dir/$2 flags=$3
  shift 3
  : >"$file"
  out=$("$here/drive.sh" "$file" expired $flags)
  status=$?
  missing=
  for pattern in "$@"; do
    printf '%s\n' "$out" | grep -E -- "$pattern" >/dev/null || missing="$missing [$pattern]"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    echo "pass $n: expired $flags -> $file"
  else
    echo "FAIL $n: expired $flags (exit $status) missing:$missing -> $file"
    failed=1
  fi
}

# The wake's dump comparison: every store unchanged, and the session differs only in expired.
unchanged='^  session: 1 -> 1 rows, expired false -> true, every other field unchanged$'

lane you-see you-see.txt "" \
  '^token exchange with the grant secret -> 401 session_expired$' \
  "$unchanged" \
  '^during the quota lookup: requests that left the device for meng: none; the server.s request log: none;' \
  '^ok expired: the exchange answers session_expired, then the BYOK lookup settles as a waiting draft'
lane 'lane 1' l1-regression.txt "" \
  "$unchanged" \
  '^ok lane 1: the session carries expired'
lane 'lane 2' l2-marks.txt "--marks" \
  '^ok lane 2: '
lane 'lane 3' l3-byok.txt "--byok-draft" \
  '^after the BYOK lookup: draft status=ready .*; POST /v1/drafts sent 0$' \
  '^ok lane 3: '
lane 'lane 4' l4-quota.txt "--quota-refused" \
  'error=session_expired$' \
  "the server.s request log: none;" \
  '^ok lane 4: '
lane 'lane 5' l5-same-account.txt "--same-account" \
  '^X again signIn as alice: signed_in' \
  '^ok device A: replica equals vault' \
  '^ok lane 5: '
lane 'lane 6' l6-other-account.txt "--other-account" \
  '^Y signIn as bob: refused$' \
  '^Y after X signed out signIn as bob: signed_in' \
  '^ok lane 6: '
lane 'lane 7' l7-boot-no-secret.txt "--no-secret" \
  "$unchanged" \
  '^ok lane 7: '
lane 'lane 8' l8-late-answer.txt "--late-answer" \
  '^held: POST /oauth/token answered 401' \
  '^released: the held answer of POST /oauth/token' \
  '^ok lane 8: '
lane 'lane 9' l9-restore.txt "--old-backup" \
  "$unchanged" \
  '^ok device A: replica equals vault' \
  '^ok lane 9: '
lane 'lane 10' l10-sign-out.txt "--sign-out-pending" \
  '^X: signOut returned leftovers drafts=1 changes=0$' \
  '^ok lane 10: '
exit "$failed"
