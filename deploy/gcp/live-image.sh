#!/usr/bin/env bash
# Prints the image the VM runs: the payload of the newest `meng-vm` deployment whose last status is success,
# which deploy.sh sets only when the VM reported ok. Prints nothing when no deploy succeeded yet.
# Needs GH_TOKEN with deployments: read, and GITHUB_REPOSITORY.
set -euo pipefail
repo=${GITHUB_REPOSITORY:?}
for id in $(gh api "repos/$repo/deployments?environment=meng-vm&per_page=30" --jq '.[].id'); do
  state=$(gh api "repos/$repo/deployments/$id/statuses?per_page=1" --jq '.[0].state // ""')
  if [ "$state" = success ]; then
    gh api "repos/$repo/deployments/$id" --jq '.payload.image // ""'
    exit 0
  fi
done
