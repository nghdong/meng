#!/bin/sh
# Runs on the VM as root, under meng-deployer.service. Polls the public GitHub API for the newest deployment of the
# environment `meng-vm` of nghdong/meng, whose payload names the image and the workflow run that asks for it.
# It acts only when that run is the "Release server" or "Deploy server" workflow on main, still running, and Đông
# approved its `production` environment (verify). Then it pulls, backs up, switches, checks /healthz inside the VM,
# and goes back to the previous image on failure. It refuses to go to a lower version unless the request says so,
# and refuses a tag that does not name the digest it carries.
#
# State in $STATE: image (what start.sh runs), handled (the last deployment decided), attempts (retries of a
# deployment GitHub could not yet confirm), journal (a deploy cut between the switch and its verdict, finished at
# the next start), deployments.json (the last answer of GitHub, reused on a 304).
# It reports each step in the guest attribute meng/deploy as "<state> <deployment id> <image> <detail>",
# which deploy.sh reads. States: running, ok, rolled-back, broken, failed, refused.
#
# GitHub needs no write permission on GCP for this. A deployment that any token with deployments:write can create is
# not enough: the approval of the run is what counts, and the VM runs only a versioned image of
# docker.io/nghdong/meng-server pinned by digest. The image it runs is the file $STATE/image, which start.sh reads.
set -u
META=http://metadata.google.internal/computeMetadata/v1
STATE=${MENG_STATE:-/var/lib/meng}
REPO_API=${MENG_REPO_API:-https://api.github.com/repos/nghdong/meng}
APPROVER=${MENG_APPROVER:-nghdong}
WORKFLOWS='.github/workflows/release-server.yml .github/workflows/deploy-server.yml'
ALLOWED='^docker\.io/nghdong/meng-server:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$'
TUNNEL=${MENG_TUNNEL_URL:-https://meng-app.nguyenhuydong.com/healthz}
# 5 minutes: a long migration, or a slow read of the secrets at start, must not look like a failure.
TRIES=${MENG_HEALTH_TRIES:-60}
INTERVAL=${MENG_HEALTH_INTERVAL:-5}
# 30 polls an hour, plus 4 calls per deployment to verify it, under the 60 an hour GitHub allows a caller with no token.
POLL=${MENG_POLL_SECONDS:-120}
BACKUP=${MENG_BACKUP_CMD:-/opt/meng/backup.sh}
# A run GitHub cannot confirm yet (a stale cache, an API hiccup, an approval still settling) is asked again this many polls.
RETRIES=${MENG_VERIFY_RETRIES:-10}
# Tests set MENG_DEPLOYER_ONCE=1 to handle one answer of the GitHub API and stop.
ONCE=${MENG_DEPLOYER_ONCE:-0}

log() { echo "meng-deployer: $*" >&2; }
report() {
  log "$*"
  curl -fsS -X PUT -H 'Metadata-Flavor: Google' --data "$* $(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$META/instance/guest-attributes/meng/deploy" >/dev/null 2>&1 || log 'could not write the guest attribute: is enable-guest-attributes set?'
}
# Prints the answer of GitHub for $1. Fails with 2 when GitHub limits the rate, 1 on any other failure.
github() {
  answer=$(mktemp)
  code=$(curl -sS -o "$answer" -w '%{http_code}' --max-time 30 -H 'Accept: application/vnd.github+json' "$REPO_API/$1" 2>/dev/null || echo 000)
  case $code in
    200) cat "$answer"; rm -f "$answer" ;;
    403|429) rm -f "$answer"; return 2 ;;
    *) rm -f "$answer"; return 1 ;;
  esac
}
version_of() { printf '%s' "$1" | sed -n 's/^[^@]*:\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)@.*/\1/p'; }
# Exit 0 when version $1 is lower than version $2.
lower() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$1" ]
}

# Sets why to the reason the deployment in the file $1 must not run (empty when it may), and run_path to its workflow.
# Fails closed: an answer it cannot read refuses. transient is 1 when asking again later may give another answer.
verify() {
  why='' transient=0 run_path='' limited=0
  creator=$(jq -r '.[0].creator.login // empty' "$1")
  sha=$(jq -r '.[0].sha // empty' "$1")
  run_id=$(jq -r '.[0].payload.run_id // empty' "$1")
  attempt=$(jq -r '.[0].payload.run_attempt // empty' "$1")
  image=$(jq -r '.[0].payload.image // empty' "$1")
  downgrade=$(jq -r '.[0].payload.allow_downgrade // false' "$1")
  [ "$creator" = 'github-actions[bot]' ] || { why='not-created-by-a-workflow'; return; }
  case $run_id in ''|*[!0-9]*) why='no-run-id'; return ;; esac
  case $attempt in ''|*[!0-9]*) why='no-run-attempt'; return ;; esac
  run=$(github "actions/runs/$run_id") || { [ $? = 2 ] && limited=1; why='run-unreadable' transient=1; return; }
  run_path=$(printf '%s' "$run" | jq -r '.path // empty')
  case " $WORKFLOWS " in *" $run_path "*) ;; *) why='not-a-release-workflow'; return ;; esac
  [ "$(printf '%s' "$run" | jq -r '.head_branch // empty')" = main ] || { why='run-not-on-main'; return; }
  [ "$(printf '%s' "$run" | jq -r '.head_sha // empty')" = "$sha" ] || { why='run-of-another-commit'; return; }
  [ "$(printf '%s' "$run" | jq -r '.run_attempt // empty')" = "$attempt" ] || { why='not-the-current-attempt'; return; }
  [ "$(printf '%s' "$run" | jq -r '.status // empty')" = in_progress ] || { why='run-not-running' transient=1; return; }
  # The deploy job of this very attempt is running: it starts only after Đông approves production for this attempt,
  # so a re-run of an old run, or a deployment made beside a run, does not count.
  jobs=$(github "actions/runs/$run_id/attempts/$attempt/jobs?per_page=100") || { [ $? = 2 ] && limited=1; why='jobs-unreadable' transient=1; return; }
  printf '%s' "$jobs" | jq -e 'any(.jobs[]; (.name == "deploy" or (.name | endswith("/ deploy"))) and .status == "in_progress")' >/dev/null ||
    { why='deploy-job-not-running' transient=1; return; }
  approvals=$(github "actions/runs/$run_id/approvals") || { [ $? = 2 ] && limited=1; why='approvals-unreadable' transient=1; return; }
  printf '%s' "$approvals" | jq -e --arg who "$APPROVER" \
    'any(.[]; .state == "approved" and .user.login == $who and any(.environments[]; .name == "production"))' >/dev/null ||
    { why='production-not-approved' transient=1; return; }
  # The image must be what this run asked for. A release run tagged server-v<version> on its own commit and never goes
  # down; a Deploy server run names its version (and allow-downgrade) in its title, which run-name sets at dispatch.
  version=$(version_of "$image")
  if [ "$run_path" = .github/workflows/release-server.yml ]; then
    [ "$downgrade" = false ] || { why='release-may-not-downgrade'; return; }
    tag=$(github "git/ref/tags/server-v$version") || { [ $? = 2 ] && limited=1; why='release-tag-unreadable' transient=1; return; }
    tag_sha=$(printf '%s' "$tag" | jq -r '.object.sha // empty')
    [ "$tag_sha" = "$sha" ] || { why='image-not-released-by-this-run'; return; }
  else
    title="Deploy server $version"
    [ "$downgrade" = true ] && title="$title allow-downgrade"
    [ "$(printf '%s' "$run" | jq -r '.display_title // empty')" = "$title" ] || { why='image-not-asked-by-this-run'; return; }
  fi
}

running_image() { docker inspect -f '{{.Config.Image}}' meng 2>/dev/null; }
# The server inside the container, without the tunnel: a hiccup of Cloudflare must not roll back a good release.
local_ok() {
  docker exec meng bun -e 'const r = await fetch("http://127.0.0.1:8787/healthz"); process.exit((await r.text()) === "ok" ? 0 : 1)' >/dev/null 2>&1
}

healthy() {
  i=0
  while [ "$i" -lt "$TRIES" ]; do
    sleep "$INTERVAL"
    if [ "$(running_image)" = "$1" ] && local_ok; then return 0; fi
    i=$((i + 1))
  done
  return 1
}
tunnel_note() {
  if [ "$(curl -fsS --max-time 10 "$TUNNEL" 2>/dev/null || true)" = ok ]; then echo tunnel-ok; else echo tunnel-unreachable; fi
}

switch() {
  printf '%s\n' "$1" > "$STATE/image.new" && mv "$STATE/image.new" "$STATE/image"
  # systemd stops the stack with SIGTERM: meng drains within its 40 s grace period.
  systemctl restart meng
}

# The tag must name the digest: Docker ignores a tag next to a digest, so `:9.9.9@<old digest>` would pass the
# version checks. Pulling the tag and comparing its digest binds the two. A "Release server" run also built the image
# from the commit of the deployment, which the image's revision label says.
bound() {
  want=$1 sha=$2
  tagged=${want%@*} digest=${want#*@}
  docker pull --quiet "$tagged" >/dev/null 2>&1 || { echo pull-failed; return; }
  case " $(docker inspect -f '{{range .RepoDigests}}{{.}} {{end}}' "$tagged" 2>/dev/null) " in
    *"/meng-server@$digest "*|*" nghdong/meng-server@$digest "*) ;;
    *) echo tag-does-not-name-this-digest; return ;;
  esac
  if [ "$run_path" = .github/workflows/release-server.yml ] &&
    [ "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$tagged" 2>/dev/null)" != "$sha" ]; then
    echo image-not-built-from-this-commit
  fi
}

# Health check, then the verdict: ok, or back to the previous image. Also finishes a deploy cut by a restart.
finish() {
  id=$1 want=$2 previous=$3 backup=$4
  if healthy "$want"; then
    rm -f "$STATE/journal"
    report "ok $id $want $backup $(tunnel_note)"
    # Keep only the images in use; the one just replaced is not needed again once the new one is healthy.
    docker image prune --all --force >/dev/null 2>&1 || true
    return
  fi
  log "$want failed /healthz: rolling back to $previous"
  switch "$previous"
  if healthy "$previous"; then
    rm -f "$STATE/journal"
    report "rolled-back $id $want $previous $backup"
    return
  fi
  # The old server refusing the file means the new one migrated it, and may only have been slow: try it once more.
  log "$previous does not start either: trying $want once more"
  switch "$want"
  rm -f "$STATE/journal"
  if healthy "$want"; then
    report "ok $id $want $backup slow-start $(tunnel_note)"
  else
    # The old server refuses a file that a newer migration touched, so it fails here without writing.
    # Releasing a fixed version rolls forward with no loss; a restore loses the writes made after the backup.
    # A person decides: deploy/gcp/README.md, "When a deploy breaks".
    report "broken $id $want $previous $backup"
  fi
}

deploy() {
  want=$1 id=$2 downgrade=$3 sha=$4
  case $want in *[[:space:]]*) report "refused $id - not-an-allowed-image"; return ;; esac
  if ! printf '%s' "$want" | grep -Eq "$ALLOWED"; then
    report "refused $id $want not-an-allowed-image"
    return
  fi
  previous=$(cat "$STATE/image" 2>/dev/null || true)
  # A version older than a migration cannot open the file, so going down is asked for by name ("Deploy server").
  new_version=$(version_of "$want") old_version=$(version_of "$previous")
  if [ -n "$old_version" ] && lower "$new_version" "$old_version" && [ "$downgrade" != true ]; then
    report "refused $id $want downgrade-from-$old_version"
    return
  fi
  if [ "$want" = "$previous" ] && [ "$(running_image)" = "$want" ] && local_ok; then
    report "ok $id $want already-live"
    return
  fi
  report "running $id $want pull"
  # Pull before the stop, so the server is down only for the restart.
  unbound=$(bound "$want" "$sha")
  case $unbound in
    '') ;;
    pull-failed) report "failed $id $want pull-failed"; return ;;
    *) report "refused $id $want $unbound"; return ;;
  esac
  if ! docker pull --quiet "$want" >/dev/null; then
    report "failed $id $want pull-failed"
    return
  fi
  if [ -z "$previous" ]; then
    switch "$want"
    if healthy "$want"; then report "ok $id $want first-image $(tunnel_note)"; else report "broken $id $want first-image-unhealthy"; fi
    return
  fi
  report "running $id $want backup"
  tag=$(printf '%s' "${want##*/}" | sed 's/@.*//; s/^[^:]*://; s/[^A-Za-z0-9._-]/-/g')
  # backup.sh falls back to a one-off container of the previous image when meng is down, so a broken
  # server can still roll forward to a fixed release.
  if ! backup=$("$BACKUP" "pre-$tag" "$previous"); then
    report "failed $id $want backup-failed"
    return
  fi
  report "running $id $want switch $backup"
  printf '%s %s %s %s\n' "$id" "$want" "$previous" "$backup" > "$STATE/journal"
  switch "$want"
  finish "$id" "$want" "$previous" "$backup"
}

# Decides the newest deployment in the file $1, once. A deployment GitHub cannot confirm yet is asked again.
consider() {
  id=$(jq -r '.[0].id // empty' "$1")
  want=$(jq -r '.[0].payload.image // empty' "$1")
  [ -n "$id" ] && [ -n "$want" ] || return 0
  [ "$id" != "$(cat "$STATE/handled" 2>/dev/null || true)" ] || return 0
  # The form of the image first: it is decisive and needs no call to GitHub.
  case $want in *[[:space:]]*) why='not-an-allowed-image' ;; *) why='' ;; esac
  if [ -n "$why" ] || ! printf '%s' "$want" | grep -Eq "$ALLOWED"; then
    printf '%s\n' "$id" > "$STATE/handled"
    # Not echoed: a refused image may hold anything, a newline included.
    report "refused $id - not-an-allowed-image"
    return 0
  fi
  verify "$1"
  if [ -n "$why" ] && [ "$transient" = 1 ]; then
    a_id='' a_tries=0
    [ ! -s "$STATE/attempts" ] || read -r a_id a_tries < "$STATE/attempts"
    tries=0
    [ "$a_id" != "$id" ] || tries=$a_tries
    # A rate limit says nothing about the run, so it does not use up a try.
    [ "$limited" = 1 ] || tries=$((tries + 1))
    if [ "$tries" -lt "$RETRIES" ]; then
      printf '%s %s\n' "$id" "$tries" > "$STATE/attempts"
      if [ "$limited" = 1 ]; then report "waiting $id $want $why-rate-limited"; else report "waiting $id $want $why"; fi
      return 0
    fi
  fi
  printf '%s\n' "$id" > "$STATE/handled"
  rm -f "$STATE/attempts"
  if [ -n "$why" ]; then
    report "refused $id $want $why"
  else
    deploy "$want" "$id" "$(jq -r '.[0].payload.allow_downgrade // false' "$1")" "$(jq -r '.[0].sha // empty' "$1")"
  fi
}

mkdir -p "$STATE"
if [ -s "$STATE/journal" ]; then
  # Cut between the switch and the verdict (a reboot, a restart of this unit): finish it now.
  read -r j_id j_want j_previous j_backup < "$STATE/journal"
  report "running $j_id $j_want resumed"
  finish "$j_id" "$j_want" "$j_previous" "$j_backup"
fi
etag=
cache=$STATE/deployments.json
while true; do
  headers=$(mktemp) body=$(mktemp)
  code=$(curl -sS -o "$body" -D "$headers" -w '%{http_code}' --max-time 30 -H 'Accept: application/vnd.github+json' \
    ${etag:+-H "If-None-Match: $etag"} "$REPO_API/deployments?environment=meng-vm&per_page=1" 2>/dev/null || echo 000)
  wait=$POLL
  case $code in
    200)
      etag=$(sed -n 's/^[Ee][Tt]ag: *//p' "$headers" | tr -d '\r')
      if jq -e 'type == "array"' "$body" >/dev/null 2>&1; then mv "$body" "$cache"; consider "$cache"; fi ;;
    304) [ ! -s "$cache" ] || consider "$cache" ;;
    403|429)
      reset=$(sed -n 's/^[Xx]-[Rr]ate[Ll]imit-[Rr]eset: *//p' "$headers" | tr -d '\r')
      wait=$(( ${reset:-0} - $(date +%s) ))
      [ "$wait" -gt "$POLL" ] || wait=$POLL
      log "GitHub refused the poll (HTTP $code, rate limit?): next try in ${wait}s" ;;
    *) log "GitHub did not answer the poll (HTTP $code)" ;;
  esac
  rm -f "$headers" "$body"
  [ "$ONCE" = 1 ] && exit 0
  sleep "$wait"
done
