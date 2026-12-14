#!/bin/sh
# Copy one file out of a volume to the host, for sqlite3 -readonly on the copy. Works while the server runs or after it stopped.
# Usage: container-file.sh <volume> <path in volume> <host file>
set -eu
usage='usage: container-file.sh <volume> <path in volume> <host file>'
volume=${1:?$usage}
path=${2:?$usage}
out=${3:?$usage}
mkdir -p "$(dirname "$out")"
docker run --rm -v "$volume:/v:ro" oven/bun:1.4.4-slim cat "/v/$path" >"$out"
echo "$out"
