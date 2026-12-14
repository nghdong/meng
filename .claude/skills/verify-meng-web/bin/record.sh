#!/bin/sh
# Run one command and append it to an evidence file: the command line, its stdout and stderr, and its exit code.
# Usage: record.sh <evidence file> <command> [args...]
# Also prints the output, so the caller can read it.
set -u
file=${1:?usage: record.sh <evidence file> <command> [args...]}
shift
mkdir -p "$(dirname "$file")"
out=$("$@" 2>&1)
status=$?
{
  printf '$ %s\n' "$*"
  printf '%s\n' "$out"
  printf '[exit %s]\n\n' "$status"
} >>"$file"
printf '%s\n' "$out"
exit "$status"
