#!/bin/sh
# Reads the secrets from Secret Manager into env files on tmpfs, then starts the stack.
# The secrets never touch the disk of the VM. Only meng-anthropic-api-key may be missing (no version):
# an empty ANTHROPIC_API_KEY means the instance serves only BYOK. Any other secret that cannot be read stops the
# start, so systemd tries again instead of running a server with no signing key or no tunnel.
set -eu
umask 077
META=http://metadata.google.internal/computeMetadata/v1
# deployer.sh writes the image it switched to in /var/lib/meng/image. A VM without that file starts from the metadata.
image=$(cat /var/lib/meng/image 2>/dev/null || curl -fsS -H 'Metadata-Flavor: Google' "$META/instance/attributes/meng-image")
secret() {
  gcloud secrets versions access latest --secret "$1" --quiet 2>/dev/null || true
}
need() {
  value=$(gcloud secrets versions access latest --secret "$1" --quiet) && [ -n "$value" ] ||
    { echo "start.sh: cannot read the secret $1" >&2; return 1; }
  printf '%s' "$value"
}
signing_key=$(need meng-signing-key)
client_id=$(need meng-google-client-id)
client_secret=$(need meng-google-client-secret)
tunnel_token=$(need meng-tunnel-token)
mkdir -p /run/meng
{
  printf 'MENG_SIGNING_KEY=%s\n' "$signing_key"
  printf 'GOOGLE_CLIENT_ID=%s\n' "$client_id"
  printf 'GOOGLE_CLIENT_SECRET=%s\n' "$client_secret"
  printf 'ANTHROPIC_API_KEY=%s\n' "$(secret meng-anthropic-api-key)"
} > /run/meng/server.env
printf 'TUNNEL_TOKEN=%s\n' "$tunnel_token" > /run/meng/tunnel.env
# A Docker Hub image is public and needs no login. An Artifact Registry image needs the VM's service account.
case $image in
  *-docker.pkg.dev/*) gcloud auth configure-docker "${image%%/*}" --quiet >/dev/null 2>&1 ;;
esac
export MENG_IMAGE="$image"
docker compose -f /opt/meng/compose.yaml pull --quiet
exec docker compose -f /opt/meng/compose.yaml up --remove-orphans
