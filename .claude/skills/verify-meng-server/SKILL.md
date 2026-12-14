---
name: verify-meng-server
description: Drive the Meng server (apps/server) over HTTP with curl the way the extension does, on a throwaway lane server with a fake AI provider and a fake Google, or as the built image under Docker, and capture proof. Use to verify a server change live, to run the HTTP lanes or the container lanes (backup, usage, restore, SIGTERM drain, one file after stop), or whenever a claim about /v1, /oauth or the ops commands needs evidence beyond unit tests.
---

# Verify the Meng server

The surface is HTTP: the `/v1` and `/oauth` routes in `docs/design/api.md`, plus `GET /healthz`.
The lane server `tests/server/serve.ts` runs the real `createApp` and the real SQLite store. Only the AI provider and Google are fakes.
It never calls Anthropic or Google. Never point a run at a real `ANTHROPIC_API_KEY`.

All helpers live in `.claude/skills/verify-meng-server/bin/`. Paths below are from the repo root. Each run owns one port; two runs on two ports do not share anything.

## Launch

```sh
.claude/skills/verify-meng-server/bin/launch.sh 18787
```

- It refuses a port that a run already owns or that another process holds.
- It starts `bun tests/server/serve.ts --port 18787 --dir /tmp/meng-verify/18787/data` in the background, so the SQLite file starts empty and migrations run on open.
- It returns once `GET /healthz` answers `200` and prints the run folder `/tmp/meng-verify/18787` (`server.pid`, `server.log`, `data/`).
- The server prints `meng data <sqlite file>` and then `meng listening on 127.0.0.1:<port>` and `meng webapp at <publicUrl>`. Each fake provider call logs `fake-provider call <n> model=<model> effort=<effort> contract=<word|passage>`, and `fake-provider call <n> aborted` when its signal fires.
- `--delay-ms <ms>` spaces the fake provider's chunks. Use it to hang up mid-stream.
- Server env vars pass through to `parseConfig`. The lane fills required ones with test values (hops `0`, a project key `fake-key`, `MENG_PROJECT_UNITS_PER_MONTH=100000`, guest lifetime `10` units). Set a variable to the empty string to unset it, for example `MENG_TRUSTED_PROXY_HOPS= launch.sh 18788`. A refused config makes launch exit `1` and print the server log, whose last line names the variable.

## Doctor

```sh
.claude/skills/verify-meng-server/bin/doctor.sh 18787
```

Read-only. It checks that the pid in `server.pid` is alive, that this pid holds the listening socket on the port, and that `GET /v1/config` answers `200` with `api.version` 1. It prints `doctor: ok pid=… port=… db=… project=… quota=…`.
Run it before the first drive and after any failed drive. Doctor's `GET /v1/config` costs one request in the `anonymous` bucket (60 a minute per address).

## Drive

The base URL is `http://127.0.0.1:<port>`. Every request is plain `curl`. The helpers wrap the common steps.

- `bin/guest.sh <port> [curl args]` prints a guest token. It costs one `guest_grant` request (5 an hour per address).
- `bin/body.sh [text] [id]` prints a valid `POST /v1/lookups` body with a fresh UUIDv7 id. One word is a word lookup; several words make a passage.
- `bin/lookup.sh <port> <token> [body file]` streams the lookup and prints each `event:` and `data:` line, then `http <status>`. The body comes from stdin without a file. `LOOKUP_CURL='--max-time 1'` hangs up mid-stream.
- `bin/sign-in.sh <port> <subject>` signs in through the fake Google with PKCE and prints the `TokenResponse`: `access_token`, the grant secret in `refresh_token`, `user`, `grant`. The subject is the Google identity, so the same subject is the same account.
- `bin/ledger.sh <port> [lookup id]` reads the ledger with `sqlite3 -readonly`.
- Refresh: `curl -s -X POST $BASE/oauth/token -H 'content-type: application/json' -d '{"grant_type":"refresh_token","refresh_token":"<secret>"}'`.
- Revoke: `curl -s -X POST $BASE/oauth/revoke -H "authorization: Bearer <access token>"` answers `204`.
- Errors are JSON `{"error":{"code":…,"message":…}}` with the HTTP status of `ERRORS` in `packages/domain/src/model.ts`. A `429` carries `retryAt`.

The feature recipes are in [features/README.md](features/README.md). Read the index, then the feature file.

The image and the ops commands have their own launch, doctor and cleanup: `bin/container-build.sh`, `bin/container-launch.sh`, `bin/container-doctor.sh`, `bin/container-file.sh` and `bin/container-cleanup.sh`. Their recipe is [features/container-ops.md](features/container-ops.md). They need `docker`; they build locally and never push.

## Evidence

- Evidence goes in `$MENG_EVIDENCE`, default `/tmp/meng-evidence/verify-meng-server/`. A lane writes its named file there, for example `$MENG_EVIDENCE/l2-no-prompt.txt`.
- Record every step with `bin/record.sh <file> <command> [args]`. It appends the command line, the output and the exit code, and prints the output.
- Prove the user path: real routes with real tokens, never a test-only endpoint. The fakes stand in only where the server already has a boundary (`ProviderAdapter`, `IdentityProvider`).
- Capture the action and the state after it. For a lookup, the SSE transcript and the ledger row from `bin/ledger.sh`. For a provider claim, the `fake-provider call` lines in `server.log`.
- Cleanup copies `server.log` to `$MENG_EVIDENCE/server-<port>.log`.

## Cleanup

```sh
.claude/skills/verify-meng-server/bin/cleanup.sh 18787
```

It sends SIGTERM to the pid in `server.pid` only, waits up to 10 s for the drain, then SIGKILL. It copies the log into the evidence folder and deletes `/tmp/meng-verify/<port>`. It never deletes `$MENG_EVIDENCE`. Run it after every failed attempt too. Never kill by process name.

## Helpers

| Script | Use |
|---|---|
| `bin/launch.sh <port> [--delay-ms <ms>]` | start a run, wait for `/healthz` |
| `bin/doctor.sh <port>` | is this instance ours and answering |
| `bin/guest.sh <port> [curl args]` | print a guest token |
| `bin/body.sh [text] [id]` | print a lookup body |
| `bin/lookup.sh <port> <token> [body file]` | stream a lookup |
| `bin/sign-in.sh <port> <subject>` | sign in through the fake Google |
| `bin/ledger.sh <port> [lookup id]` | read ledger rows |
| `bin/record.sh <file> <command> [args]` | append a command and its output to evidence |
| `bin/cleanup.sh <port>` | stop the run, keep the evidence |
| `bin/container-build.sh [tag]` | build the image from the repo's Dockerfile |
| `bin/container-launch.sh <name> <port> [--delay-ms <ms>] [--keep-data] [--tag <tag>]` | run the image beside a fake Anthropic container, wait for `/healthz` |
| `bin/container-doctor.sh <name> <port>` | is the container ours, is PID 1 `meng serve`, is it answering |
| `bin/container-file.sh <volume> <path> <host file>` | copy a file out of a volume |
| `bin/container-cleanup.sh <name> \| --all [--images]` | remove the containers, networks and volumes with the prefix, keep their logs |

They need `bun`, `curl`, `jq`, `openssl`, `lsof` and `sqlite3` on `PATH`.
