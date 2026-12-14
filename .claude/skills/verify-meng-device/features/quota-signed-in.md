# Look up signed in on the quota, and pull the replica

A signed-in device with no key looks up on the quota (flow A). It opens a draft labelled with the account, sends `POST /v1/lookups` with an access token to the origin of its session, and shows each streamed section.
On `answered` with a saved lookup it runs `drafts.finish` and then `replica.adopt`, two transactions. The adopt drops the draft, so `settled` comes from the replica (`at=server`) and `--dump` shows no draft.
On `reused` and `replayed`, one `drafts.settle` drops the draft and copies the entities. Step 1 of `sync` pulls `GET /v1/sync` page by page into `replica.adopt` and ends in `replica.compare`.

## Sub-features

- The access token comes from the sign-in, or from exchanging the grant's secret. A `401` from Meng drops the token, exchanges the secret once, and resends once.
- A crash between `drafts.finish` and `replica.adopt` leaves the full draft. The next pull brings the lookup and drops the draft.
- A session that changed between the two transactions makes `adopt` refuse. The draft keeps its full answer.
- A place another device of the same account already looked up comes back `replayed`. The server makes no AI call, the draft goes, and `settled` shows the older lookup.
- A stream the device loses (cut mid-way, or a proxy `504` before it opens) leaves the draft `open`. The server still finishes and saves. The next pull brings the lookup and drops the draft.
- `quota_exhausted` and `project_quota_off` come back as saved lookups with no answer, and the replica holds them.
- `replica.adopt` moves the family fingerprint in `meta` key `replica`. It always equals the sum of `entityStamp(refOf(entity), revOf(entity))` over the replica rows (`replicaFingerprint` in `tests/device/steps.ts`).

## How to get to it (user POV)

- Sign in, turn "Use my own key" off in Options, and select a word. The sections stream, and the mark shows as saved with no wait for a sync.

## Driving it with drive.ts

Preconditions:

- Doctor ok.
- Every lane is `bin/drive.sh "$MENG_EVIDENCE/<file>" quota-signed-in [flags]`. `bin/quota-signed-in.sh` runs lanes 2 to 10 and prints one `pass` or `FAIL` line per lane.

Each lane prints these lines in this order:

- `signIn as alice: signed_in`.
- The `lookup` and event lines.
- `after the lookup: draft <status=… owner=… result=… answer=held|none aiError=…|none>, replica row <lookup rev=… answer=… aiError=…|none>`.
- `provider calls on the server during these lookups: <n>`. This counts calls to the server's own fake provider, not the device's fake Anthropic.
- `token exchanges with the grant secret during these lookups: <n>; lookup requests [<status> …]`.
- `ledger on the server: <id>=<reserved|completed|aborted|none>; vault holds <n> of them`.
- `sync after the lookups: pulled=… pushed=… reachable=…`, then each lookup's draft and replica row again.
- At the end, after the usual reopened-store lines: `replica fingerprint over <n> rows: stored {…}, recomputed from the rows {…}, equal: yes|NO`.

| Lane | Flags | Pass |
|---|---|---|
| 1 | none, at trunk and head, after `bun run check` and `bun run test` on both | both sides pass them; head shows `settled … at=server`, `vault holds 1 of them` and a `replica row lookup …`; trunk's drive.ts has no `quota-signed-in` and exits `2` |
| 2 | `--crash-after drafts.finish` | `crashed after main:drafts.finish: before any sync, draft status=ready … result=explained answer=held`, then after `sync on a new Meng after the crash`, `draft none, replica row lookup … answer="chạy"` |
| 3 | `--sign-out-between` | `session.beginSignOut on the real store returned user=…`, `settled … at=device draft=ready result=explained`, `replica row none` before and after the sync, `drafts 1` |
| 4 | `--other-device` | `this device has not synced since: replica lookups 0`, `settled <the second device's id> at=server … recalled=replay`, `provider calls on the server during these lookups: 0`, `draft none`, `drafts 0` |
| 5 | `--expire-access` | `token exchanges with the grant secret during these lookups: 1; lookup requests [401 200]`, `settled … at=server result=explained` |
| 6 | `--reply cut` | `settled … at=device draft=open … error=offline`, `ledger on the server: <id>=completed`, then after the sync `draft none, replica row lookup … answer="chạy"` |
| 7 | `--reply proxy-504` | `settled … draft=open … error=offline`, `lookup requests [504]`, `ledger … completed`, then after the sync `draft none, replica row lookup …` |
| 8 | `--personal-units 1 --lookups 2` | the second `settled … at=server result=none … error=quota_exhausted` and `replica row lookup … answer=none aiError=quota_exhausted` |
| 9 | `--no-project-key` | `settled … at=server result=none … error=project_quota_off`, `provider calls on the server during these lookups: 0` |
| 10 | `--adopt 1000 --dump` | `wrote 1000 lookups …; vault lookups now 1000`, `replica lookups 1000` after the first pull, `dump lookups 1001 rows`, `replica fingerprint over … rows: … equal: yes` |

The interleaving proof for flow A is the explorer: `bun tests/device/explore.ts --only='signed-in user'`, `--only='gives up'`, `--only='already holds'`, `--only='signs in'`. Record each with `bin/record.sh`.

## Gotchas

- The server's fake provider answers every word with `chạy`, so a quota lookup's answer does not name its word.
- `--other-device` signs a second device in as the same Google account, on its own factory. It is not this device's replica.
- `--expire-access` rotates the server's signing key. That breaks every access token issued so far, but the grant secret still exchanges.
- `--sign-out-between` calls `beginSignOut` on the real store from a `freeRun` hook, just before `replica.adopt` and right after `drafts.finish`. It is not `Meng.account.signOut` ([sign-out.md](./sign-out.md)), so the final sync pulls nothing and pushes nothing while the session is `leaving`.
- `--reply proxy-504` lets the request reach the server and run to the end, then answers the device with an HTML 504. `--reply html-502` never reaches the server, so no lookup would arrive for the pull.
- `--adopt` writes the lookups straight into the vault with the server's `createVault`. The device copies them only through `GET /v1/sync` and the real `replica.adopt`. `seedReplica` would skip the fingerprint in `meta`.
- `pulled=` counts entities, words included, so one saved lookup pulls 2.
- When the fingerprint differs or the server went back, `replica.compare` returns `again` and the same sync pulls from the start ([restore.md](./restore.md)). A mismatch is a re-pull, not an error: the `restore` lanes print each `replica.compare … -> again`.
