#!/bin/sh
# Submits the draft the Chrome Web Store already holds for review (API v2). The store publishes it once approved.
# It uploads nothing. The API tells nothing of a draft, so `<version>` is checked after the submit, against what the store then has in review.
#
#   CWS_TOKEN=<OAuth token with the chromewebstore scope> CWS_PUBLISHER_ID=… CWS_ITEM_ID=… submit.sh <version>
#
# The "Submit extension" workflow gets CWS_TOKEN as meng-cws, like the release workflow.
set -eu
version=${1:?usage: submit.sh <version>}
: "${CWS_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_ITEM_ID:?}"
API=${CWS_API:-https://chromewebstore.googleapis.com}
here=$(dirname "$0")
status=$(mktemp)
out=$(mktemp)

ask() {
  "$here/status.sh" > "$status"
  submitted=$(jq -r '.submittedItemRevisionStatus.state // "none"' "$status")
  echo "submitted: $submitted $(jq -r '[.submittedItemRevisionStatus.distributionChannels[]?.crxVersion] | join(", ")' "$status")"
}

ask
case $submitted in
  PENDING_REVIEW | STAGED)
    echo "::error::the store still holds an earlier submission ($submitted): nothing was submitted"
    exit 1 ;;
esac

echo "== submit $version for review"
code=$(curl -sS -o "$out" -w '%{http_code}' -H "Authorization: Bearer $CWS_TOKEN" -X POST -H 'Content-Type: application/json' --data '{}' \
  "$API/v2/publishers/$CWS_PUBLISHER_ID/items/$CWS_ITEM_ID:publish")
cat "$out"; echo
case $code in
  2??) ;;
  *)
    echo "::error::the store refused the submission with HTTP $code, its reason is above"
    exit 1 ;;
esac
jq -r '.warningInfo.warnings[]? | "::warning::\(.reason): \(.description)"' "$out" | tr -d '\r'

# The answer can lag behind the submit.
i=0
while :; do
  ask
  if jq -e --arg version "$version" '
    [(.submittedItemRevisionStatus | select(.state == "PENDING_REVIEW" or .state == "STAGED")),
     (.publishedItemRevisionStatus | select(.state == "PUBLISHED"))]
    | any(.[]; any(.distributionChannels[]?; .crxVersion == $version))' "$status" > /dev/null; then
    echo "== the store has $version"
    exit 0
  fi
  i=$((i + 1))
  [ "$i" -lt 6 ] || break
  sleep "${CWS_RETRY_SECONDS:-10}"
done
echo "::error::the store took the request but does not name $version as submitted: look at the lines above before running this again"
exit 1
