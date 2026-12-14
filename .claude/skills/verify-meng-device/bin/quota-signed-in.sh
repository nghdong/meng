#!/bin/sh
# Run lanes 2 to 10 of features/quota-signed-in.md through drive.sh, each into its own evidence file, and print one pass or FAIL line per lane.
# Usage: quota-signed-in.sh [evidence folder]   (default $MENG_EVIDENCE, else /tmp/meng-evidence/verify-meng-device)
# A lane passes when drive.ts exits 0 and its output matches every pattern of the lane (grep -E, one pattern per line of the output).
# Lane 1 compares trunk and head and is run by hand (features/quota-signed-in.md).
set -u
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}}
mkdir -p "$dir"
failed=0

# lane <number> <file> "<flags>" <pattern>...
lane() {
  n=$1 file=$dir/$2 flags=$3
  shift 3
  out=$("$here/drive.sh" "$file" quota-signed-in $flags)
  status=$?
  missing=
  for pattern in "$@"; do
    printf '%s\n' "$out" | grep -E -- "$pattern" >/dev/null || missing="$missing [$pattern]"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    echo "pass lane $n: quota-signed-in $flags -> $file"
  else
    echo "FAIL lane $n: quota-signed-in $flags (exit $status) missing:$missing -> $file"
    failed=1
  fi
}

lane 2 l2-crash-between.txt "--crash-after drafts.finish" \
  'before any sync, draft status=ready .* result=explained answer=held' \
  '^sync on a new Meng after the crash: ' \
  ': draft none, replica row lookup .* answer="'
lane 3 l3-session-changed.txt "--sign-out-between" \
  'session.beginSignOut on the real store returned user=' \
  '^settled .* at=device draft=ready result=explained' \
  ': draft status=ready .* result=explained answer=held, replica row none' \
  '^drafts 1$'
lane 4 l4-replayed.txt "--other-device" \
  'this device has not synced since: replica lookups 0' \
  '^settled .* at=server .* recalled=replay' \
  '^provider calls on the server during these lookups: 0$' \
  '^drafts 0$'
lane 5 l5-refresh.txt "--expire-access" \
  'token exchanges with the grant secret during these lookups: 1; lookup requests \[401 200\]' \
  '^settled .* at=server result=explained'
lane 6 l6-client-gone.txt "--reply cut" \
  '^settled .* at=device draft=open .* error=offline' \
  '^ledger on the server: [^ ]+=completed' \
  ': draft none, replica row lookup .* answer="'
lane 7 l7-504.txt "--reply proxy-504" \
  '^settled .* at=device draft=open .* error=offline' \
  'lookup requests \[504\]' \
  '^ledger on the server: [^ ]+=completed' \
  ': draft none, replica row lookup '
lane 8 l8-quota.txt "--personal-units 1 --lookups 2" \
  '^settled .* at=server result=none .* error=quota_exhausted' \
  'replica row lookup .* answer=none aiError=quota_exhausted'
lane 9 l9-quota-off.txt "--no-project-key" \
  '^settled .* at=server result=none .* error=project_quota_off' \
  '^provider calls on the server during these lookups: 0$'
lane 10 l10-stamp.txt "--adopt 1000 --dump" \
  'vault lookups now 1000$' \
  'replica lookups 1000$' \
  '^dump lookups 1001 rows$' \
  'replica fingerprint over [0-9]+ rows: .* equal: yes$'
exit "$failed"
