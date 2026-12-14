#!/bin/sh
# One-time setup, from a laptop signed in to gcloud as the project owner, so that GitHub Actions can deploy and
# upload to the Chrome Web Store with no key stored in GitHub (Workload Identity Federation). Safe to run again.
#
#   deploy/gcp/setup-ci.sh
#
# Creates, all free of charge:
#   - the pool `github` and its provider `meng`, which trust only GitHub's tokens for nghdong/meng
#   - the service account meng-deployer: may set the metadata of the VM and read its guest attributes, nothing else,
#     and only from a job in the GitHub environment `production`
#   - the service account meng-cws: no GCP role at all; added to the Chrome Web Store publisher by hand, and usable
#     only from a job in the GitHub environment `chrome-web-store`
#   - the metadata enable-guest-attributes=TRUE on the VM, so deployer.sh can report back
# Prints the repository variables to set in GitHub at the end.
set -eu

PROJECT=gen-lang-client-0182936557
ZONE=us-west1-a
VM=meng-server
VM_SA=meng-server@$PROJECT.iam.gserviceaccount.com
REPO=nghdong/meng
POOL=github
PROVIDER=meng
gc() { gcloud --project "$PROJECT" --quiet "$@"; }
exists() { "$@" >/dev/null 2>&1; }

number=$(gc projects describe "$PROJECT" --format='value(projectNumber)')
gc services enable iamcredentials.googleapis.com sts.googleapis.com chromewebstore.googleapis.com

exists gc iam workload-identity-pools describe "$POOL" --location global ||
  gc iam workload-identity-pools create "$POOL" --location global --display-name 'GitHub Actions'
exists gc iam workload-identity-pools providers describe "$PROVIDER" --location global --workload-identity-pool "$POOL" ||
  gc iam workload-identity-pools providers create-oidc "$PROVIDER" --location global --workload-identity-pool "$POOL" \
    --display-name 'nghdong/meng' --issuer-uri https://token.actions.githubusercontent.com \
    --attribute-mapping 'google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment' \
    --attribute-condition "assertion.repository == '$REPO'"
principal() { echo "principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$POOL/attribute.environment/$1"; }

account() {
  exists gc iam service-accounts describe "$1@$PROJECT.iam.gserviceaccount.com" ||
    gc iam service-accounts create "$1" --display-name "$2"
  gc iam service-accounts add-iam-policy-binding "$1@$PROJECT.iam.gserviceaccount.com" \
    --role roles/iam.workloadIdentityUser --member "$(principal "$3")" >/dev/null
}
account meng-deployer 'Deploys Meng from GitHub Actions' production
account meng-cws 'Uploads Meng to the Chrome Web Store from GitHub Actions' chrome-web-store
DEPLOYER=meng-deployer@$PROJECT.iam.gserviceaccount.com

# The smallest role that lets deploy.sh write the request and read the answer.
PERMISSIONS=compute.instances.get,compute.instances.setMetadata,compute.instances.getGuestAttributes,compute.zoneOperations.get
if exists gc iam roles describe mengDeployer; then
  gc iam roles update mengDeployer --permissions "$PERMISSIONS" >/dev/null
else
  gc iam roles create mengDeployer --title 'Meng deployer' --permissions "$PERMISSIONS" >/dev/null
fi
gc compute instances add-iam-policy-binding "$VM" --zone "$ZONE" \
  --role "projects/$PROJECT/roles/mengDeployer" --member "serviceAccount:$DEPLOYER" >/dev/null
# Setting the metadata of a VM that runs as a service account needs actAs on that account.
gc iam service-accounts add-iam-policy-binding "$VM_SA" --role roles/iam.serviceAccountUser --member "serviceAccount:$DEPLOYER" >/dev/null
gc compute instances add-metadata "$VM" --zone "$ZONE" --metadata enable-guest-attributes=TRUE >/dev/null

cat <<EOF2

Done. Set these repository variables in GitHub (Settings > Secrets and variables > Actions > Variables):
  GCP_WIF_PROVIDER  projects/$number/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER
  GCP_DEPLOYER_SA   $DEPLOYER
  GCP_CWS_SA        meng-cws@$PROJECT.iam.gserviceaccount.com
Then add meng-cws@$PROJECT.iam.gserviceaccount.com in the Chrome Web Store dashboard, Account > Service accounts.
EOF2
