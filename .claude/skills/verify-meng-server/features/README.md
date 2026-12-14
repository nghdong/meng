# Meng server verification map

This folder is the maintained source for verifying what a client of the Meng server sees over HTTP. Read this index, then use the matching feature file as the recipe.

## Baseline preconditions

- A run launched with `bin/launch.sh <port>` on a port no other run owns, so the data folder is empty.
- `bin/doctor.sh <port>` prints `doctor: ok`.
- `MENG_EVIDENCE` names the evidence folder. Default `/tmp/meng-evidence/verify-meng-server`.
- Never drive an instance that this verification run did not launch.

## Driving conventions

- `BASE=http://127.0.0.1:<port>`. Every action is one `curl` or one helper from `bin/`.
- Rate limits are per process and per clock minute or hour. A recipe that counts a bucket starts on a fresh launch, or waits for the window to end.
- A fresh guest token costs a `guest_grant` request: 5 an hour per address. Reuse a token across steps.
- Treat every command as literal.

## Proof and skip reporting

- Record each step with `bin/record.sh "$MENG_EVIDENCE/<file>" <command>`.
- A lookup proof has the SSE transcript and the ledger row read afterwards with `bin/ledger.sh`.
- A claim about provider calls cites the `fake-provider call` lines of `server.log`.
- Report a path you could not reach with the command tried and the precondition that failed. Do not report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on the behavior a client sees. Then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with curl`, `Gotchas`.

## Features

- [Guest token](./guest-token.md): a guest token from `POST /oauth/token`, and what it may reach.
- [Quota lookup stream](./quota-lookup.md): `POST /v1/lookups` as SSE, the refused gate, and a guest who hangs up.
- [Guest usage reports](./guest-usage.md): `POST /v1/usage` adds a batch into the day counter, writes no ledger row, and refuses a bad batch.
- [Oversize body](./oversize-body.md): a body over 1 MiB, a batch over `BATCH`, a field over `LIMITS`, and an undeclared field.
- [Rate-limit bucket](./rate-limit.md): each bucket refuses one past its cap, and the address rules.
- [Sign-in through the fake Google](./sign-in.md): PKCE sign-in, refresh, revoke, token kinds, account deletion, and the webapp's cookie session.
- [Container and ops commands](./container-ops.md): the image as PID 1, `meng backup`, `meng usage`, restore, and the SIGTERM drain under `docker stop`.
