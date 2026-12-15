#!/bin/sh
# One-time setup, from a laptop signed in to gcloud as the project owner, so that GitHub Actions can deploy and
# upload to the Chrome Web Store with no key stored in GitHub (Workload Identity Federation). Safe to run again.
#
#   deploy/gcp/setup-ci.sh
#
# Run it only after the GitHub environments `production` and `chrome-web-store` exist and are limited to main
# (deploy/gcp/README.md, "One-time setup"): a job names an environment that does not exist yet, GitHub creates it
# with no protection.
#
# Creates, all free of charge:
#   - the pool `meng-github` (its own, so no other repository's provider shares its principals) and its provider `meng`, which trust only GitHub's tokens for the repository nghdong/meng
#     (by its id, which a deleted and recreated repository of the same name does not get)
#   - the service account meng-deployer: may read the VM and its guest attributes, nothing else, and only from a job
#     in the GitHub environment `production`. The deploy request itself goes through GitHub (deployer.sh), so this
#     account cannot change the VM
#   - the service account meng-cws: no GCP role at all; added to the Chrome Web Store publisher by hand, and usable
#     only from a job in the GitHub environment `chrome-web-store`
#   - the metadata enable-guest-attributes=TRUE on the VM, so deployer.sh can report back
# Prints the repository variables to set in GitHub at the end.
set -eu

PROJECT=gen-lang-client-0182936557
ZONE=us-west1-a
VM=meng-server
REPO_ID=1496442548  # nghdong/meng: gh api repos/nghdong/meng --jq .id
POOL=meng-github
PROVIDER=meng
gc() { gcloud --project "$PROJECT" --quiet "$@"; }
exists() { "$@" >/dev/null 2>&1; }

number=$(gc projects describe "$PROJECT" --format='value(projectNumber)')
gc services enable iamcredentials.googleapis.com sts.googleapis.com chromewebstore.googleapis.com

exists gc iam workload-identity-pools describe "$POOL" --location global ||
  gc iam workload-identity-pools create "$POOL" --location global --display-name 'GitHub Actions for nghdong/meng'
MAPPING='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment,attribute.ref=assertion.ref'
CONDITION="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main'"
if exists gc iam workload-identity-pools providers describe "$PROVIDER" --location global --workload-identity-pool "$POOL"; then
  # Bring a provider made by an earlier run of this script up to date.
  gc iam workload-identity-pools providers update-oidc "$PROVIDER" --location global --workload-identity-pool "$POOL" \
    --attribute-mapping "$MAPPING" --attribute-condition "$CONDITION" >/dev/null
else
  gc iam workload-identity-pools providers create-oidc "$PROVIDER" --location global --workload-identity-pool "$POOL" \
    --display-name 'nghdong/meng' --issuer-uri https://token.actions.githubusercontent.com \
    --attribute-mapping "$MAPPING" --attribute-condition "$CONDITION"
fi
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

# Read only: deploy.sh reads the answer of the VM. No setMetadata, which would allow a startup script, that is root on the VM.
PERMISSIONS=compute.instances.get,compute.instances.getGuestAttributes
if exists gc iam roles describe mengDeployer; then
  gc iam roles update mengDeployer --permissions "$PERMISSIONS" >/dev/null
else
  gc iam roles create mengDeployer --title 'Meng deployer' --permissions "$PERMISSIONS" >/dev/null
fi
gc compute instances add-iam-policy-binding "$VM" --zone "$ZONE" \
  --role "projects/$PROJECT/roles/mengDeployer" --member "serviceAccount:$DEPLOYER" >/dev/null
gc compute instances add-metadata "$VM" --zone "$ZONE" --metadata enable-guest-attributes=TRUE >/dev/null

cat <<EOF2

Done. Set these repository variables in GitHub (Settings > Secrets and variables > Actions > Variables):
  GCP_WIF_PROVIDER  projects/$number/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER
  GCP_DEPLOYER_SA   $DEPLOYER
  GCP_CWS_SA        meng-cws@$PROJECT.iam.gserviceaccount.com
Then add meng-cws@$PROJECT.iam.gserviceaccount.com in the Chrome Web Store dashboard, Account > Service accounts.
EOF2
