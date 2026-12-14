# Sign out, and recover a cut sign-out at start-up

The user presses "Sign out". `Meng.account.signOut({ leftover? })` runs the four steps of flows.md, "Sign-out".
Step 1 is `session.beginSignOut`, which sets `leaving`. From then on a new lookup is a guest lookup.
Step 2 sends the account's `ready` drafts and the change queue once, with no pull.
Step 3 is `session.endSignOut`, one transaction. With drafts or changes left and no choice, it clears `leaving`, gives the account every guest draft born since step 1, and returns `{ status: 'leftovers', drafts, changes }`, so the device stays signed in and the UI asks. With `keep` the account's drafts and local entries become guest data; with `discard` they go. Either way the change queue, the replica and the session go. With nothing left and no choice it acts as `discard`.
Step 4 revokes the grant (`POST /oauth/revoke`) and clears it from the secrets record, but only while that record still holds the grant that left. Then it deletes the guest token.
On every wake, `createMeng` runs `session.recover` as the first operation after the store opens, with the user, origin and grant of the stored secret: the five rows of flows.md, "Start-up".

## Sub-features

- A stop with no choice deletes nothing and keeps the device signed in.
- `keep` and `discard`, and what each leaves: guest drafts, local entries, no replica, no session, no secret.
- A lookup that starts during a sign-out: a guest draft that survives `discard`, and returns to the account when sign-out stops to ask.
- Two accounts on one device: X's kept drafts reach Y; a late pull answer or a hung sync of X writes nothing under Y and sends nothing with Y's token; X's step 4 leaves Y's secret alone.
- Start-up: a cut sign-out (`leaving`) is undone; a secret of another account marks the session `expired`, deletes nothing, and the client clears that secret.
- A revoke that fails on the network still clears the secret.

## How to get to it (user POV)

- Sign in, look something up, then press "Sign out". With unsent lookups, the UI asks keep or discard.
- Sign out, then sign in with another Google account on the same browser.
- Close the browser in the middle of a sign-out, then open it again.

## Driving it with drive.ts

Preconditions:

- Doctor ok.
- `MENG_EVIDENCE` set to the lane folder, for example `/tmp/meng-evidence/sign-out`.

Every run of `sign-out` signs in X (`--as`, default `alice`) with BYOK on, makes one lookup that the push right after it saves (one vault lookup, one replica row), then makes `--pending <n>` lookups while `POST /v1/drafts` never leaves the device (fakes `offline`), so they stay `ready`.
It prints `before sign-out:` with five lines: `session …`, `replica rows lookups <n>, words <n>, dictionary <n>, ignore <n>; meta keys […]`, `drafts by owner: X(alice) <n> [<statuses>]; guest <n> […]`, `changes <n>, local <n>, usage <n>`, `secrets origin=… grant=<id> user=<X(alice)|Y(bob)> secret=held guest token=none|held`. The secret value is never printed. The same block follows every step.
`device A session.beginSignOut() -> …`, `session.endSignOut(…) -> …`, `session.recover(…) -> …` and `replica.adopt user=… rows=<n> (a lookup answer|a pulled page) -> true|false` lines show each store step with the account the caller passed and what it returned.
Each command ends, after the usual reopened-store and request lines, with one `ok|FAIL <pass condition>` line, and exits `1` on `FAIL`.

| Lane | Command | Passing output |
|---|---|---|
| You see | `bin/drive.sh "$MENG_EVIDENCE/you-see.txt" sign-out --pending 2` | `X: signOut returned leftovers drafts=2 changes=0`, then `X again: signOut({ leftover: 'keep' })` and `signed_out`, `drafts by owner: guest 2 [ready ready]`, `replica rows lookups 0, words 0, …`, `session none`; last line `ok sign-out --pending 2: the first signOut stops (leftovers drafts=2 changes=0) and deletes nothing (device data unchanged: yes); then keep: signed_out, guest drafts 2 (expected 2), …` |
| 1 (head half) | `bin/drive.sh "$MENG_EVIDENCE/l1-regression.txt" sign-out` | `X: signOut returned signed_out`, `revoke requests 1 [204]`; `ok lane 1: signed out with nothing pending: signed_out, guest drafts 0 (expected 0), local entries 1 -> 0 (expected 0), session none, replica rows 0, drafts of X(alice) 0, changes 0, grant none, guest token none, X's grant on the server revoked` |
| 2 | `bin/drive.sh "$MENG_EVIDENCE/l2-stop.txt" sign-out --open-draft --then none` | `lookup … streams; its draft: X(alice) status=open`, `signOut returned leftovers drafts=1 changes=0`, `device data unchanged by the signOut: yes; secrets unchanged: yes`; `ok lane 2: …` |
| 3 | `bin/drive.sh "$MENG_EVIDENCE/l3-discard.txt" sign-out --pending 1 --late-lookup --then discard` | `X: signOut returned leftovers drafts=2 changes=0` (the late draft is counted), `late lookup <a> after the first signOut stopped: X(alice) status=ready`, then `after beginSignOut, before endSignOut: the account lookup's dictionary entry landed; its draft X(alice) status=ready` for the account lookup started before the second call, then `late lookup <b> (started during the second call): guest status=ready; the first late lookup <a>: none; X's pending drafts left 0`, and `local entries after the discard call: dictionary <b's word>, ignore late.example` (the guest's entry and rule stay, the account lookup's entry goes with its draft); `ok lane 3: …` |
| 4 | `bin/drive.sh "$MENG_EVIDENCE/l4-keep.txt" sign-out --pending 2 --then keep --then-sign-in bob` | `Y signIn as bob: signed_in`, `Y vault lookups [<the two kept ids>]`, `ok device A as Y: replica equals vault …`; `ok lane 4: X's kept drafts reach Y and no other X entity does (…; Y vault lookups 2, of them kept drafts of X 2, X vault entities in Y's vault 0, X vault lookups on the device 0; Y replica equals Y vault: yes)` |
| 5 | `bin/drive.sh "$MENG_EVIDENCE/l5-late-pull.txt" sign-out --late-pull --leftover discard` | `held: GET /v1/sync answered 200 …`, `released: …`, `replica.adopt calls of X's sync after Y signed in: user=X(alice) rows=<n> -> false`; `ok lane 5: …` |
| 6 | `bin/drive.sh "$MENG_EVIDENCE/l6-hung-sync.txt" sign-out --hung-sync --pending 1 --leftover keep` | `held: GET /v1/sync hangs on the network …`, `released: … fails as a lost connection`, `requests sent by X's sync after its hold was released: <n>` with each `bearer=`; `ok lane 6: X's hung sync sends nothing with Y's token (…, with Y's token 0; …)` |
| 7 | `bin/drive.sh "$MENG_EVIDENCE/l7-secret.txt" sign-out --secret-race` | `X step 3 (session.endSignOut) has committed; Y signs in now …`, `Y's grant on the server: live`; `ok lane 7: … secrets grant Y(bob) same grant; Y's grant on the server live; revoke requests during X step 4 0; Y syncs after it: pulled=… reachable=true)` |
| 8 | `bin/drive.sh "$MENG_EVIDENCE/l8-recover-leaving.txt" sign-out --crash-leaving` | before the wake `leaving=true` and `drafts by owner: guest 1 [open]`; `session.recover(…) -> {"dropSecret":false}`; after the wake `leaving=false expired=false` and `X(alice) 1 [open]`; `ok lane 8: …` |
| 9 | `bin/drive.sh "$MENG_EVIDENCE/l9-recover-other.txt" sign-out --other-secret --pending 1` | `session.recover({"user":"Y(bob)",…}) -> {"dropSecret":true}`, after the wake `expired=true` and `secrets … grant=none`, `device data unchanged by the wake, apart from session.expired: yes`; `ok lane 9: …` |
| 10 | `bin/drive.sh "$MENG_EVIDENCE/l10-revoke-fail.txt" sign-out --revoke-offline` | `revoke requests 1 [failed: fault: fetch failed]`; `ok lane 10: POST /oauth/revoke fails on the network (failed: fault: fetch failed) and the secret is still cleared (signed_out; … grant none …)` |

`bin/sign-out.sh [evidence folder]` runs the eleven commands above, each into its own file, and prints one `pass` or `FAIL` line per lane. Lane 1's `bun run check`, `bun run test` and its trunk side run by hand. Trunk's drive.ts has no `sign-out` and exits `2` with its usage; record that.

Flags of `sign-out` only (other scenarios refuse them):

- `--pending <n>`: X's unsent drafts before sign-out (default 0).
- `--leftover keep|discard|none`: the choice of the first `signOut` call (default none). `--then keep|discard|none`: when the first call stops to ask, call again with this (default keep; none makes no second call).
- `--then-sign-in <name>`: after the sign-out, Y signs in as that account and syncs (lane 4). Lanes 5, 6, 7 and 9 sign in Y as that name too (default `bob`).
- One lane flag at most: `--open-draft`, `--late-lookup`, `--late-pull`, `--hung-sync`, `--secret-race`, `--crash-leaving`, `--other-secret`, `--revoke-offline`.

## Gotchas

- Lanes act through `Meng.account.signOut` and `Meng.account.signIn` only. They interpose through step hooks: `--late-lookup` runs a whole lookup in the hook before `main:session.endSignOut`; `--crash-leaving` starts a lookup in the hook before the first step after `session.beginSignOut` and sets the crash to `drafts.open`; `--secret-race` signs Y in on the first secrets read after `session.endSignOut` commits, which is X step 4's read.
- `--open-draft` slows the fake provider to 300 ms a chunk (unless `--delay-ms`), so the draft is still `open` when `signOut` runs at the first section. The client buffers events, so without the delay the draft is already `ready` there.
- Lanes 5 and 6 hold the next `GET /v1/sync` in drive.ts's fetch wrapper. Y's `signIn` ends with a `sync()` that queues behind X's held sync, so the drive waits for Y's secret, not for `signIn`, before it releases the hold. Lane 5 writes one lookup into X's vault first, so the late page carries a row. Lane 6 ends the hang as a lost connection, so X's sync falls through to its push steps; with `--leftover keep` Y then owns X's kept draft, which is what X's hung sync must not send with Y's token. Without `--leftover keep` Y owns nothing sendable and the lane passes without testing anything. `bearer=` is the `sub` of the access token, read from the JWT; the token itself is never kept.
- Lane 9 seeds the secrets record with a real grant of Y taken from a second device that signed in as Y. Nothing in the product writes another account's secret over a session; the seed stands for a `chrome.storage.local` that disagrees with IndexedDB.
- Lane 7 leaves X's grant `live` on the server: step 4 does nothing once the stored secret is no longer X's. flows.md accepts that; the grant expires after 180 days unused.
