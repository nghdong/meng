#!/bin/sh
# Print the web session secret, the value of the __Host-meng cookie, that a signed-in browser session holds.
# Usage: cookie.sh <session>
# Send it with curl as an explicit header: -H "cookie: __Host-meng=$(cookie.sh <session>)". curl's cookie jar does not send a Secure cookie over http.
set -eu
session=${1:?usage: cookie.sh <session>}
value=$("$(dirname "$0")/ab.sh" "$session" cookies get --json | jq -r '.data.cookies[] | select(.name == "__Host-meng") | .value')
[ -n "$value" ] || { echo "cookie: session $session holds no __Host-meng cookie: sign it in first" >&2; exit 1; }
echo "$value"
