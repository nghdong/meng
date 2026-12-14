#!/bin/sh
# Reads the secrets from Secret Manager into env files on tmpfs, then starts the stack.
# The secrets never touch the disk of the VM. A secret with no version is left empty:
# an empty ANTHROPIC_API_KEY means the instance serves only BYOK.
set -eu
umask 077
META=http://metadata.google.internal/computeMetadata/v1
# deployer.sh writes the image it switched to in /var/lib/meng/image. A VM without that file starts from the metadata.
image=$(cat /var/lib/meng/image 2>/dev/null || curl -fsS -H 'Metadata-Flavor: Google' "$META/instance/attributes/meng-image")
secret() {
  gcloud secrets versions access latest --secret "$1" --quiet 2>/dev/null || true
}
mkdir -p /run/meng
{
  printf 'MENG_SIGNING_KEY=%s\n' "$(secret meng-signing-key)"
  printf 'GOOGLE_CLIENT_ID=%s\n' "$(secret meng-google-client-id)"
  printf 'GOOGLE_CLIENT_SECRET=%s\n' "$(secret meng-google-client-secret)"
  printf 'ANTHROPIC_API_KEY=%s\n' "$(secret meng-anthropic-api-key)"
} > /run/meng/server.env
printf 'TUNNEL_TOKEN=%s\n' "$(secret meng-tunnel-token)" > /run/meng/tunnel.env
# A Docker Hub image is public and needs no login. An Artifact Registry image needs the VM's service account.
case $image in
  *-docker.pkg.dev/*) gcloud auth configure-docker "${image%%/*}" --quiet >/dev/null 2>&1 ;;
esac
export MENG_IMAGE="$image"
docker compose -f /opt/meng/compose.yaml pull --quiet
exec docker compose -f /opt/meng/compose.yaml up --remove-orphans
