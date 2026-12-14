#!/bin/sh
# Save a screenshot of a session's page, and beside it <file>.console.txt with the page URL, the console log, the page errors and the requests to the server with their status.
# Usage: shot.sh <session> <file.png> [--full]
# A relative file name lands in $MENG_EVIDENCE, default /tmp/meng-evidence/verify-meng-web.
set -eu
session=${1:?usage: shot.sh <session> <file.png> [--full]}
file=${2:?usage: shot.sh <session> <file.png> [--full]}
evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-web}
case "$file" in /*) ;; *) file=$evidence/$file ;; esac
mkdir -p "$(dirname "$file")"
bin=$(dirname "$0")
if [ "${3:-}" = --full ]; then "$bin/ab.sh" "$session" screenshot --full "$file"; else "$bin/ab.sh" "$session" screenshot "$file"; fi
{
  echo "url: $("$bin/ab.sh" "$session" get url)"
  echo "--- console"
  "$bin/ab.sh" "$session" console
  echo "--- errors"
  "$bin/ab.sh" "$session" errors
  echo "--- network requests"
  "$bin/ab.sh" "$session" network requests --filter localhost
}>"$file.console.txt" 2>&1
echo "shot: $file and $file.console.txt"
