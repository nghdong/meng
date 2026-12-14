# Deploy on Google Cloud with a Cloudflare tunnel

The public instance runs on one free-tier e2-micro VM. Cloudflare terminates TLS and reaches the server through a tunnel that the VM opens outward, so the server publishes no port. Secrets live in Secret Manager and reach the containers through env files on tmpfs (`/run/meng`), so they never touch the disk of the VM. They are still visible to root on the VM and in `docker inspect`.

| Thing | Value |
|---|---|
| GCP project | `gen-lang-client-0182936557` |
| VM | `meng-server`, e2-micro, `us-west1-a`, Debian 13, 30 GB pd-standard |
| VM service account | `meng-server@gen-lang-client-0182936557.iam.gserviceaccount.com`: registry reader, log and metric writer, secret accessor on the `meng-*` secrets only |
| Image | `docker.io/nghdong/meng-server:<git sha>`, public. The older images are in Artifact Registry, `us-west1-docker.pkg.dev/gen-lang-client-0182936557/meng/server`, which keeps the 3 newest |
| Tunnel | `meng`, hostname `meng-app.nguyenhuydong.com` |
| Extension ids | `akgeekfdaeghhjnjcdbfoggoomdbhnkh` from the Chrome Web Store, and `heejibmbojlpipmejnbbhpdfnefehckn` for a build loaded unpacked, fixed by [`extension-key.pub`](extension-key.pub). The private half is the secret `meng-extension-private-key` |

The free tier covers one e2-micro per billing account, in us-west1, us-central1 or us-east1, with up to 30 GB of standard disk. A second e2-micro in the same billing account is billed.

## Secrets

| Secret | Becomes | Note |
|---|---|---|
| `meng-signing-key` | `MENG_SIGNING_KEY` | random, made with `openssl rand -base64 48`. Changing it signs every device out |
| `meng-google-client-id` | `GOOGLE_CLIENT_ID` | Web application client, redirect URI `https://meng-app.nguyenhuydong.com/oauth/idp/google/callback` |
| `meng-google-client-secret` | `GOOGLE_CLIENT_SECRET` | |
| `meng-anthropic-api-key` | `ANTHROPIC_API_KEY` | optional. With no version, the instance serves only BYOK |
| `meng-tunnel-token` | `TUNNEL_TOKEN` of cloudflared | `cloudflared tunnel token meng` |

Add a version without the value passing through a shell history:

```bash
gcloud secrets versions add meng-anthropic-api-key --data-file=- --project gen-lang-client-0182936557   # paste, then Ctrl-D
```

`start.sh` reads the latest version of each secret only when the stack starts, so restart it after a change:

```bash
gcloud compute ssh meng-server --zone us-west1-a --command 'sudo systemctl restart meng'
```

The settings that are not secret (`MENG_PUBLIC_URL`, `MENG_TRUSTED_PROXY_HOPS`, `MENG_EXTENSION_IDS` and the quotas `MENG_PROJECT_UNITS_PER_MONTH`, `MENG_PERSONAL_UNITS_PER_DAY`, `MENG_GUEST_UNITS_LIFETIME`) are in [`compose.yaml`](compose.yaml). A change there needs no new image: copy the file to `/opt/meng/compose.yaml` on the VM and restart `meng`. `MENG_TRUSTED_PROXY_HOPS` is 1 because Cloudflare appends the client address to `X-Forwarded-For` and cloudflared adds no hop of its own.

## Release and deploy

Merging to main deploys nothing. A release is cut by hand from the Actions tab of GitHub:

- **Release server** (`.github/workflows/release-server.yml`): choose patch, minor or major, or type a version. It runs check and test, pushes `docker.io/nghdong/meng-server:<version>` (and `:<commit>`), tags `server-v<version>`, writes a GitHub release that lists the PRs merged since the last one, then deploys. The release stays a pre-release until the VM reports ok.
- **Deploy server** (`.github/workflows/deploy-server.yml`): deploys a version already released, for example to go back to an earlier one.

A deploy writes the request in the metadata of the VM, and [`deployer.sh`](deployer.sh) on the VM (the unit [`meng-deployer.service`](meng-deployer.service)) applies it:

1. Pull the new image while the old server still runs.
2. Back up with [`backup.sh`](backup.sh) to `/backup/pre-<version>-<time>.sqlite`. `meng backup` copies a consistent snapshot of the running database and keeps it only if it passes SQLite's integrity check. A failed backup stops the deploy before anything changes.
3. Write the image to `/var/lib/meng/image`, which [`start.sh`](start.sh) reads, and restart `meng`. systemd stops the stack with SIGTERM, and the server drains within its 40 s grace period.
4. Wait up to 150 s for the container to run the new image and for `ok` from `/healthz` through the tunnel.
5. If the check fails, switch back to the previous image. The old server refuses a file that a newer migration changed (`user_version` above its `MIGRATIONS`), so a rollback never writes to that file.

The VM reports each step in the guest attribute `meng/deploy`, which [`deploy.sh`](deploy.sh) prints in the job log. The job fails unless the VM reports `ok`. The VM needs no new permission: it never writes the metadata, only reads it.

From a laptop, `deploy/gcp/release.sh --deploy` does the same without GitHub: it pushes `:<commit>` and calls `deploy.sh`. `deploy/gcp/deploy.sh <image>` alone deploys an image already pushed.

The image on Docker Hub is public, so it holds no secret: they reach the container only through `/run/meng`. Build in GitHub or on the laptop, not on the VM: the e2-micro has 1 GB of memory.

### When a deploy breaks

If the previous image fails too, most likely because the new one ran a migration, the job fails with `broken` and the name of the backup taken in step 2. The server is down. A restore loses the writes made after that backup, so a person runs it:

```bash
gcloud compute ssh meng-server --zone us-west1-a --project gen-lang-client-0182936557
sudo systemctl stop meng
sudo docker run --rm -u 0 --entrypoint sh -v meng-data:/data -v meng-backup:/backup "$(cat /var/lib/meng/image)" \
  -c 'rm -f /data/* && cp /backup/<backup file> /data/meng.sqlite && chown 1000:1000 /data/meng.sqlite'
sudo systemctl start meng
```

A migration runs once and has no down step, so going back from a release that adds one always means a restore.

### One-time setup for GitHub Actions

Run once by the project owner, from a laptop signed in to gcloud. Everything it creates is free:

1. `deploy/gcp/setup-ci.sh` creates the Workload Identity pool that trusts only `nghdong/meng`, the service account `meng-deployer` (set the metadata of `meng-server` and read its guest attributes, nothing else) and `meng-cws` (no GCP role), and turns on guest attributes on the VM. No key is made: GitHub gets a token for one job at a time.
2. Copy this directory to the VM and run `setup.sh` again (see below), which installs `backup.sh`, `deployer.sh` and `meng-deployer.service`. It restarts `meng`, which takes a few seconds.
3. In GitHub, create the environments `production` and `chrome-web-store`, each limited to the branch `main`, and set the repository variables that `setup-ci.sh` prints, plus `DOCKERHUB_USERNAME`, `CWS_PUBLISHER_ID` (Chrome Web Store dashboard, Account) and the secret `DOCKERHUB_TOKEN` (a Docker Hub access token with read and write on `nghdong/meng-server`).
4. In the Chrome Web Store dashboard, add `meng-cws@gen-lang-client-0182936557.iam.gserviceaccount.com` under Account > Service accounts.

## Set up a new VM

Create the VM with the service account above and the `cloud-platform` scope, set the metadata `meng-image`, then copy this directory and run [`setup.sh`](setup.sh):

```bash
gcloud compute scp deploy/gcp/* meng-server:/tmp/ --zone us-west1-a
gcloud compute ssh meng-server --zone us-west1-a --command 'cd /tmp && sudo sh setup.sh'
```

`setup.sh` adds 1 GB of swap, installs Docker, installs [`meng.service`](meng.service), the deployer and the nightly backup in `/etc/cron.d/meng-backup`, then starts the stack. It is safe to run again.

## Backup and restore

The cron job runs `backup.sh nightly` at 03:17 UTC, and each deploy runs `backup.sh pre-<version>` first. Both write into the `meng-backup` volume, and `backup.sh` keeps the 7 newest files there and deletes the older ones. That volume sits on the same disk as the data, so losing the VM loses the backups too; a copy off the VM (Cloud Storage) waits until Meng has many users. Restore follows design.md, section 1, with the container names `meng` and the volume `meng-data`. Stop the stack with `sudo systemctl stop meng` first.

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
