#!/bin/sh
# Prepares a fresh Debian VM: swap, Docker, the systemd units, the deployer and the nightly backup.
# Run as root from the directory that holds the files of deploy/gcp. Safe to run again.
set -eu
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
if ! command -v docker >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
fi
# deployer.sh reads the GitHub API with jq.
command -v jq >/dev/null || { apt-get update -qq && apt-get install -y -qq jq >/dev/null; }
install -d /opt/meng /var/lib/meng
install -m 0644 compose.yaml /opt/meng/compose.yaml
install -m 0755 start.sh backup.sh deployer.sh /opt/meng/
install -m 0644 meng.service meng-deployer.service /etc/systemd/system/
# The deployer takes over from the metadata: it starts from the image running now, or the one the metadata names.
if [ ! -s /var/lib/meng/image ]; then
  running=$(docker inspect -f '{{.Config.Image}}' meng 2>/dev/null || true)
  [ -n "$running" ] || running=$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/attributes/meng-image)
  printf '%s\n' "$running" > /var/lib/meng/image
fi
# The nightly backup used to overwrite meng.sqlite. Renamed, it becomes the oldest nightly one, which backup.sh prunes in time.
legacy=/var/lib/docker/volumes/meng-backup/_data/meng.sqlite
[ ! -f "$legacy" ] || mv "$legacy" "${legacy%/*}/nightly-legacy.sqlite"
echo '17 3 * * * root /opt/meng/backup.sh nightly >>/var/log/meng-backup.log 2>&1' > /etc/cron.d/meng-backup
systemctl daemon-reload
systemctl reenable meng.service meng-deployer.service >/dev/null 2>&1
systemctl restart meng.service meng-deployer.service
