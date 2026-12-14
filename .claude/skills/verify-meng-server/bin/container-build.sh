#!/bin/sh
# Build the server image from the repo's Dockerfile, locally only. Never push it or log in to a registry.
# Usage: container-build.sh [tag]. The image is $MENG_CT_PREFIX-server:<tag>, default meng-verify-server:head.
set -eu
prefix=${MENG_CT_PREFIX:-meng-verify}
tag=${1:-head}
root=$(cd "$(dirname "$0")/../../../.." && pwd)
docker build -q -t "$prefix-server:$tag" "$root" >/dev/null
echo "$prefix-server:$tag"
