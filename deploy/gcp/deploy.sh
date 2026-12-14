#!/bin/sh
# Asks the VM to deploy an image and waits for the answer. Runs in the deploy job of
# .github/workflows/deploy-server.yml, or on a laptop signed in to gh and gcloud.
#
#   deploy/gcp/deploy.sh <image>      e.g. docker.io/nghdong/meng-server:0.3.0@sha256:…
#
# It creates a GitHub deployment of the environment `meng-vm` whose payload names the image; deployer.sh on the VM
# polls for it. Then it reads the guest attribute meng/deploy that deployer.sh writes (read-only access to the VM)
# and records the outcome on the deployment. Exits 0 only when the VM reports ok for this deployment.
set -eu
image=${1:?usage: deploy.sh <image>}
REPO=${MENG_REPO:-nghdong/meng}
PROJECT=${MENG_GCP_PROJECT:-gen-lang-client-0182936557}
ZONE=${MENG_GCP_ZONE:-us-west1-a}
VM=${MENG_VM:-meng-server}
WAIT=${MENG_DEPLOY_WAIT:-900}
ref=${MENG_DEPLOY_REF:-${GITHUB_SHA:-$(git rev-parse HEAD)}}

id=$(printf '{"ref":"%s","environment":"meng-vm","auto_merge":false,"required_contexts":[],"production_environment":true,"description":"%s","payload":{"image":"%s"}}' \
  "$ref" "Deploy $image" "$image" | gh api "repos/$REPO/deployments" --input - --jq .id)
echo "== deploy $image (GitHub deployment $id)"
status() { gh api "repos/$REPO/deployments/$id/statuses" -f state="$1" -f description="$2" >/dev/null || true; }
status in_progress 'waiting for the VM'

start=$(date +%s) last=
while :; do
  report=$(gcloud --project "$PROJECT" --quiet compute instances get-guest-attributes "$VM" --zone "$ZONE" \
    --query-path=meng/deploy --format='value(value)' 2>/dev/null || true)
  if [ -n "$report" ] && [ "$report" != "$last" ]; then echo "vm: $report"; last=$report; fi
  # Split into words on purpose; set -f keeps a stray * from globbing.
  set -f
  # shellcheck disable=SC2086
  set -- $report
  set +f
  if [ "${2:-}" = "$id" ]; then
    case ${1:-} in
      ok)
        case $report in *tunnel-unreachable*) echo "warning: the server is healthy on the VM, but $image does not answer through the tunnel yet" >&2 ;; esac
        status success 'live'; echo "== live: $image"; exit 0 ;;
      rolled-back) status failure 'rolled back'; echo "== $image failed /healthz; the VM went back to ${4:-the previous image}" >&2; exit 1 ;;
      failed|refused) status failure "${4:-failed}"; echo "== nothing changed on the VM: ${4:-}" >&2; exit 1 ;;
      broken)
        status error 'server down: restore needed'
        cat >&2 <<EOT
== $image failed, and so did the previous image ${4:-}, most likely because the new one ran a migration.
The server is down. Restore the backup taken before this deploy, ${5:-}: deploy/gcp/README.md, "When a deploy breaks".
EOT
        exit 1 ;;
    esac
  fi
  if [ $(($(date +%s) - start)) -gt "$WAIT" ]; then
    status error 'no answer from the VM'
    echo "== no answer from the VM in ${WAIT}s. Is meng-deployer.service running? Last report: ${last:-none}" >&2
    exit 1
  fi
  sleep 10
done
