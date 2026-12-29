#!/bin/sh
# Asks the VM to deploy an image and waits for the answer. Runs only in the deploy job of
# .github/workflows/deploy-server.yml: the VM checks that the workflow run named in the request is a release or
# deploy run on main, still running and approved for production, so a request from anywhere else is refused.
#
#   deploy/gcp/deploy.sh <image>      e.g. docker.io/nghdong/meng-server:0.3.0@sha256:…
#
# It creates a GitHub deployment of the environment `meng-vm` whose payload names the image; deployer.sh on the VM
# polls for it. MENG_ALLOW_DOWNGRADE=true lets it go to a lower version. Then it reads the guest attribute meng/deploy that deployer.sh writes (read-only access to the VM)
# and records the outcome on the deployment. Exits 0 only when the VM reports ok for this deployment and the live
# server does not say that Meng's Anthropic key is missing (project-key.sh).
set -eu
image=${1:?usage: deploy.sh <image>}
REPO=${MENG_REPO:-nghdong/meng}
PROJECT=${MENG_GCP_PROJECT:-gen-lang-client-0182936557}
ZONE=${MENG_GCP_ZONE:-us-west1-a}
VM=${MENG_VM:-meng-server}
# The worst case on the VM: 10 polls of 2 minutes waiting for GitHub to confirm the run, a pull, a backup, and three
# health checks of 5 minutes (new image, old image, new image again).
WAIT=${MENG_DEPLOY_WAIT:-2700}
run=${GITHUB_RUN_ID:?deploy.sh runs in the deploy job of GitHub Actions, whose run the VM checks}
downgrade=${MENG_ALLOW_DOWNGRADE:-false}
[ "$downgrade" = true ] || downgrade=false

# Fail now, not after 15 minutes of silence, if the read access to the VM is broken (a wrong variable, IAM).
if ! gcloud --project "$PROJECT" --quiet compute instances describe "$VM" --zone "$ZONE" --format='value(name)' >/dev/null; then
  echo "== cannot read the VM $VM: check GCP_WIF_PROVIDER, GCP_DEPLOYER_SA and deploy/gcp/setup-ci.sh" >&2
  exit 1
fi

id=$(printf '{"ref":"%s","environment":"meng-vm","auto_merge":false,"required_contexts":[],"production_environment":true,"description":"%s","payload":{"image":"%s","run_id":%s,"run_attempt":%s,"allow_downgrade":%s}}' \
  "${GITHUB_SHA:?}" "Deploy $image" "$image" "$run" "${GITHUB_RUN_ATTEMPT:?}" "$downgrade" | gh api "repos/$REPO/deployments" --input - --jq .id)
echo "== deploy $image (GitHub deployment $id)"
# A status that cannot be written does not stop the deploy, but it is shown.
status() { gh api "repos/$REPO/deployments/$id/statuses" -f state="$1" -f description="$2" >/dev/null || echo "::warning::could not record '$1' on deployment $id" >&2; }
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
  case ${2:-} in
    ''|*[!0-9]*) ;;
    *) if [ "$2" -gt "$id" ]; then status inactive 'superseded'; echo "== a newer deployment ($2) took over" >&2; exit 1; fi ;;
  esac
  if [ "${2:-}" = "$id" ]; then
    case ${1:-} in
      waiting) ;;
      ok)
        case $report in *tunnel-unreachable*) echo "warning: the server is healthy on the VM, but $image does not answer through the tunnel yet" >&2 ;; esac
        status success 'live'; echo "== live: $image"
        # No answer is only a warning, like the tunnel above: "server watch" asks again.
        key=0; "$(dirname "$0")/project-key.sh" || key=$?
        [ "$key" = 1 ] || exit 0
        echo "== the image stays live. Once the key is back, run Deploy server with this version: it changes nothing on the VM and completes the release" >&2
        exit 1 ;;
      rolled-back) status failure 'rolled back'; echo "== $image failed /healthz; the VM went back to ${4:-the previous image}" >&2; exit 1 ;;
      failed|refused) status failure "${4:-failed}"; echo "== nothing changed on the VM: ${1:-} ${4:-}" >&2; exit 1 ;;
      broken)
        status error 'server down'
        cat >&2 <<EOT
== $image failed, and so did the previous image ${4:-}, most likely because the new one ran a migration.
The server is down. Release a fixed version (no data lost), or restore the backup taken before this deploy,
${5:-}: deploy/gcp/README.md, "When a deploy breaks".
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
