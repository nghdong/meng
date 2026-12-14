#!/bin/sh
# Release from the laptop: check, test, push the image to Docker Hub, build the extension zip,
# and with --deploy, back up the live database, switch the VM to the new image and wait for /healthz.
#
#   deploy/gcp/release.sh [--deploy] [--release vX.Y.Z]
#
# --deploy   back up, deploy, health check, and roll the image back if the check fails
# --release  also tag the commit and create a GitHub release with the extension zip
set -eu

PROJECT=gen-lang-client-0182936557
ZONE=us-west1-a
VM=meng-server
REPO=${MENG_IMAGE_REPO:-docker.io/nghdong/meng-server}
URL=https://meng-app.nguyenhuydong.com
BACKUPS=${MENG_BACKUPS:-$HOME/.meng-backups}

deploy=0 version=
while [ $# -gt 0 ]; do
  case $1 in
    --deploy) deploy=1 ;;
    --release) version=${2:?--release needs a version such as v0.2.0}; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo 'the working tree has changes: commit them first, so the image matches a commit' >&2
  exit 1
fi
sha=$(git rev-parse --short HEAD)
image=$REPO:$sha
gc() { gcloud --project "$PROJECT" "$@"; }
vm() { gc compute ssh "$VM" --zone "$ZONE" --command "$1"; }

echo '== check and test'
bun run check
bun run test

echo "== image $image"
docker buildx build --platform linux/amd64 -t "$image" ${version:+-t "$REPO:$version"} --push .

echo '== extension'
out=$(mktemp -d)
bun apps/extension/build.ts --backend "$URL" --key deploy/gcp/extension-key.pub --out "$out/meng"
mkdir -p dist
zip_file=$PWD/dist/meng-extension-${version:-$sha}.zip
rm -f "$zip_file"
(cd "$out/meng" && zip -qr "$zip_file" .)
echo "extension zip: $zip_file"

if [ "$deploy" = 1 ]; then
  previous=$(gc compute instances describe "$VM" --zone "$ZONE" \
    --format='value(metadata.items.filter(key:meng-image).extract(value).flatten())')
  echo "== deploy $previous -> $image"

  # A backup on the VM and a copy on this laptop: the nightly one sits on the same disk as the data.
  mkdir -p "$BACKUPS"
  backup=pre-$sha-$(date -u +%Y%m%dT%H%M%SZ).sqlite
  vm "sudo docker exec meng meng backup /backup/$backup >&2 && sudo gzip -c /var/lib/docker/volumes/meng-backup/_data/$backup" > "$BACKUPS/$backup.gz"
  gzip -t "$BACKUPS/$backup.gz"
  echo "backup: $BACKUPS/$backup.gz (and /backup/$backup in the meng-backup volume)"

  switch() {
    gc compute instances add-metadata "$VM" --zone "$ZONE" --metadata "meng-image=$1" >/dev/null
    # systemd stops the stack with SIGTERM: meng drains within its 40 s grace period.
    vm 'sudo systemctl restart meng'
  }
  healthy() {
    i=0
    while [ $i -lt 30 ]; do
      [ "$(curl -fsS --max-time 5 "$URL/healthz" 2>/dev/null || true)" = ok ] && return 0
      sleep 5; i=$((i + 1))
    done
    return 1
  }

  switch "$image"
  if healthy; then
    echo "== live: $image"
  else
    echo "== $image failed /healthz: rolling back to $previous" >&2
    switch "$previous"
    if healthy; then
      echo "rolled back to $previous" >&2
    else
      # The old server refuses a file that a newer migration touched, so it fails here without writing.
      cat >&2 <<EOF
the old image does not start either, most likely because the new one ran a migration.
Restore the backup taken before this deploy (design.md, section 1), then start the old image:
  gcloud compute ssh $VM --zone $ZONE --project $PROJECT
  sudo systemctl stop meng
  sudo docker run --rm -u 0 --entrypoint sh -v meng-data:/data -v meng-backup:/backup $previous -c 'rm -f /data/* && cp /backup/$backup /data/meng.sqlite && chown 1000:1000 /data/meng.sqlite'
  sudo systemctl start meng
EOF
    fi
    exit 1
  fi
fi

if [ -n "$version" ]; then
  echo "== GitHub release $version"
  git tag "$version"
  git push origin "$version"
  gh release create "$version" "$zip_file" --title "$version" --generate-notes --notes "Image: \`$REPO:$version\` (\`$image\`)"
fi
