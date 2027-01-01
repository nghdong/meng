# Deploy on Google Cloud with a Cloudflare tunnel

The public instance runs on one free-tier e2-micro VM. Cloudflare terminates TLS and reaches the server through a tunnel that the VM opens outward, so the server publishes no port. Secrets live in Secret Manager and reach the containers through env files on tmpfs (`/run/meng`), so they never touch the disk of the VM. They are still visible to root on the VM and in `docker inspect`.

| Thing | Value |
|---|---|
| GCP project | `gen-lang-client-0182936557` |
| VM | `meng-server`, e2-micro, `us-west1-a`, Debian 13, 30 GB pd-standard |
| VM service account | `meng-server@gen-lang-client-0182936557.iam.gserviceaccount.com`: registry reader, log and metric writer, secret accessor on the `meng-*` secrets only |
| Image | `docker.io/nghdong/meng-server:<version>` (also tagged `:<commit>`), public, deployed pinned by digest. The older images are in Artifact Registry, `us-west1-docker.pkg.dev/gen-lang-client-0182936557/meng/server`, which keeps the 3 newest |
| Tunnel | `meng`, hostname `meng-app.nguyenhuydong.com` |
| Extension ids | `akgeekfdaeghhjnjcdbfoggoomdbhnkh` from the Chrome Web Store, and `heejibmbojlpipmejnbbhpdfnefehckn` for a build loaded unpacked, fixed by [`extension-key.pub`](extension-key.pub). The private half is the secret `meng-extension-private-key` |

The free tier covers one e2-micro per billing account, in us-west1, us-central1 or us-east1, with up to 30 GB of standard disk. A second e2-micro in the same billing account is billed.

## Secrets

| Secret | Becomes | Note |
|---|---|---|
| `meng-signing-key` | `MENG_SIGNING_KEY` | random, made with `openssl rand -base64 48`. Changing it signs every device out |
| `meng-google-client-id` | `GOOGLE_CLIENT_ID` | Web application client, redirect URI `https://meng-app.nguyenhuydong.com/oauth/idp/google/callback` |
| `meng-google-client-secret` | `GOOGLE_CLIENT_SECRET` | |
| `meng-anthropic-api-key` | `ANTHROPIC_API_KEY` | Meng's own key, which pays for the free lookups. Without it the server still runs and serves only BYOK, see [below](#when-lookups-stop-working) |
| `meng-tunnel-token` | `TUNNEL_TOKEN` of cloudflared | `cloudflared tunnel token meng` |

Add a version without the value passing through a shell history:

```bash
gcloud secrets versions add meng-anthropic-api-key --data-file=- --project gen-lang-client-0182936557   # paste, then Ctrl-D
```

`start.sh` reads the latest version of each secret only when the stack starts, so restart it after a change:

```bash
gcloud compute ssh meng-server --zone us-west1-a --command 'sudo systemctl restart meng'
curl -s https://meng-app.nguyenhuydong.com/v1/config | jq .payers.project   # true: the server holds Meng's Anthropic key
```

To retire an old key, destroy its version, never the secret: deleting the secret also deletes the access of the VM.

### When lookups stop working

The server watches the lookups that Meng's own key pays for (`LookupAlarm` in [`alarm.ts`](../../apps/server/src/alarm.ts)) and writes one line to the log `meng-alert` of Cloud Logging, `MENG_ALERT_LOG`, when they stop working. [`alert-policy.json`](alert-policy.json) turns that line into an email, which names the problem:

| Problem | When the server writes it | What to do |
|---|---|---|
| `no_key` | it started without the key | bring the key back, below |
| `key_rejected` | Anthropic refused the key 3 times in a row | make a new key in the Claude Console, add a version, restart |
| `no_credit` | the Anthropic account had no money or limit left 3 times in a row | add credit or raise the limit; no restart |
| `provider_refused` | Anthropic refused the request at least 3 times in a row, for 5 minutes or more | read `MENG_MODEL` against the models Anthropic still serves |
| `provider_unavailable` | Anthropic gave no answer at least 3 times in a row, for 5 minutes or more | read https://status.claude.com and wait |

One answer from the AI ends the outage. An outage is told once, then once a day while lookups go on failing, and two emails are an hour apart or more. A person's own key that fails, and a quota that ran out, are not told. Two things are not told either: the month's budget of the project running out (`MENG_PROJECT_UNITS_PER_MONTH`), and a server that is down, since it is the one that writes. The server learns of an outage only from lookups, so on a quiet night the email waits for the third one.

Set the email up once, as the owner of the project. The address goes only into the notification channel, never into this public repository:

```bash
P=gen-lang-client-0182936557
gcloud services enable logging.googleapis.com monitoring.googleapis.com --project $P   # the server writes through the first one
gcloud beta monitoring channels create --project $P --display-name 'Meng operator' --type email --channel-labels email_address=…
gcloud beta monitoring channels list --project $P --format 'value(name)'
gcloud monitoring policies create --project $P --policy-from-file deploy/gcp/alert-policy.json --notification-channels <the name above>
# wait 10 minutes: a new policy missed a line written 2 minutes after it was made. Then write one as the VM's own
# service account, as the server does. The email must arrive within a minute; another test within the hour needs another problem:
gcloud compute ssh meng-server --zone us-west1-a --project $P --command \
  'gcloud logging write meng-alert "{\"problem\":\"test\"}" --payload-type json --severity ERROR'
```

If that command is refused, the server is too: the service account needs `roles/logging.logWriter`, and the VM the scope `cloud-platform`. Cloud Monitoring charges nothing for alerting before 1 September 2027 (read on 1 January 2027); after that it may be up to 0.35 USD a month for this one policy, and deleting the policy ends it.

`start.sh` tries three times to read `meng-anthropic-api-key`, then starts without it, because the dictionary, the sync and people's own keys do not need it. The free lookups are off until the key is back.

To bring the key back, read why on the VM with `sudo journalctl -u meng | grep -B 5 'free lookups'`, add a version (above), and restart. If the secret itself was deleted, create it again and give the VM access:

```bash
gcloud secrets create meng-anthropic-api-key --replication-policy automatic --project gen-lang-client-0182936557
gcloud secrets add-iam-policy-binding meng-anthropic-api-key --project gen-lang-client-0182936557 \
  --member serviceAccount:meng-server@gen-lang-client-0182936557.iam.gserviceaccount.com --role roles/secretmanager.secretAccessor
```

To run without the key on purpose, take `MENG_ALERT_LOG` out of `compose.yaml` too, or the server reminds you every day.

The settings that are not secret (`MENG_PUBLIC_URL`, `MENG_TRUSTED_PROXY_HOPS`, `MENG_EXTENSION_IDS` and the quotas `MENG_PROJECT_UNITS_PER_MONTH`, `MENG_PERSONAL_UNITS_PER_DAY`, `MENG_GUEST_UNITS_LIFETIME`, `MENG_GUEST_POOL_UNITS_PER_DAY`, `MENG_GUEST_NETWORK_PERCENT`, the number of lookups an account keeps, `MENG_LOOKUPS_KEPT`, and the emails that may open the admin page of the webapp, `MENG_ADMIN_EMAILS`) are in [`compose.yaml`](compose.yaml). A change there needs no new image: copy the file to `/opt/meng/compose.yaml` on the VM and restart `meng`. `MENG_TRUSTED_PROXY_HOPS` is 1 because Cloudflare appends the client address to `X-Forwarded-For` and cloudflared adds no hop of its own.

## Release and deploy

Merging to main deploys nothing. A release is cut by hand from the Actions tab of GitHub, on the branch main (the workflows refuse any other):

- **Release server** (`.github/workflows/release-server.yml`): choose patch, minor or major, or type a version. It runs check and test, pushes `docker.io/nghdong/meng-server:<version>` (and `:<commit>`), tags `server-v<version>`, writes a GitHub release with the commits to the server since the last one, then deploys once Đông approves the `production` environment. The release stays a pre-release until the VM reports ok.
- **Deploy server** (`.github/workflows/deploy-server.yml`): deploys a version already released, for example to go back to an earlier one. The VM refuses a lower version unless `allow_downgrade` is ticked, because going back past a release that added a migration does not work: the old server refuses the migrated file, the VM reports `broken`, and the server stays down until a restore. Read the releases in between before you tick it.

The server and the extension ship apart, so three rules keep them in step (decisions.md): the server only adds (a route or field may be added, never changed or removed, and a list of type `Open` may grow); the server release goes live before the extension that needs it (see [STORE.md](../../apps/extension/STORE.md)); and when a release must break what an older extension calls, wait until the new extension is in the store, then set `MENG_MIN_EXTENSION` to its version in `compose.yaml`, so an older one gets `client_too_old` and asks its user to update. No release or deploy button ships `compose.yaml`: copy it to `/opt/meng/compose.yaml` on the VM and restart the `meng` service. A server release lists the wire files changed since the last release at the top of its notes, to read before approving the deploy.

The deploy job creates a GitHub deployment of the environment `meng-vm` whose payload names the image, pinned by digest, and its own workflow run. [`deployer.sh`](deployer.sh) on the VM (the unit [`meng-deployer.service`](meng-deployer.service)) polls the public GitHub API for it every 2 minutes, within the 60 calls an hour GitHub allows without a token, and applies it:

1. Refuse it unless GitHub Actions created it for the current attempt of a run of "Release server" or "Deploy server" on main, for the same commit, whose `deploy` job is running (it starts only after Đông approves `production` for that attempt), and unless the image is what that run asked for: a Release server run tagged `server-v<version>` on that commit and never goes down; a Deploy server run carries the version, and `allow-downgrade` when ticked, in its title. Any token with `deployments: write` can create a deployment, so the deployment alone proves nothing; the approved run does. An answer the VM cannot read, or a run whose approval GitHub does not show yet, is asked again on the next polls (10 at most) and then refused.
2. Refuse any image that is not `docker.io/nghdong/meng-server:<x.y.z>@sha256:<digest>`, a tag whose digest on Docker Hub is not that digest (Docker ignores a tag next to a digest, so the version would be a lie), an image of "Release server" whose revision label is not the deployment's commit, and a lower version than the one running unless the request allows it.
3. Pull the new image while the old server still runs.
4. Back up with [`backup.sh`](backup.sh) to `/backup/pre-<version>-<time>.sqlite`, through a one-off container of the previous image when `meng` does not answer. `meng backup` copies a consistent snapshot of the running database and keeps it only if it passes SQLite's integrity check. A failed backup stops the deploy before anything changes.
5. Note the deploy in `/var/lib/meng/journal`, write the image to `/var/lib/meng/image`, which [`start.sh`](start.sh) reads, and restart `meng`. If the deployer is cut before step 7 decides (a reboot), it finishes steps 6 and 7 when it starts again. systemd stops the stack with SIGTERM, and the server drains within its 40 s grace period.
6. Wait up to 5 minutes for the container to run the new image and for `ok` from `/healthz`, asked inside the container, so a hiccup of Cloudflare does not roll back a good release. The tunnel is checked after that, and a tunnel that does not answer is only a warning in the job log.
7. If the check fails, switch back to the previous image. The old server refuses a file that a newer migration changed (`user_version` above its `MIGRATIONS`), so a rollback never writes to that file. If the old image does not start either, the new one has migrated the file and may only have been slow, so it gets one more try of 5 minutes before the VM reports `broken`. After a good deploy, prune the Docker images no longer in use, so the 30 GB disk does not fill up.

The VM reports each step in the guest attribute `meng/deploy`, which [`deploy.sh`](deploy.sh) prints in the job log and records on the GitHub deployment. The job fails unless the VM reports `ok`. GitHub gets no write access to GCP: `meng-deployer` can only read the VM and its guest attributes. Only one deployment runs at a time: when two are created close together, the VM takes the newest, and the older job reports that it was superseded.

The metadata `meng-image` is what a VM with no `/var/lib/meng/image` starts from, such as a new VM. Deploys do not change it, so set it by hand to the current image when you rebuild the VM.

From a laptop signed in to Docker Hub, `deploy/gcp/release.sh` checks, tests and pushes `:<commit>` to try an image by hand. It cannot deploy: every deploy goes through an approved run of the workflows.

The image on Docker Hub is public, so it holds no secret: they reach the container only through `/run/meng`. Build in GitHub or on the laptop, not on the VM: the e2-micro has 1 GB of memory.

### After the store approves

The **store watch** workflow (`.github/workflows/store-watch.yml`) asks the Chrome Web Store every 30 minutes where the extension stands, with [`status.sh`](../chrome-web-store/status.sh) and a read-only token of `meng-cws`, and writes only when something changed:

- The first line of each `ext-v<version>` release says what the store says now: `in review since …`, `approved and staged since …` (publish it in the dashboard), `live since … for N% of users`, `rejected on …` (the reason is only in the store's email and the dashboard), `replaced by <version> on …`. The time is when the watch first saw that state, so it can be up to 30 minutes late (GitHub may delay a scheduled run further). Run the workflow by hand to look now, with "dry run" to only print.
- When the newest extension goes live, its release becomes the latest of the repository, until the next server release takes that back.
- When the newest extension changes state (not when it enters review), it comments on every open PR labelled `wait-for-store`. Label the PR that launches what waits for the store, such as a landing page about the new version, when the extension is submitted. A comment only says to look: read the release again before acting on it.

What follows a live extension, in order: merge the launch PRs that were reviewed (the landing deploys from main by itself), check the landing and the version the store shows, then the server steps that wait for the new extension, if the release needs them: a server release or redeploy, turning on the lookup cap ([below](#turn-on-the-lookup-cap)), and, at least 3 days after it went live and only after a breaking change, raising `MENG_MIN_EXTENSION` on the VM. Đông approves those server steps once, with the extension release itself; a step that was not named then still asks.

GitHub turns off a scheduled workflow after 60 days without a commit in a public repository: if this watch stops, turn it on again in the Actions tab.

### When a deploy breaks

If the previous image fails too, most likely because the new one ran a migration, the job fails with `broken` and the name of the backup taken in step 4. The server is down. There are two ways out:

- **Roll forward** (no data lost): fix the bug, merge, and run "Release server" again. The VM backs up the stopped database with a one-off container of the previous image, so the deploy goes ahead even though `meng` does not start.
- **Restore** the backup of step 4, which loses the writes made after it, so a person runs it. It moves the current files aside instead of deleting them:

```bash
gcloud compute ssh meng-server --zone us-west1-a --project gen-lang-client-0182936557
sudo systemctl stop meng
sudo docker run --rm -u 0 --entrypoint sh -v meng-data:/data -v meng-backup:/backup "$(cat /var/lib/meng/image)" \
  -c 'aside=/backup/before-restore-$(date -u +%Y%m%dT%H%M%SZ) && mkdir "$aside" && mv /data/* "$aside"/ && cp /backup/<backup file> /data/meng.sqlite && chown 1000:1000 /data/meng.sqlite'
sudo docker run --rm --entrypoint meng -v meng-data:/data "$(cat /var/lib/meng/image)" held-keys pause-all   # before the server starts, see "Keys held at Meng"
sudo systemctl start meng
```

Delete the `before-restore-*` directory within 14 days: it holds what people deleted since, and `backup.sh` does not prune it.

A migration runs once and has no down step, so going back from a release that adds one always means a restore.

### One-time setup for GitHub Actions

Run once by the project owner, in this order. Everything it creates is free:

1. In GitHub, Settings > Environments, create three environments, each with "Deployment branches" set to `main` only: `production`, with Đông as required reviewer and "Prevent self-review" off (Đông starts the release and approves it); `chrome-web-store`; and `docker-hub`, holding the secret `DOCKERHUB_TOKEN`, a Docker Hub access token with read and write. A personal token reaches every repository of the account, not only `nghdong/meng-server`, so keep two-factor sign-in on the Docker Hub account: on a Deploy server run, what the image holds rests on that account. Do this first: a job that names an environment that does not exist makes GitHub create it with no protection.
2. From a laptop signed in to gcloud, run `deploy/gcp/setup-ci.sh`. It creates the Workload Identity pool, which trusts only tokens of this repository (by its id) on main, the service account `meng-deployer` (read the VM and its guest attributes, nothing else) and `meng-cws` (no GCP role), and turns on guest attributes on the VM. No key is made: GitHub gets a token for one job at a time.
3. Set the repository variables that `setup-ci.sh` prints, plus `DOCKERHUB_USERNAME` and `CWS_PUBLISHER_ID` (Chrome Web Store dashboard, Publisher > Settings).
4. In the Chrome Web Store dashboard, add `meng-cws@gen-lang-client-0182936557.iam.gserviceaccount.com` under Publisher > Settings > Service account. Do not create a new publisher for it.
5. Copy this directory to the VM and run `setup.sh` again (below). It installs jq, `backup.sh`, `deployer.sh` and `meng-deployer.service`, and restarts `meng`, which takes a few seconds.
6. In the ruleset of main, require the status checks `check`, `test` and `privacy`, so a red CI cannot merge. Do not push tags `server-v*` or `ext-v*` by hand: a tag shifts the next version. (A ruleset cannot enforce this, because the workflows create tags with the Actions token, which a ruleset cannot list as a bypass.)
7. Check it: `sudo systemctl status meng-deployer` on the VM shows it polling; `gcloud compute instances get-guest-attributes meng-server --zone us-west1-a --query-path=meng/` answers (empty before the first deploy); the first "Release server" then deploys for real; running "Deploy server" with that same version afterwards should end in `ok … already-live`.

## Set up a new VM

Create the VM with the service account above and the `cloud-platform` scope, set the metadata `meng-image`, then copy this directory and run [`setup.sh`](setup.sh):

```bash
gcloud compute scp deploy/gcp/* meng-server:/tmp/ --zone us-west1-a
gcloud compute ssh meng-server --zone us-west1-a --command 'cd /tmp && sudo sh setup.sh'
```

`setup.sh` adds 1 GB of swap, installs Docker, installs [`meng.service`](meng.service), the deployer and the nightly backup in `/etc/cron.d/meng-backup`, then starts the stack. It is safe to run again.

## Backup and restore

The cron job runs `backup.sh nightly` at 03:17 UTC, and each deploy runs `backup.sh pre-<version>` first. Both write into the `meng-backup` volume. `backup.sh` keeps the 7 newest of each kind, nightly and pre-deploy, so a day of many deploys does not push out the nightly ones, and drops both kinds once they are 14 days old, which is what the webapp and the privacy page tell people who delete something. When a backup fails it still drops the old ones, except the newest: fix the cause within days (`/var/log/meng-backup.log`), or that one outlives the 14 days. Backups made by hand (`cap`, `before-restore`) stay until someone deletes them, so delete them within 14 days too. A change to `backup.sh` reaches the VM only when `setup.sh` runs again. That volume sits on the same disk as the data, so losing the VM loses the backups too; a copy off the VM (Cloud Storage) waits until Meng has many users. Restore follows design.md, section 1, with the container names `meng` and the volume `meng-data`. Stop the stack with `sudo systemctl stop meng` first.

## Keys held at Meng

Anyone signed in may keep an Anthropic key at Meng (design.md, "Keys held at Meng"). The server offers it only when `MENG_KMS_KEY` in [`compose.yaml`](compose.yaml) names a Cloud KMS key, which encrypts each key before it reaches the database. The KMS key never leaves Google, so a copy of the disk or of a backup opens nothing.

Set it up once, from a laptop signed in to gcloud. It costs well under 1 USD a month (one key version and a few thousand calls):

```bash
P=gen-lang-client-0182936557
gcloud services enable cloudkms.googleapis.com --project $P
gcloud kms keyrings create meng --location us-west1 --project $P
gcloud kms keys create held-keys --keyring meng --location us-west1 --purpose encryption --project $P
gcloud kms keys add-iam-policy-binding held-keys --keyring meng --location us-west1 --project $P \
  --member "serviceAccount:meng-server@$P.iam.gserviceaccount.com" --role roles/cloudkms.cryptoKeyEncrypterDecrypter
gcloud compute instances describe meng-server --zone us-west1-a --project $P --format 'value(serviceAccounts[].scopes)'   # must list cloud-platform
```

Then set `MENG_KMS_KEY`, copy `compose.yaml` to `/opt/meng/compose.yaml`, run `setup.sh` again if `backup.sh` changed, and restart `meng`. The log must say `held keys: the KMS key seals and opens`; any other line says what is wrong. The privacy page that covers held keys must already be live. Never destroy a version of the KMS key while keys sealed with it are held: they would open no more. Set no rotation period: a new version is billed and re-encrypts nothing.

Google logs no use of a KMS key unless asked. Turn it on once in the Cloud console: IAM & Admin, Audit Logs, "Cloud Key Management Service (KMS) API", tick "Data Read". Each seal and open then shows in Logs Explorer with the account that asked, and one that is not `meng-server` means someone else reads keys.

The switches, all in `compose.yaml`:

- `MENG_HELD_KEYS`: `open`; `closed` takes no new key and keeps using those it holds; `paused` also uses none of them, and every lookup falls to Meng's quota.
- `MENG_HELD_KEYS_MAX`: how many keys the server holds at most (100).

The commands, on the VM:

```sh
sudo docker exec meng meng held-keys owners      # who keeps a key here: email, last characters, paused by whom. For writing to them after an incident
sudo docker exec meng meng held-keys pause-all   # pauses each key until its owner turns it on again
sudo docker exec meng meng held-keys delete <email>   # deletes the key of one owner
sudo docker exec meng meng groups list           # every group that shares a key: its id, names, the lead's email, how many are in
sudo docker exec meng meng groups pause <id>     # after a report: stops the group and its invite, and keeps its lead from creating another
sudo docker exec meng meng groups resume <id>    # lifts that, also when the lead has deleted the group (`groups list` still shows its id)
```

- **A report about a group** carries its id. The two names are what the lead typed, and Meng checks neither: a lead may pose as a teacher or a school. When the report says so, or a name looks like it, pause the group first, then write to the lead's email from `groups list`.
- **`held-keys delete` does not keep its owner out**: they can send a key again. To stop someone who leads a group, pause the group.
- **After a restore**, pause again each group paused since the backup, and run `pause-all` before the server starts. A backup brings back keys their owners deleted or paused since it was taken, and only the owner knows whether a key may still be used. Each owner sees why on the page of the key and turns it on again, or deletes it.
- **When the server may have been broken into**, set `paused`, disable the KMS key (`gcloud kms keys versions disable`), then write to the owners by hand and ask them to delete the key in the Claude Console. Pausing at Meng does not take back a key someone has read; the spend limit they set at Anthropic is what bounds the loss.

## Turn on the lookup cap

`MENG_LOOKUPS_KEPT` in [`compose.yaml`](compose.yaml) is 0, which keeps every lookup. The planned value is 200 (Đông, 17/12/2026: about 100 users in the first months). Once it is set to N, each account's next lookup erases every lookup past its N newest (up to 500 a write), on the server and, at their next sync, on every device. That cannot be undone except by a restore, so:

1. Announce the date to users, and tell them they can export their data from the Data page first. A guest whose device holds more than N lookups is asked before signing in, and offered an export, by any extension that reads `lookupsKept` from `/v1/config`; an older extension does not ask and keeps the N newest.
2. Take a backup: `sudo /opt/meng/backup.sh cap` (its own kind, so later deploys do not push it out).
3. Set N in `compose.yaml`, copy it to `/opt/meng/compose.yaml`, and restart the `meng` service.

Raising N later is a one-line change; it does not bring back what was erased.

## Count active people

```sh
sudo docker exec meng meng stats   # people seen per UTC day (30), ISO week (12) and month (12), users and guests apart
```

- `seen` is anyone whose extension or webapp made a signed call, which a signed-in extension does every 30 minutes while Chrome is open. `lookup` is who made a lookup that went through. Only the numbers are kept.
- A guest is a guest token, that is one install of the extension: reinstalling makes a new guest. A guest on their own key is counted only when the extension reports usage ("Send anonymous usage numbers", on by default), and on the day the report arrives, which can be later than the lookup.
- Each server run counts afresh, so a person active before and after a deploy counts twice. `runs` says how many runs a period spans: above 1, `seen` and `lookup` are upper bounds. `ledger_users` (signed-in users who looked up) and `ledger_guests` (guests on Meng's quota) come from the ledger and stay exact.
- Someone who was a guest and then signed in within a period is in both columns, so do not add them up.
- Days start at 00:00 UTC, which is 07:00 in Vietnam.

## Read the reports

Reports from "Báo lỗi hoặc góp ý" stay in the database, at most 90 days. Read them on the VM:

```sh
sudo docker exec meng meng reports                        # the newest 100: code, time, kind, guest or user, reply address, images, message
sudo docker exec meng meng reports M-7K2Q9A               # one report in full, with every attached detail
sudo docker exec meng meng reports M-7K2Q9A /tmp/reports  # also writes its images as M-7K2Q9A-1.png, ... inside the container
sudo docker cp meng:/tmp/reports ./reports                # copies them out to the VM
```

From the laptop, `gcloud compute scp --recurse <vm>:reports . --zone <zone>` brings them home. Delete the copies once the bug is fixed: a screenshot can show anything the user had on screen. Reply from the address in `reply_to`, and quote the code.

## Extension

A build with no flag targets this instance and pins the unpacked id with `extension-key.pub`, so it can sign in. Load `apps/extension/dist` unpacked. The store upload is `--store`, which the "Release extension" workflow builds and uploads, see [STORE.md](../../apps/extension/STORE.md):

```bash
bun apps/extension/build.ts
```

## Check the live instance as a user

Google refuses to sign in a browser that a tool controls, including Chrome started with a debugging port. So the Google step happens once in a plain Chrome on a dedicated profile, and agent-browser attaches later to that profile, whose Meng session cookie lasts 180 days of inactivity:

```bash
# once: sign in with Google, and load the extension built above from chrome://extensions
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$HOME/.meng-test/chrome" https://meng-app.nguyenhuydong.com
# each check: quit that Chrome, start it again with a debugging port, and attach
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --user-data-dir="$HOME/.meng-test/chrome" https://meng-app.nguyenhuydong.com
agent-browser --cdp 9222 snapshot -i
```

Close that Chrome after the check: while the port is open, any local process can drive it. To check a code change before it ships, use the `verify-meng-web` lanes instead, which sign in through a fake Google.
