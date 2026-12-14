#!/bin/sh
# Clean up after interrupted drives. A run folder /tmp/meng-verify-device/<id> is named after the pid of the drive.sh or export.sh that made it.
# With no argument, only runs whose drive.sh is gone are cleaned: a drive still running in another terminal is left alone.
# Name run ids to stop those drives too.
# For each run cleaned, it signals only the pid in that run's drive.pid, and only while that pid runs tests/device/drive.ts or bin/export.ts,
# then deletes the folder. Never kill by process name. It never touches the evidence folder.
# Usage: cleanup.sh [run id ...]
set -u
base=/tmp/meng-verify-device
clean() {
  run=$base/$1
  [ -d "$run" ] || { echo "cleanup: no run $1"; return; }
  if [ -f "$run/drive.pid" ]; then
    pid=$(cat "$run/drive.pid")
    if ps -p "$pid" -o command= 2>/dev/null | grep -qE 'tests/device/drive.ts|verify-meng-device/bin/export.ts'; then
      kill -TERM "$pid"
      for _ in 1 2 3 4 5 6 7 8 9 10; do ps -p "$pid" >/dev/null 2>&1 || break; sleep 1; done
      ps -p "$pid" >/dev/null 2>&1 && kill -KILL "$pid"
      echo "cleanup: stopped drive pid $pid"
    fi
  fi
  rm -rf "$run"
  echo "cleanup: removed $run"
}
if [ $# -gt 0 ]; then
  for id in "$@"; do
    case $id in '' | *[!0-9]*) echo "cleanup: '$id' is not a run id"; continue ;; esac
    clean "$id"
  done
else
  for run in "$base"/*; do
    [ -d "$run" ] || continue
    id=$(basename "$run")
    if ps -p "$id" -o command= 2>/dev/null | grep -qE 'drive.sh|export.sh'; then
      echo "cleanup: kept $run: its drive.sh or export.sh (pid $id) still runs; name $id to stop it"
      continue
    fi
    clean "$id"
  done
fi
echo "cleanup: done; evidence kept in ${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}"
