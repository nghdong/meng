#!/bin/sh
# The manual way, from a laptop signed in to Docker Hub, for when GitHub Actions is not available.
# The usual way is the "Release server" workflow (.github/workflows/release-server.yml).
#
#   deploy/gcp/release.sh
#
# Checks, tests and pushes docker.io/nghdong/meng-server:<git sha>, to try an image by hand. It does not deploy:
# the VM runs only a versioned image that an approved run of "Release server" or "Deploy server" asks for.
set -eu

REPO=${MENG_IMAGE_REPO:-docker.io/nghdong/meng-server}
[ $# -eq 0 ] || { echo "release.sh takes no argument; deploy with the Deploy server workflow" >&2; exit 2; }

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo 'the working tree has changes: commit them first, so the image matches a commit' >&2
  exit 1
fi
image=$REPO:$(git rev-parse --short HEAD)

echo '== check and test'
bun run check
bun run test

echo "== image $image"
docker buildx build --platform linux/amd64 -t "$image" --push .
