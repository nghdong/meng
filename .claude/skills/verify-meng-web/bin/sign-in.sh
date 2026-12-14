#!/bin/sh
# Sign a session in through the fake Google: click "Đăng nhập bằng Google" on the sign-in screen and wait for the word list.
# Usage: sign-in.sh <session>
# The fake Google has no page and always signs in as 'tester', the account seed.ts filled.
set -eu
session=${1:?usage: sign-in.sh <session>}
bin=$(dirname "$0")
"$bin/ab.sh" "$session" wait '[data-meng-screen="sign-in"]' >/dev/null
"$bin/ab.sh" "$session" click '[data-meng-sign-in]' >/dev/null
"$bin/ab.sh" "$session" wait '[data-meng-screen="words"]' >/dev/null
"$bin/ab.sh" "$session" get url
