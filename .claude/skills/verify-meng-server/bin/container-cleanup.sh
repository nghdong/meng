#!/bin/sh
# Remove what container-launch.sh made: containers, networks and volumes named $MENG_CT_PREFIX-<name> or $MENG_CT_PREFIX-<name>-*.
# Usage: container-cleanup.sh <name> | --all [--images]. --all takes every one with the prefix. --images also removes the $P-server:* images.
# It copies each container's log to $MENG_EVIDENCE/<container>.log first. It never touches a name without the prefix.
set -u
prefix=${MENG_CT_PREFIX:-meng-verify}
evidence=${MENG_EVIDENCE:-/tmp/meng-evidence/verify-meng-server}
target=${1:?usage: container-cleanup.sh <name> | --all [--images]}
if [ "$target" = --all ]; then match="^$prefix-"; else match="^$prefix-$target(-|\$)"; fi
mkdir -p "$evidence"
for c in $(docker ps -a --format '{{.Names}}' | grep -E "$match"); do
  docker logs "$c" >"$evidence/$c.log" 2>&1 || true
  docker rm -f "$c" >/dev/null
done
for n in $(docker network ls --format '{{.Name}}' | grep -E "$match"); do docker network rm "$n" >/dev/null; done
for v in $(docker volume ls --format '{{.Name}}' | grep -E "$match"); do docker volume rm -f "$v" >/dev/null; done
if [ "${2:-}" = --images ]; then
  for i in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$prefix-server:"); do docker rmi -f "$i" >/dev/null; done
fi
echo "cleanup: removed $target for prefix $prefix"
