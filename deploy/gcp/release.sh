#!/bin/sh
# The manual way, from a laptop signed in to Docker Hub and gcloud, for when GitHub Actions is not available.
# The usual way is the "Release server" workflow (.github/workflows/release-server.yml).
#
#   deploy/gcp/release.sh [--deploy]
#
# Checks, tests and pushes docker.io/nghdong/meng-server:<git sha>. With --deploy, hands that image to deploy.sh:
# the VM backs up, switches, checks /healthz and rolls back on failure, as for a release from GitHub.
set -eu

REPO=${MENG_IMAGE_REPO:-docker.io/nghdong/meng-server}
deploy=0
while [ $# -gt 0 ]; do
  case $1 in
    --deploy) deploy=1 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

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
digest=$(docker buildx imagetools inspect "$image" --format '{{json .Manifest.Digest}}' | tr -d '"')

if [ "$deploy" = 1 ]; then
  deploy/gcp/deploy.sh "$image@$digest"
fi
