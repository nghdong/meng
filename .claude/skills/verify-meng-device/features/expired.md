# Keep working when the grant expires

The server answers `session_expired` when the device exchanges its grant secret for an access token and the server no longer holds that grant (revoked, or lost in a restore). The device then runs `session.expire(user, grant)`, which marks the session `expired` only while it still uses that grant, and `secrets.clearGrant(grant)`. No other row changes: drafts keep the account's name, the change queue waits, the replica still draws marks.
On an `expired` session, BYOK lookups still run and settle as waiting drafts, quota lookups fail with `session_expired` without calling the server, and sync sends nothing. Signing in again as the same account on the same origin clears `expired` (case two of `session.signIn`) and everything waiting goes out. Another account is refused until the first signs out. Flows.md, "Phiên đăng nhập hết hạn".

## Sub-features

- `session_expired` on the exchange marks the session `expired` and changes no other row of any store.
- Marks, BYOK lookups, and a quota lookup that never reaches the server.
- Sign in again as the same account; another account is refused until the first signs out.
- A wake with a session and no secret marks `expired` (start-up table, row three).
- A late `session_expired` for an old grant, after a new sign-in, touches neither the new secret nor the session.
- A restore to a backup older than the grant: `expired`, nothing deleted, every row back after the same account signs in.
- Sign-out on an `expired` session with a pending draft asks `keep` or `discard`.

## How to get to it (user POV)

- Sign in, then revoke the extension's grant from the web app's devices page (or wait for the operator to restore the server), then come back to the extension.
- Keep looking things up with your own key; try a lookup on the quota.
- Sign in again, or sign out.

## Driving it with drive.ts

Preconditions:

- Doctor ok.
- `MENG_EVIDENCE` set to the evidence folder, for example `/tmp/meng-evidence/discard-expired`. The lane files go in its `expired/` subfolder, since the lanes of [discard.md](./discard.md) use the same `l1` to `l10` names.

Every run of `expired` signs in X (`--as`, default `alice`), makes one BYOK lookup that its push saves (vault and replica), one lookup whose `POST /v1/drafts` does not leave (an unsent draft), and, except with `--sign-out-pending`, hides the saved lookup while `POST /v1/changes` does not leave (one queued change).
Then device A sleeps: its `Meng` is dropped, so no access token stays in memory. The server revokes X's grant (`tx.accounts.revokeGrant`), and a new `Meng` over the same IndexedDB and secrets wakes, as a service worker does, and syncs. Its exchange prints `token exchange with the grant secret -> 401 session_expired` (status and code only, never the body), and `device A after the wake session.expire("X(alice)", "<grant>") -> undefined`.
`device dump before the wake -> after it, store by store:` then prints one line per store: `<store>: <n> -> <n> rows, unchanged|CHANGED`, and `session: 1 -> 1 rows, expired false -> true, every other field unchanged|CHANGED`. Every later step runs on the woken `Meng`.
State blocks (`session …`, `replica rows …`, `drafts by owner: …`, `changes …`, `secrets …`) follow each step, as in `sign-out`. Each command ends with one `ok|FAIL <pass condition>` line per check, and exits `1` on `FAIL`.

| Lane | Command | Passing output |
|---|---|---|
| You see | `bin/drive.sh "$MENG_EVIDENCE/expired/you-see.txt" expired` | `token exchange with the grant secret -> 401 session_expired`; a BYOK lookup `settled … at=device draft=ready result=explained`, `POST /v1/drafts sent 0`; a quota lookup `settled … error=session_expired`, `during the quota lookup: requests that left the device for meng: none; the server's request log: none; provider calls on the server 0`; `ok expired: the exchange answers session_expired, then …` |
| 1 (head half) | `… expired/l1-regression.txt" expired` | every store `unchanged` and `session: 1 -> 1 rows, expired false -> true, every other field unchanged`; `ok lane 1: the session carries expired after the exchange (session_expired) …, every other row unchanged: yes` |
| 2 | `… expired/l2-marks.txt" expired --marks` | `pageMarks before the grant ended: 2 […]; after: 2 […]`; `ok lane 2: every mark still shows …` |
| 3 | `… expired/l3-byok.txt" expired --byok-draft` | `after the BYOK lookup: draft status=ready owner=<X> …; POST /v1/drafts sent 0`; `ok lane 3: …` |
| 4 | `… expired/l4-quota.txt" expired --quota-refused` | `error=session_expired`, the server's request log `none`; `ok lane 4: …` |
| 5 | `… expired/l5-same-account.txt" expired --same-account` | `X again signIn as alice: signed_in`, `device A session.signIn("X(alice)", …) -> true`, `server: <saved> lookup … hidden=true; <pending> lookup …; device drafts [] changes [] local []`, `ok device A: replica equals vault …`; `ok lane 5: …` |
| 6 | `… expired/l6-other-account.txt" expired --other-account` | `Y signIn as bob: refused`, `device data unchanged by Y's sign-in: yes`, `X: signOut returned leftovers drafts=1 changes=1`, `X again: signOut returned signed_out`, `Y after X signed out signIn as bob: signed_in`; `ok lane 6: …` |
| 7 | `… expired/l7-boot-no-secret.txt" expired --no-secret` | `session.recover(null) -> {"dropSecret":false}` on the wake, the dump lines as in lane 1; `ok lane 7: … pending().session expired` |
| 8 | `… expired/l8-late-answer.txt" expired --late-answer` | `held: POST /oauth/token answered 401 …`, a quota lookup's own exchange `-> 401 session_expired` and `expired=true`, `session.signIn("X(alice)", …, "<new grant>") -> true`, `released: …`, a second `-> 401 session_expired` and `session.expire("X(alice)", "<old grant>")`, then `the held sync returned pulled=0 pushed=0 reachable=true`; `ok lane 8: a late session_expired for the old grant leaves the new grant's secret (secrets grant the new grant) and the session unmarked (session grant the new grant expired=false)` |
| 9 | `… expired/l9-restore.txt" expired --old-backup` | `server: restored to the backup taken before X's grant …`, the dump lines as in lane 1, `X again signIn as alice: signed_in`, `ok device A: replica equals vault …`; `ok lane 9: …` |
| 10 | `… expired/l10-sign-out.txt" expired --sign-out-pending` | `X: signOut returned leftovers drafts=1 changes=0`, `device data unchanged by the first signOut: yes`, then `X again: signOut returned signed_out`; `ok lane 10: …` |

`bin/expired.sh [evidence folder]` runs the eleven commands above, each into its own file under `<folder>/expired/`, and prints one `pass` or `FAIL` line per lane. Lane 1's `bun run check`, `bun run test` and its trunk side run by hand. Trunk's drive.ts has no `expired` and exits `2` with its usage; record that.

Flags of `expired` only (other scenarios refuse them), at most one per run: `--marks`, `--byok-draft`, `--quota-refused`, `--same-account`, `--other-account`, `--no-secret`, `--late-answer`, `--old-backup`, `--sign-out-pending`. `--then keep|discard|none` (default `keep`) is the second `signOut` call of lanes 6 and 10, and `--then-sign-in <name>` (default `bob`) is Y in lane 6.

## Gotchas

- Drive the wake, never only the instance that signed in. That instance keeps the access token its sign-in received, and the server checks the grant when the secret is exchanged (`POST /oauth/token`), so that instance may never exchange and never see `session_expired`. A real service worker wakes with no token in memory: a fresh `createMeng` on the same factory and secrets is that path.
- "Zero server requests" comes from two logs: drive.ts's fetch wrapper (`requests that left the device for meng`) and the in-process server's own request log (`server.requests`). The error code alone proves nothing.
- `--late-answer` needs two exchanges of the old grant. `session.signIn` only resumes an `expired` session, so the new sign-in can only happen after a second, unheld exchange (a quota lookup) has marked it. The new sign-in's own sync queues behind the held one, so the drive waits for the session row to carry the new grant, not for `signIn` to return, before it releases the held answer.
- `--old-backup` signs in device B first, then takes the backup, so the account exists in it and X signs in again as the same user. A backup older than the account would give a new user id, and `session.signIn` would refuse it as another account.
- `--no-secret` revokes nothing: it empties the fake `chrome.storage.local` record (`auth.held.grant = null`) before the wake, so `session.recover` meets a session with no secret.
