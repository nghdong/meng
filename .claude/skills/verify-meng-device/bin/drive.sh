#!/bin/sh
# Run one device scenario and append it to an evidence file.
# Usage: drive.sh <evidence file> <scenario> [drive.ts flags...]
# The scenario runs as `bun tests/device/drive.ts <scenario> [flags]` from the repo root with an emptied environment:
# only PATH, and TMPDIR pointed at this run's own folder, so no operator variable (ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, MENG_*, NODE_OPTIONS)
# reaches it. The run folder is /tmp/meng-verify-device/<pid of this script>; it holds drive.pid while bun runs and is deleted at the end.
# A run that leaves anything in its TMPDIR (the server's data folder with --server up) exits 1 even when drive.ts passed.
set -u
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
file=${1:?usage: drive.sh <evidence file> <scenario> [flags...]}
shift
[ $# -ge 1 ] || { echo 'usage: drive.sh <evidence file> <scenario> [flags...]' >&2; exit 2; }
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
env -i PATH="$PATH" TMPDIR="$run/tmp" bun tests/device/drive.ts "$@" >"$run/out.txt" 2>&1 &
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
  printf '$ bun tests/device/drive.ts %s   (at %s, env cleared to PATH and TMPDIR)\n' "$*" "$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  cat "$run/out.txt"
  printf '[exit %s] [temp entries left by the run: %s]%s\n\n' "$status" "$left" "$verdict"
} | "$here/redact.sh" >>"$file"
"$here/redact.sh" <"$run/out.txt"
printf '[exit %s] [temp entries left by the run: %s]%s\n' "$status" "$left" "$verdict"
rm -rf "$run"
exit "$status"
