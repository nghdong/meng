#!/bin/sh
# Sign in as <subject> through the fake Google with PKCE, the way the extension does, and print the token response JSON
# (access_token, refresh_token is the grant secret, user, grant).
# Usage: sign-in.sh <port> <subject>
set -eu
port=${1:?usage: sign-in.sh <port> <subject>}
subject=${2:?usage: sign-in.sh <port> <subject>}
base=http://127.0.0.1:$port
redirect=https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/cb
verifier=$(openssl rand -hex 32)
challenge=$(printf '%s' "$verifier" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
# The fake Google sends /oauth/authorize straight to the callback, and the callback sends the browser to the extension redirect.
# curl stops before that last redirect and exits 47, so its exit status is not the test: the redirect URL is.
back=$(curl -s -o /dev/null -L --max-redirs 1 -w '%{redirect_url}' \
  "$base/oauth/authorize?client=extension&redirect_uri=$redirect&code_challenge=$challenge&code_challenge_method=S256&state=verify&login_hint=$subject") || true
case "$back" in
  "$redirect"*code=*) ;;
  *) echo "sign-in: the callback did not return a code to the extension: '$back'" >&2; exit 1 ;;
esac
code=$(printf '%s' "$back" | sed 's/.*[?&]code=\([^&]*\).*/\1/')
curl -s -X POST "$base/oauth/token" -H 'content-type: application/json' \
  -d "$(jq -nc --arg code "$code" --arg verifier "$verifier" '{grant_type: "authorization_code", code: $code, code_verifier: $verifier}')"
echo
