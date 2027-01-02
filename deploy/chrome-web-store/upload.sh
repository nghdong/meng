#!/bin/sh
# Uploads a zip to the Chrome Web Store (API v2). By default the new version stays a draft in the dashboard, for a
# person to read and submit. With --submit, it also submits it for review, which then publishes it once approved.
# With --submit and no zip, it submits the draft the store already holds.
#
#   CWS_TOKEN=<OAuth token with the chromewebstore scope> CWS_PUBLISHER_ID=… CWS_ITEM_ID=… upload.sh [<zip>] [--submit]
#
# The release and submit workflows get CWS_TOKEN through Workload Identity Federation as meng-cws, which the publisher
# lists under Account > Service accounts.
set -eu
zip=${1:?usage: upload.sh [<zip>] [--submit]}
submit=${2:-}
if [ "$zip" = --submit ]; then
  zip=
  submit=--submit
fi
: "${CWS_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_ITEM_ID:?}"
API=${CWS_API:-https://chromewebstore.googleapis.com}
item=publishers/$CWS_PUBLISHER_ID/items/$CWS_ITEM_ID
out=$(mktemp)

call() {
  code=$(curl -sS -o "$out" -w '%{http_code}' -H "Authorization: Bearer $CWS_TOKEN" "$@")
  cat "$out"; echo
  case $code in
    2??) ;;
    *)
      echo "Chrome Web Store answered HTTP $code" >&2
      if grep -qi 'review' "$out"; then
        echo 'an earlier version is most likely still in review: wait for it, or cancel that submission in the dashboard, then run the release again' >&2
      fi
      exit 1 ;;
  esac
}
field() { sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" "$out" | head -n 1; }

if [ -n "$zip" ]; then
  echo "== upload $zip"
  call -X POST -H 'Content-Type: application/zip' --data-binary "@$zip" "$API/upload/v2/$item:upload"
  state=$(field uploadState)
  i=0
  while [ "$state" = IN_PROGRESS ] && [ "$i" -lt 30 ]; do
    sleep 10
    call "$API/v2/$item:fetchStatus"
    state=$(field lastAsyncUploadState)
    i=$((i + 1))
  done
  if [ "$state" != SUCCEEDED ]; then
    echo "the upload ended in state ${state:-unknown}" >&2
    exit 1
  fi
fi

if [ "$submit" = --submit ]; then
  echo '== submit for review'
  call -X POST -H 'Content-Type: application/json' --data '{}' "$API/v2/$item:publish"
else
  echo '== left as a draft: run the "Submit extension" workflow, or submit it in the Chrome Web Store dashboard'
fi
