#!/bin/sh
# Print a valid POST /v1/lookups body: a capture with a fresh UUIDv7 id, and force false.
# Usage: body.sh [text] [lookup id]
# One word ("ran") makes a word lookup; several words make a passage lookup.
set -eu
text=${1:-ran}
id=${2:-$(bun -e "const h=Date.now().toString(16).padStart(12,'0');const r=require('node:crypto').randomBytes(10).toString('hex');process.stdout.write(h.slice(0,8)+'-'+h.slice(8)+'-7'+r.slice(0,3)+'-8'+r.slice(3,6)+'-'+r.slice(6,18))")}
jq -nc --arg id "$id" --arg text "$text" '{
  capture: {
    id: $id, text: $text,
    context: { sentence: ("The dog " + $text + " home."), paragraph: ("The dog " + $text + " home."), before: "The dog ", after: " home." },
    page: { kind: "web", url: "https://example.com/a", title: "A" }, anchor: null, capturedAt: 1730000000000
  },
  force: false
}'
