#!/bin/sh
# Drive the device export (Meng.exportPage through exportFile) and the library reads, and append the run to an evidence file.
# Usage: export.sh <evidence file>
# Runs bin/export.ts from the repo root with the environment emptied to PATH and a TMPDIR inside its own run folder, like drive.sh.
# Exits with export.ts's code (1 on any FAIL line), or 1 when the run left anything in its TMPDIR.
set -u
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
file=${1:?usage: export.sh <evidence file>}
run=/tmp/meng-verify-device/$$
mkdir -p "$run/tmp" "$(dirname "$file")"
pid=
finish() {
  [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null
  rm -rf "$run"
}
trap 'finish; exit 130' INT
trap 'finish; exit 143' TERM HUP
cd "$root" || exit 2
env -i PATH="$PATH" TMPDIR="$run/tmp" bun "$here/export.ts" >"$run/out.txt" 2>&1 &
pid=$!
echo "$pid" >"$run/drive.pid"
wait "$pid"
status=$?
pid=
left=$(find "$run/tmp" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l | tr -d ' ')
verdict=
if [ "$left" -gt 0 ]; then
  verdict=" FAIL: the run left $left temp entries"
  [ "$status" -eq 0 ] && status=1
fi
{
  printf '$ bun .claude/skills/verify-meng-device/bin/export.ts   (at %s, env cleared to PATH and TMPDIR)\n' "$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  cat "$run/out.txt"
  printf '[exit %s] [temp entries left by the run: %s]%s\n\n' "$status" "$left" "$verdict"
} | "$here/redact.sh" | tee -a "$file"
rm -rf "$run"
exit "$status"
