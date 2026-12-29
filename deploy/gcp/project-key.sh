#!/bin/sh
# Asks the live server whether it holds Meng's Anthropic key, which pays for the free lookups. The server starts
# without it (start.sh), so this is how a missing key is noticed: deploy.sh runs it after a deploy, and the
# "server watch" workflow every 30 minutes. It needs curl and jq, and no access to the VM.
#
# Exits 0 when the server has the key, or MENG_PROJECT_KEY=none says it runs without one on purpose; 1 when the key
# is missing; 2 when the server gives no answer it can read.
set -u
URL=${MENG_CONFIG_URL:-https://meng-app.nguyenhuydong.com/v1/config}
# 3 minutes: a restart, or the tunnel coming back after one, must not look like a failure.
TRIES=${MENG_KEY_TRIES:-18}
INTERVAL=${MENG_KEY_INTERVAL:-10}
# In GitHub Actions the line also shows at the top of the run.
say() { if [ "${GITHUB_ACTIONS:-}" = true ]; then echo "::$1::$2"; else echo "$1: $2" >&2; fi; }

if [ "${MENG_PROJECT_KEY:-}" = none ]; then echo 'MENG_PROJECT_KEY=none: running without the Anthropic key on purpose'; exit 0; fi
i=1
while :; do
  # The status goes on a last line of its own: 403 is Cloudflare refusing the caller, 5xx or 000 a server that is down.
  answer=$(curl -sS --max-time 10 -w '\n%{http_code}' "$URL" 2>/dev/null)
  status=$(printf '%s\n' "$answer" | tail -n 1)
  case $(printf '%s\n' "$answer" | sed '$d' | jq -r '.payers.project' 2>/dev/null) in
    true) echo 'the server has the Anthropic key'; exit 0 ;;
    false)
      say error "the server runs without Meng's Anthropic key, so there are no free lookups. See deploy/gcp/README.md, \"When Meng's Anthropic key is missing\""
      exit 1 ;;
  esac
  [ "$i" -lt "$TRIES" ] || break
  i=$((i + 1))
  sleep "$INTERVAL"
done
say warning "no usable answer from $URL (HTTP ${status:-000}), so nobody knows whether the server has the Anthropic key"
exit 2
