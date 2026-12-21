#!/bin/sh
# Prints the Chrome Web Store status of the item as JSON (API v2 fetchStatus): the published revision with its versions
# and deploy percentages, the revision submitted for review and its state, and whether the item is taken down or warned.
# It only reads, so a token with the chromewebstore.readonly scope is enough.
#
#   CWS_TOKEN=<OAuth token> CWS_PUBLISHER_ID=… CWS_ITEM_ID=… status.sh > status.json
#
# The "store watch" workflow gets CWS_TOKEN as meng-cws, like the release workflow, and hands the answer to
# `bun tools/release.ts store`.
set -eu
: "${CWS_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_ITEM_ID:?}"
API=${CWS_API:-https://chromewebstore.googleapis.com}
out=$(mktemp)
code=$(curl -sS -o "$out" -w '%{http_code}' -H "Authorization: Bearer $CWS_TOKEN" \
  "$API/v2/publishers/$CWS_PUBLISHER_ID/items/$CWS_ITEM_ID:fetchStatus")
case $code in
  2??) cat "$out" ;;
  *)
    cat "$out" >&2
    echo "Chrome Web Store answered HTTP $code" >&2
    exit 1 ;;
esac
