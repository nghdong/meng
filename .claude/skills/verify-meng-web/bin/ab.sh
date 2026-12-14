#!/bin/sh
# agent-browser on one session, launched with the system Google Chrome.
# The Chromium that agent-browser bundles (148) hangs on Page.captureScreenshot on this Mac ("Resource temporarily unavailable (os error 35)").
# Each session runs headless on its own temporary --user-data-dir, so it is a fresh profile and never the user's own Chrome profile.
# Usage: ab.sh <session> <agent-browser command> [args...]
# MENG_CHROME overrides the browser binary.
set -eu
session=${1:?usage: ab.sh <session> <agent-browser command> [args...]}
shift
chrome=${MENG_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
[ -x "$chrome" ] || { echo "ab: no browser at $chrome. Set MENG_CHROME." >&2; exit 1; }
exec agent-browser --session "$session" --executable-path "$chrome" "$@"
