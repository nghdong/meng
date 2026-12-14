#!/bin/sh
# Run the "You see" drive and lanes 1 (head half) to 10 of features/sign-out.md through drive.sh, each into its own evidence file,
# and print one pass or FAIL line per lane.
# Usage: sign-out.sh [evidence folder]   (default $MENG_EVIDENCE, else /tmp/meng-evidence/verify-meng-device)
# A lane passes when drive.ts exits 0 and its output matches every pattern of the lane (grep -E, one pattern per line of the output).
# Each file is emptied first, since drive.sh appends. Lane 1's bun commands and its trunk side are run by hand (features/sign-out.md).
set -u
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}}
mkdir -p "$dir"
failed=0

# lane <name> <file> "<flags>" <pattern>...
lane() {
  n=$1 file=$dir/$2 flags=$3
  shift 3
  : >"$file"
  out=$("$here/drive.sh" "$file" sign-out $flags)
  status=$?
  missing=
  for pattern in "$@"; do
    printf '%s\n' "$out" | grep -E -- "$pattern" >/dev/null || missing="$missing [$pattern]"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    echo "pass $n: sign-out $flags -> $file"
  else
    echo "FAIL $n: sign-out $flags (exit $status) missing:$missing -> $file"
    failed=1
  fi
}

lane you-see you-see.txt "--pending 2" \
  '^X: signOut returned leftovers drafts=2 changes=0$' \
  '^X again: signOut returned signed_out$' \
  '^ok sign-out --pending 2: the first signOut stops'
lane 'lane 1' l1-regression.txt "" \
  '^X: signOut returned signed_out$' \
  '^ok lane 1: signed out with nothing pending'
lane 'lane 2' l2-stop.txt "--open-draft --then none" \
  'its draft: X\(alice\) status=open$' \
  '^device data unchanged by the signOut: yes; secrets unchanged: yes$' \
  '^ok lane 2: '
lane 'lane 3' l3-discard.txt "--pending 1 --late-lookup --then discard" \
  '^ok lane 3: '
lane 'lane 4' l4-keep.txt "--pending 2 --then keep --then-sign-in bob" \
  '^ok device A as Y: replica equals vault in rev and content' \
  '^ok lane 4: '
lane 'lane 5' l5-late-pull.txt "--late-pull --leftover discard" \
  "^replica.adopt calls of X's sync after Y signed in: user=X\(alice\) rows=[1-9][0-9]* -> false" \
  '^ok lane 5: '
lane 'lane 6' l6-hung-sync.txt "--hung-sync --pending 1 --leftover keep" \
  'fails as a lost connection' \
  '^ok lane 6: '
lane 'lane 7' l7-secret.txt "--secret-race" \
  '^ok lane 7: '
lane 'lane 8' l8-recover-leaving.txt "--crash-leaving" \
  '^ok lane 8: '
lane 'lane 9' l9-recover-other.txt "--other-secret --pending 1" \
  '"dropSecret":true' \
  '^ok lane 9: '
lane 'lane 10' l10-revoke-fail.txt "--revoke-offline" \
  '^ok lane 10: '
exit "$failed"
