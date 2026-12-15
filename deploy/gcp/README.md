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

## Release a new image

[`release.sh`](release.sh) runs on the laptop, logged in to Docker Hub and to gcloud. It refuses a working tree with changes, so the image tag is always a commit:

```bash
deploy/gcp/release.sh                              # check, test, push docker.io/nghdong/meng-server:<git sha>, build dist/meng-extension-<sha>.zip
deploy/gcp/release.sh --deploy                     # the same, then deploy
deploy/gcp/release.sh --deploy --release v0.2.0    # also tag v0.2.0 and create a GitHub release with the extension zip
```

With `--deploy` it does these steps in order:

1. `meng backup` to `/backup/pre-<sha>-<time>.sqlite` on the VM, and a gzipped copy in `~/.meng-backups` on the laptop, because the `meng-backup` volume sits on the same disk as the data.
2. Set the metadata `meng-image` and restart `meng`. systemd stops the stack with SIGTERM, and the server drains within its 40 s grace period.
3. Wait up to 150 s for `ok` from `/healthz` through the tunnel.
4. If the check fails, set `meng-image` back to the previous image and restart. The old server refuses a file that a newer migration changed (`user_version` above its `MIGRATIONS`), so a rollback never writes to that file. If the old image fails to start for that reason, the script prints the restore steps for the backup from step 1, and you run them yourself, because a restore loses the writes made after it.

A migration runs once and has no down step, so going back from a release that adds one means a restore.

The image on Docker Hub is public, so it holds no secret: they reach the container only through `/run/meng`. Build on the laptop, not on the VM: the e2-micro has 1 GB of memory. To use Artifact Registry again, set `MENG_IMAGE_REPO=us-west1-docker.pkg.dev/gen-lang-client-0182936557/meng/server`.

## Set up a new VM

Create the VM with the service account above and the `cloud-platform` scope, set the metadata `meng-image`, then copy this directory and run [`setup.sh`](setup.sh):

```bash
gcloud compute scp deploy/gcp/* meng-server:/tmp/ --zone us-west1-a
gcloud compute ssh meng-server --zone us-west1-a --command 'cd /tmp && sudo sh setup.sh'
```

`setup.sh` adds 1 GB of swap, installs Docker, installs [`meng.service`](meng.service) and the nightly backup in `/etc/cron.d/meng-backup`, then starts the stack. It is safe to run again.

## Backup and restore

The cron job runs `meng backup /backup/meng.sqlite` at 03:17 UTC into the `meng-backup` volume, which sits on the same disk as the data. Restore follows design.md, section 1, with the container names `meng` and the volume `meng-data`. Stop the stack with `sudo systemctl stop meng` first.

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

A build with no flag targets this instance and pins the unpacked id with `extension-key.pub`, so it can sign in. Load `apps/extension/dist` unpacked. The store upload is `--store`, see [STORE.md](../../apps/extension/STORE.md):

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
