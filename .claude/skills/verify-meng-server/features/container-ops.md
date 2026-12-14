# Container and ops commands

An operator runs the server as the image built from the repo's `Dockerfile`, with the `docker run` line of design.md section 1. `meng serve` is PID 1, so `docker stop` reaches it as SIGTERM: it refuses new lookups with `503 shutting_down`, waits up to 30 s for running streams, then checkpoints and closes, and the data volume holds only `meng.sqlite`.
`docker exec <container> meng backup <file>` writes a consistent copy while the server runs and prints `meng: backup written to <file>`. `docker exec <container> meng usage [YYYY-MM-DD]` prints `usage on <day> (UTC)`, the header `payer model lookups input output cache_read cache_write cost_usd`, then the day's `Reads.usage` rows, one per payer and model, tab-separated.

## Sub-features

- `backup-live`: a backup taken while lookups are written passes `PRAGMA integrity_check`.
- `backup-twice`: a second backup to the same path replaces the first with a newer, complete file. No `.tmp` stays.
- `backup-killed`: a backup killed with `kill -9` halfway to a new path leaves `<file>.tmp` and `<file>.tmp-journal` and no `<file>`; the next run succeeds and leaves only `<file>`.
- `restore`: replacing the data volume with a backup gives a server with exactly the backup's rows. A row the backup caught `reserved`, mid-stream, is closed `aborted` at start.
- `stop-drain`: SIGTERM during a 20 s stream lets it finish (`event: done`, ledger row `completed`); a new lookup meanwhile gets `503 shutting_down`; exit code 0.
- `stop-one-file`: after `docker stop`, the data volume lists only `meng.sqlite`.
- `stop-cap`: SIGTERM during a 40 s stream exits about 31 s later (30 s drain, 1 s grace). The row stays `reserved`; the next start logs `closed 1 reserved ledger rows left by the last run` and the row is `aborted`.
- `newer-file`: a data file whose `user_version` is above `MIGRATIONS.length` makes the container exit 1 with `run a newer server on this file`.
- `usage`: after guest reports through `POST /v1/usage`, `meng usage` prints a `byok` row per model with their count and cost `-`; a model the server has no price for shows as `other`. A guest lookup the server paid shows as `anonymous_pool` with its cost.

## How to get to it (user POV)

- The operator builds the image, runs it with two volumes (`/data`, `/backup`), and later runs `docker exec`, `docker stop`, or swaps the data volume to restore.

## Driving it with docker and curl

Preconditions: Docker running, `sqlite3` and `jq` on the host. Set `MENG_CT_PREFIX` (default `meng-verify`) so cleanup finds what you made, and `MENG_EVIDENCE`.

- **Build.** `bin/container-build.sh head` prints `$MENG_CT_PREFIX-server:head`. Build only; never push or log in.
- **Launch.** `bin/container-launch.sh <name> <port> [--delay-ms <ms>] [--keep-data] [--tag <tag>]`. `--tag` runs `$P-server:<tag>` instead of `head`. It starts the fake Anthropic container `$P-<name>-fake` (`tests/fakes/anthropic.ts` on `oven/bun:1.4.4-slim`, repo `tests/fakes` mounted read-only) and the server `$P-<name>` on `127.0.0.1:<port>` with `--stop-timeout 40`, volumes `$P-<name>-data` and `$P-<name>-backup`, `ANTHROPIC_BASE_URL=http://fake:8080` and `MENG_TRUSTED_PROXY_HOPS=1`. A word stream lasts about 4 x `--delay-ms`, a passage about 2 x. It returns once `/healthz` answers `200`, or prints the container log and exits 1.
- **Doctor.** `bin/container-doctor.sh <name> <port>` prints `doctor: ok ... pid1='bun --no-env-file /usr/local/bin/meng serve '`. Run it before the first drive and after a failed one.
- **Guests.** Hops is 1, so each guest needs its own `x-forwarded-for` (5 guest grants an hour per address, 20 lookups a minute per guest): `curl -s -X POST $BASE/oauth/token -H 'content-type: application/json' -H 'x-forwarded-for: 198.51.100.6' -d '{"grant_type":"urn:meng:grant:guest"}' | jq -r .access_token`. Send lookups with the same header, a body from `bin/body.sh`.
- **Backup.** `docker exec $P-<name> meng backup /backup/meng.sqlite`. Copy it out with `bin/container-file.sh $P-<name>-backup meng.sqlite /tmp/x.sqlite`, then `sqlite3 -readonly /tmp/x.sqlite 'PRAGMA integrity_check'` prints `ok`.
- **Big data file.** A container cannot sign in, so pad a copy on the host. Copy `meng.sqlite` out of a stopped lane with `bin/container-file.sh`, then `sqlite3 /tmp/x/big.sqlite "CREATE TABLE maint_pad(x BLOB); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<300) INSERT INTO maint_pad SELECT randomblob(1048576) FROM n; PRAGMA wal_checkpoint(TRUNCATE);"` and delete its `-wal` and `-shm`. Create `$P-<name>-data`, copy the file in with `docker run --rm -u bun -v $P-<name>-data:/data -v /tmp/x:/seed:ro --entrypoint cp $P-server:head /seed/big.sqlite /data/meng.sqlite`, and launch with `--keep-data`. That gives a 300 MiB file.
- **Kill a backup.** On the big data file, `docker exec -d $P-<name> meng backup /backup/b.sqlite`, wait with `until docker exec $P-<name> test -e /backup/b.sqlite.tmp; do sleep 0.1; done`, then `docker exec $P-<name> sh -c 'for p in /proc/[0-9]*; do c=$(tr "\0" " " <$p/cmdline); case $c in "bun --no-env-file /usr/local/bin/meng backup"*) kill -9 ${p#/proc/};; esac; done'`.
- **Restore.** `docker stop $P-<name>`, `docker rm -f $P-<name> $P-<name>-fake` (the fake still runs), `docker volume rm $P-<name>-data`, `docker volume create $P-<name>-data`, copy the backup in as the image's user: `docker run --rm -u bun -v $P-<name>-data:/data -v $P-<name>-backup:/backup:ro --entrypoint cp $P-server:head /backup/meng.sqlite /data/meng.sqlite`, then `bin/container-launch.sh <name> <port> --keep-data`.
- **Stop.** `docker stop $P-<name>` and time it. Read `docker inspect -f '{{.State.ExitCode}}'`, `docker logs -t` (`meng stopping: waiting for running lookups`, then `meng stopped`), and `docker run --rm -v $P-<name>-data:/data:ro oven/bun:1.4.4-slim ls -la /data`.
- **Ledger after a stop.** Copy `meng.sqlite` out of the data volume and read it with `sqlite3 'file:/tmp/x.sqlite?immutable=1' 'SELECT lookup_id, outcome, units FROM ledger'`. The data file is in WAL mode, so plain `-readonly` cannot open a copy without its `-shm`.
- **Usage.** `docker exec $P-<name> meng usage`.
- **Cleanup.** `bin/container-cleanup.sh <name>` or `bin/container-cleanup.sh --all --images`. It saves each container log to `$MENG_EVIDENCE/<container>.log`, then removes containers, networks and volumes with the prefix.

## Gotchas

- `docker stop` without `--stop-timeout 40` kills after Docker's default 10 s; a longer stream is cut and the `-wal` file stays. `container-launch.sh` always passes the flag.
- `run` wires the real Google, so a container cannot sign anyone in. Lanes that need an account seed the data file on the host and use `--keep-data`.
- A backup is in rollback-journal mode, so `sqlite3 -readonly` opens it; the live data file is not.
- `meng usage` groups by payer and model (`Reads.usage`), not by provider. Guest reports show as payer `byok`.
- A data file copied in as root is not writable by the image's `bun` user; copy it with `-u bun`.
