#!/bin/sh
# Make the checkout ready to drive: bun on PATH, and the workspace installed (fake-indexeddb and the @meng links).
# There is no long-lived instance to start: every drive.sh call is its own process with a fresh fake-indexeddb factory and its own server.
# Usage: launch.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
cd "$root" || exit 2
command -v bun >/dev/null || { echo "launch: bun is missing; install it from https://bun.sh (the repo is checked on bun 1.4)"; exit 1; }
if [ ! -e node_modules/fake-indexeddb ] || [ ! -e node_modules/@meng/store-idb ] || [ ! -e node_modules/@meng/client ]; then
  bun install --frozen-lockfile || { echo 'launch: bun install failed'; exit 1; }
fi
echo "launch: ready bun=$(bun --version) head=$(git rev-parse --short HEAD 2>/dev/null || echo unknown) evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-device}"
