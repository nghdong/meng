#!/bin/sh
# Run one command and append it to an evidence file: the command line, its stdout and stderr, and its exit code.
# Usage: record.sh <evidence file> <command> [args...]
# Also prints the output. Both copies pass through redact.sh, so no key, bearer token or grant secret reaches the file.
set -u
here=$(cd "$(dirname "$0")" && pwd)
file=${1:?usage: record.sh <evidence file> <command> [args...]}
shift
mkdir -p "$(dirname "$file")"
out=$("$@" 2>&1)
status=$?
{
  printf '$ %s\n' "$*"
  printf '%s\n' "$out"
  printf '[exit %s]\n\n' "$status"
} | "$here/redact.sh" >>"$file"
printf '%s\n' "$out" | "$here/redact.sh"
exit "$status"
