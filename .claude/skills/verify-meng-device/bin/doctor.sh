#!/bin/sh
# Is the device harness worth driving? Runs one scenario that needs no server (the server is down, first run) and checks it settles
# with an explained draft and sends nothing to Meng. drive.sh itself fails a run that leaves a temp entry behind.
# Usage: doctor.sh [evidence file]   (default $MENG_EVIDENCE/doctor.txt)
set -u
here=$(cd "$(dirname "$0")" && pwd)
evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}
file=${1:-$evidence/doctor.txt}
out=$("$here/drive.sh" "$file" byok-guest --server down --first-run)
status=$?
fail() { echo "doctor: FAIL $1 (transcript in $file)"; exit 1; }
[ "$status" -eq 0 ] || fail "drive.ts exited $status"
echo "$out" | grep '^settled .* draft=ready result=explained' >/dev/null || fail 'the lookup did not settle with an explained draft'
echo "$out" | grep '^requests to meng: attempted=0 completed=0' >/dev/null || fail 'a request went to Meng'
echo "doctor: ok $(echo "$out" | grep '^createMeng returned')"
