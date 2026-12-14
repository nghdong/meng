#!/bin/sh
# Asks the VM to deploy an image and waits for the answer. Runs wherever gcloud is signed in: the deploy job of
# .github/workflows/deploy-server.yml (through Workload Identity Federation) or a laptop.
#
#   deploy/gcp/deploy.sh <image>      e.g. docker.io/nghdong/meng-server:0.3.0@sha256:…
#
# It writes the metadata `meng-deploy` ("<image> <request id>") and `meng-image`, then reads the guest attribute
# meng/deploy that deployer.sh on the VM writes. Exits 0 only when the VM reports ok for this request.
set -eu
image=${1:?usage: deploy.sh <image>}
PROJECT=${MENG_GCP_PROJECT:-gen-lang-client-0182936557}
ZONE=${MENG_GCP_ZONE:-us-west1-a}
VM=${MENG_VM:-meng-server}
WAIT=${MENG_DEPLOY_WAIT:-900}
id=${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-$(date -u +%s)}
gc() { gcloud --project "$PROJECT" --quiet "$@"; }

echo "== deploy $image (request $id)"
# `meng-image` is what a VM that lost its state file starts from, so it follows every request.
gc compute instances add-metadata "$VM" --zone "$ZONE" --metadata "meng-deploy=$image $id,meng-image=$image" >/dev/null

start=$(date +%s) last=
while :; do
  report=$(gc compute instances get-guest-attributes "$VM" --zone "$ZONE" --query-path=meng/deploy --format='value(value)' 2>/dev/null || true)
  if [ -n "$report" ] && [ "$report" != "$last" ]; then echo "vm: $report"; last=$report; fi
  # Split into words on purpose; set -f keeps a stray * from globbing.
  set -f
  # shellcheck disable=SC2086
  set -- $report
  set +f
  if [ "${2:-}" = "$id" ]; then
    case ${1:-} in
      ok) echo "== live: $image"; exit 0 ;;
      rolled-back) echo "== $image failed /healthz; the VM went back to ${4:-the previous image}" >&2; exit 1 ;;
      failed) echo "== nothing changed on the VM: ${4:-}" >&2; exit 1 ;;
      broken)
        cat >&2 <<EOT
== $image failed, and so did the previous image ${4:-}, most likely because the new one ran a migration.
The server is down. Restore the backup taken before this deploy, ${5:-}: deploy/gcp/README.md, "When a deploy breaks".
EOT
        exit 1 ;;
    esac
  fi
  if [ $(($(date +%s) - start)) -gt "$WAIT" ]; then
    echo "== no answer from the VM in ${WAIT}s. Is meng-deployer.service running? Last report: ${last:-none}" >&2
    exit 1
  fi
  sleep 10
done
