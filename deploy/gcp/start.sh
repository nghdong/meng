#!/bin/sh
# Reads the secrets from Secret Manager into env files on tmpfs, then starts the stack.
# The secrets never touch the disk of the VM. A secret that cannot be read stops the start, so systemd tries again
# instead of running a server with no signing key or no tunnel. The exception is meng-anthropic-api-key: the
# dictionary, the sync and people's own keys work without it, so the server starts with an empty ANTHROPIC_API_KEY
# and serves only BYOK. project-key.sh, run after each deploy and by the "server watch" workflow, is what tells.
set -eu
umask 077
META=http://metadata.google.internal/computeMetadata/v1
# deployer.sh writes the image it switched to in /var/lib/meng/image. A VM without that file starts from the metadata.
STATE=${MENG_STATE:-/var/lib/meng}
RUN=${MENG_RUN:-/run/meng}
image=$(cat "$STATE/image" 2>/dev/null || curl -fsS -H 'Metadata-Flavor: Google' "$META/instance/attributes/meng-image")
# Tries three times, so a hiccup does not cost the free lookups until the next restart. The reason stays in the log.
project_key() {
  for try in 1 2 3; do
    [ "$try" = 1 ] || sleep "${MENG_KEY_WAIT:-5}"
    if value=$(gcloud secrets versions access latest --secret meng-anthropic-api-key --quiet) && [ -n "$value" ]; then
      printf '%s' "$value"
      return
    fi
  done
  echo 'start.sh: cannot read the secret meng-anthropic-api-key: starting with no free lookups' >&2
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
anthropic_key=$(project_key)
mkdir -p "$RUN"
{
  printf 'MENG_SIGNING_KEY=%s\n' "$signing_key"
  printf 'GOOGLE_CLIENT_ID=%s\n' "$client_id"
  printf 'GOOGLE_CLIENT_SECRET=%s\n' "$client_secret"
  printf 'ANTHROPIC_API_KEY=%s\n' "$anthropic_key"
} > "$RUN/server.env"
printf 'TUNNEL_TOKEN=%s\n' "$tunnel_token" > "$RUN/tunnel.env"
# A Docker Hub image is public and needs no login. An Artifact Registry image needs the VM's service account.
case $image in
  *-docker.pkg.dev/*) gcloud auth configure-docker "${image%%/*}" --quiet >/dev/null 2>&1 ;;
esac
export MENG_IMAGE="$image"
docker compose -f /opt/meng/compose.yaml pull --quiet
exec docker compose -f /opt/meng/compose.yaml up --remove-orphans
