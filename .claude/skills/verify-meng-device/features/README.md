# Meng device verification map

This folder is the maintained source for verifying what the extension sees from `Meng` on the device. Read this index, then use the matching feature file as the recipe.

## Baseline preconditions

- `bin/launch.sh` printed `launch: ready`.
- `bin/doctor.sh` printed `doctor: ok`.
- `MENG_EVIDENCE` names the evidence folder. Default `/tmp/meng-evidence/verify-meng-device`.
- Each drive starts on an empty `fake-indexeddb` factory. Without `--first-run` the database already exists from one earlier open with no rows in it. State never carries from one drive to the next.

## Driving conventions

- Every action is one `bin/drive.sh "$MENG_EVIDENCE/<file>" <scenario> [flags]`.
- The device is a guest: no `DeviceSession`. With `--payer byok` (the default) BYOK is on with provider `anthropic` and the default model, the key a random test string. With `--payer quota` or `quota-guest` BYOK is off and the server pays from the guest pool.
- The fake Anthropic answers a word with `Nghĩa: nghĩa của <text>` and a lemma of the text in lower case, so each lookup's answer names its own word. The server's fake provider, on the quota path, answers every word with `chạy`.
- Treat every command as literal.

## Proof and skip reporting

- A lookup proof has the event lines and the reopened store's `drafts`, `pageMarks` and `history` lines from the same drive.
- A claim about the network cites `requests to meng: …` and `requests to the provider: …`, or the `request …` lines of `--requests`.
- Report a path you could not reach with the command tried and the precondition that failed. Do not report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on the behavior the extension sees. Then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with drive.ts`, `Gotchas`.

## Features

- [Guest BYOK lookup](./guest-byok-lookup.md): a lookup with your own key, what leaves the device, the replay of a known place, and AI off for words.
- [Server down on the first run](./server-down-first-run.md): the same lookup with nothing listening at `backendUrl`, and with a server that hangs.
- [Crash after explain, and the reopen](./crash-and-reopen.md): the device dies right after a named step; the reopened store shows what survived.
- [Discarded draft](./discarded-draft.md): discard while the answer still streams; the late result does not bring the draft back.
- [pageMarks](./page-marks.md): two lookups on one page, the marks, and the `onChange` notice that names the page.
- [Guest quota lookup](./quota-guest.md): a lookup on the project quota, the guest token, every server reply, the 15-minute sweep, and the ledger.
- [Guest usage reports and switchBackend](./guest-usage.md): a lost usage batch, and what `switchBackend` drops and keeps.
- [Sign in and attach the guest drafts](./sign-in.md): the three cases of `session.signIn`, a lookup that runs across it, and the origin the code exchange goes to.
- [Look up signed in, with your own key](./byok-signed-in.md): flow B, the draft push of `sync`, every verdict, the strike rules, `resend`, and a crash at each step of the push.
- [Look up signed in on the quota, and pull the replica](./quota-signed-in.md): flow A, the two transactions after `answered`, `replayed`, the token refresh, a lost stream, the quota codes, and the replica fingerprint.
- [Sync: push local entries, send the change queue, and two devices](./sync.md): steps 3 and 4 of sync, one sync at a time, `maxAge`, strikes and parking, `resendChange` and `dropChange`, guest rules after sign-in, and two devices of one account.
- [Sign out, and recover a cut sign-out at start-up](./sign-out.md): the stop with no choice, `keep` and `discard`, a lookup during a sign-out, two accounts on one device, the start-up rows of `session.recover`, and a revoke lost on the network.
- [Restore: recover after the server goes back to a backup](./restore.md): every verdict of `replica.compare`, the re-pull, rows returned through the import, a parked row, a change that waits for its lookup, `diverged`, and a crash between two pages.
- [Discard a draft and erase a saved lookup](./discard.md): a signed-in discard and its erase, the erase arriving after or before the draft, a discard while the server still streams, a tombstone on a second device, the one-transaction delete and enqueue, a page of erases, the ledger row that stays, a guest discard, and an erase while offline.
- [Keep working when the grant expires](./expired.md): `session_expired` on the exchange and the dump that shows only `expired` changed, marks, BYOK and quota lookups on an expired session, signing in again as the same or another account, a wake with no secret, a late answer for an old grant, a restore older than the grant, and sign-out on an expired session.
- [Export the device's library, and read it](./export.md): `Meng.exportPage` through `exportFile` for a guest, before the first pull (`complete=false`), after it with an unsent draft and the network gone, an export interleaved with sync, and the replica reads `words`, `word`, `lookups`, `ignoreRules` and `config`.

## Lanes of the guest BYOK lookup

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `byok-guest` at both | both sides pass them; head ends `settled … result=explained`, trunk records `not implemented` |
| 2 | `byok-guest --server down --first-run` | draft, pageMarks, history all show; `requests to meng: attempted=0` |
| 3 | `byok-guest --server hang` | `createMeng returned in` under 5 ms; `settled` |
| 4 | `byok-guest --crash-after explain-done` | reopened `draft=ready result=explained` with the answer |
| 5 | `byok-guest --crash-after drafts.open` | reopened `draft=open` with the capture |
| 6 | `discard-late`, each `--discard-at` point, and `discard-replay` | `drafts 0` after the stream ends; `discard-replay` keeps only the first lookup's draft and prints `ok the discarded second lookup settles as itself` |
| 7 | `marks --dump` | `pageMarks … 2 marks`; an `onChange` notice with the page key |
| 8 | `byok-guest --report-usage off --requests` | no request to the Meng origin; the provider request carries the device key |
| 9 | `recall` | `ok the second lookup replays the first`, `ok no second AI call`, `drafts 1` |
| 10 | `byok-guest --ai-for-words off` | `result=none`, an `event dictionary` line |

## Lanes of the guest quota lookup, usage reports and switchBackend

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `quota-guest` at both | both sides pass them; head ends `settled … result=explained`; trunk's drive.ts has no `quota-guest` and exits `2` with its usage, since trunk's `createMeng` throws `not implemented` for a quota lookup |
| 2 | `quota-guest --lookups 11` | the eleventh `settled … draft=ready result=none … error=anonymous_limit_reached`, `drafts 11` |
| 3 | `quota-guest --reply new-key` | `token requests 2`, `lookup requests 3 [200 401 200]`, both lookups `result=explained` |
| 4 | `quota-guest --reply already-processed` | `settled … draft=ready result=none … error=already_processed` |
| 5 | `quota-guest --reply in-progress` | `settled … draft=open … error=in_progress`, `lookup requests 1` |
| 6 | `quota-guest --reply cut --sweep-after 16` | `settled … draft=open … error=offline`, `drafts before the sweep: open`, then `draft=ready … aiError=interrupted` |
| 7 | `quota-guest --reply html-502` | `settled … draft=open … error=offline`, `lookup requests 1 [502]` |
| 8 | `usage-lost` | `usage rows 0 after the failed sync`, `server counted 0`, `usage requests 1 [502]` |
| 9 | `switch-backend` | `after switchBackend: guest token none, usage rows 0, RemoteConfig none, drafts 2` |
| 10 | `quota-guest --client-version 0.9.0`, `quota-guest --reply shutting-down` | `result=none` with `error=client_too_old`, and with `error=shutting_down` |

## Lanes of sign-in

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `sign-in --guest-drafts 2` at both | both sides pass them; head shows both drafts saved by the sign-in sync (`replica lookups 2`); trunk has no `sign-in` and exits `1` on the unknown option `--guest-drafts` |
| 2 | `sign-in --guest-drafts 2 --crash-after session.signIn` | `reopened the store … session user=…`, both drafts `owner=<that user>` |
| 3 | `sign-in --guest-drafts 1 --running --payer byok` | the running lookup's `settled … result=explained`, then `drafts 0`: it was sent under the account |
| 4 | `sign-in --guest-drafts 1 --running --payer quota` | the same, on the quota |
| 5 | `sign-in --guest-drafts 1 --switch-during --requests` | `second server access log: 0 requests` |
| 6 | `sign-in --guest-drafts 1 --then-as bob` | `signIn again, as bob: refused`, `revoke requests 1 [204]`, `device data unchanged …: yes; secrets unchanged: yes` |
| 7 | `sign-in --guest-drafts 2` | `before sign-in: … usage rows 2`, then `after sign-in: … usage rows 0` |
| 8 | `sign-in --guest-drafts 1 --old-replica --dump` | `before sign-in: … replica lookups 1`, then `dump lookups 1 rows`, the saved guest draft and not the seeded `swam` row |
| 9 | `sign-in --guest-drafts 3 --dump` | `guest drafts 0`, and no `"owner":"guest"` in `dump drafts` |
| 10 | `sign-in --guest-drafts 1` | `after sign-in: pageMarks 1 marks`, `onChange since signIn was called:` naming `all`, the page key, then `all`, and `pulls 1` (the sign-in sync pulls before it pushes) |

## Lanes of the signed-in BYOK lookup and the draft push

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `byok-signed-in --guest-drafts 0` at both | both sides pass them; head shows `vault lookups 1` and `drafts 0`; trunk's drive.ts has no `byok-signed-in` and exits `2` |
| 2 | `byok-signed-in --guest-drafts 0 --drafts-replies offline,offline` | `pageMarks before any sync: … pending=true`, `attempts=0` after the failed sync, then `pushed=1` and `vault lookups 1` |
| 3 | `byok-signed-in --guest-drafts 5 --lookups 0 --crash-after <step>`, for `drafts.ready`, `fetch /v1/drafts`, `drafts.settle` | each: `vault lookups 5, distinct 5, each sent draft once: yes`, `drafts 0` |
| 4 | `byok-signed-in --guest-drafts 0 --reserved` | `"status":"in_progress"`, draft `status=ready attempts=0` |
| 5 | `byok-signed-in --guest-drafts 0 --replayed` | the second device settles with the first id `at=server` (a replay from its replica, no `"status":"replayed"`), `second device: drafts 0` |
| 6 | `byok-signed-in --guest-drafts 0 --vault-bytes 1` | draft `status=rejected … error=vault_full`, `drafts 1` |
| 7 | `byok-signed-in --guest-drafts 0 --drafts-replies 500,500,500,500,500,429,429,429,500` | attempts 1 to 4, unchanged by the three `429`, then `status=rejected attempts=5 error=internal` |
| 8 | `byok-signed-in --guest-drafts 0 --drafts-replies 500,500,500,500,500,500 --resend` | `resend <id>: 1 pushes, draft none`, `vault lookups 1` |
| 9 | `byok-signed-in --guest-drafts 2 --requests` | `requests to meng carrying the device key anywhere (URL, header, body): 0` |
| 10 | `byok-signed-in --guest-drafts 120 --lookups 0` | `vault lookups after it 50`, `100`, `120`, `saved in id order: yes` |

## Lanes of the signed-in quota lookup and the pull

`bin/quota-signed-in.sh` runs lanes 2 to 10 and checks each pass column below.

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `quota-signed-in` at both | both sides pass them; head shows `settled … at=server`, `vault holds 1 of them` and a replica row; trunk's drive.ts has no `quota-signed-in` and exits `2` |
| 2 | `quota-signed-in --crash-after drafts.finish` | `before any sync, draft status=ready … answer=held`, then `draft none, replica row lookup …` after the sync |
| 3 | `quota-signed-in --sign-out-between` | `settled … at=device draft=ready result=explained`, `replica row none`, `drafts 1` |
| 4 | `quota-signed-in --other-device` | `recalled=replay`, `provider calls on the server during these lookups: 0`, `drafts 0` |
| 5 | `quota-signed-in --expire-access` | `token exchanges with the grant secret during these lookups: 1; lookup requests [401 200]` |
| 6 | `quota-signed-in --reply cut` | `draft=open … error=offline`, `ledger … completed`, then `draft none, replica row lookup …` |
| 7 | `quota-signed-in --reply proxy-504` | `draft=open … error=offline`, `lookup requests [504]`, then `draft none, replica row lookup …` |
| 8 | `quota-signed-in --personal-units 1 --lookups 2` | `error=quota_exhausted`, `replica row lookup … answer=none aiError=quota_exhausted` |
| 9 | `quota-signed-in --no-project-key` | `error=project_quota_off`, `provider calls on the server during these lookups: 0` |
| 10 | `quota-signed-in --adopt 1000 --dump` | `replica lookups 1000`, `dump lookups 1001 rows`, `replica fingerprint … equal: yes` |

## Lanes of sync and two devices

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at head (trunk results from the root), then `two-devices` and `sync-pull --rows 200` | both commands pass; `ok … replica equals vault in rev and content` for every device |
| 2 | `sync-overlap` | the plan wants one pull; by design the second call adds a round, so expect `GET /v1/sync during the overlap: 2` with `rows per page [0 1]` and the state of a single sync |
| 3 | `sync-html` | twelve `ok <path> <status>: still held …; vault unchanged` lines, then a live sync that empties drafts, changes and local |
| 4 | `sync-order` | `changes push: [lookup.hidden hidden=true …, lookup.hidden hidden=false …]`, `ok the server applied hide then unhide` |
| 5 | `sync-park` | `rejected","code":"not_found"` then `applied`; `ok the rejected change is in parked and the valid one after it applied` |
| 6 | `sync-resend-drop` | `parked/5/internal`, `resendChange …: POST /v1/changes carrying it 1 [200]`, `parked now none`, `ok the resent change …` |
| 7 | `sync-guest-rule` | `ok the account rule (ignored=false) wins on the server and on the device; local entries left 0` |
| 8 | `two-devices` | `holds <id>: no`, `GET /v1/sync during the stale maxAge sync: 1`, `holds <id>: yes`, `onChange since: <page key>` |
| 9 | `sync-notice-all` | `device B onChange during the sync: all` |
| 10 | `sync-pull --rows 10000` | `ok no page held more than BATCH.page=500 rows`, `ok new device B: replica equals vault …` |

## Lanes of the restore

Every command is `restore --scenario <name>`. `bin/restore.sh` runs lanes 1 to 10 and checks each pass column below.

| Lane | Command | Pass |
|---|---|---|
| 1 | `bun run check` and `bun run test` at trunk and head, then `hide-after-backup` at both (trunk's drive.ts has no `restore` and fails on the unknown option `--scenario`; record that) | both commands pass on both sides; head prints `ok the hide is lost`, `ok the second sync compares equal (equal)`, `ok device A: replica equals vault …` |
| 2 | `behind` | `replica.compare highestBefore=<a> head.rev=<b> -> again` with a > b; `ok L2 and L3 return to the server` |
| 3 | `moved-past` | `ok the rev check does not fire (… <= …); the fingerprint mismatch opens a new generation (again)`; `ok the lost rows L2 and L3 return to the server` |
| 4 | `erase-stays` | `ok the lookup is erased on both sides (POST /v1/changes carrying its erase 1 [200])` |
| 5 | `hide-lost` | `ok the device takes the server row (hidden=false) and sends nothing carrying L1 (0 requests)`, and the request log line |
| 6 | `twice`, also `--syncs-between 1` and `--syncs-between 0` | `ok device A after the next sync: replica equals vault …` |
| 7 | `parked` | `after sync 5: L2 replica … strikes=5 parked error=internal`; `ok the queue is not blocked: … landed at sync 5` |
| 8 | `wait` | `ok the change waits …: 0`, then `request order: … POST /v1/vault/import [L2]=200, POST /v1/changes [L2] [the change]=200` |
| 9 | `diverged` | sync 1: `-> again`, the re-pull from the start, then the same sync's recheck `-> equal` with `pending().replica=diverged`; later syncs pull once; then `ok the rev check still notices the later restore` |
| 10 | `crash-page` | `sync after the restore: crashed after main:fetch`, `first GET /v1/sync after the reopen asked ?cursor=…`, `rows outside generation 1: 0`, `ok reopened device A: replica equals vault …` |
| perf | `perf --rows 10000 --lost 1000`, five times, alone | `ok restore sync wall time <ms> ms within the 30000 ms budget` |

## Lanes of sign-out and the start-up recovery

Every command is `sign-out [flags]`. `bin/sign-out.sh` runs the "You see" drive and lanes 1 (head half) to 10 and checks each pass column below.

| Lane | Command | Pass |
|---|---|---|
| You see | `--pending 2` | `signOut returned leftovers drafts=2 changes=0`, then `keep` and `signed_out`; `ok sign-out --pending 2: …` with `guest drafts 2`, `replica rows 0`, `session none` |
| 1 | `bun run check` and `bun run test` at trunk and head, then `sign-out` at head (trunk's drive.ts has no `sign-out` and exits `2`; record that) | both commands pass on both sides; head prints `ok lane 1: signed out with nothing pending: …` |
| 2 | `--open-draft --then none` | `its draft: X(alice) status=open`, `device data unchanged by the signOut: yes`; `ok lane 2: …` |
| 3 | `--pending 1 --late-lookup --then discard` | `ok lane 3: …`: the first late draft is X's after the stop, the second is a guest draft after the discard |
| 4 | `--pending 2 --then keep --then-sign-in bob` | `ok lane 4: … Y vault lookups 2, of them kept drafts of X 2, X vault entities in Y's vault 0 …` |
| 5 | `--late-pull --leftover discard` | `replica.adopt calls of X's sync after Y signed in: user=X(alice) rows=<n> -> false`; `ok lane 5: …` |
| 6 | `--hung-sync --pending 1 --leftover keep` | `ok lane 6: X's hung sync sends nothing with Y's token (… with Y's token 0 …)` |
| 7 | `--secret-race` | `ok lane 7: … Y's grant on the server live; revoke requests during X step 4 0 …` |
| 8 | `--crash-leaving` | after the wake `leaving=false` and the new draft `X(alice)`; `ok lane 8: …` |
| 9 | `--other-secret --pending 1` | `"dropSecret":true`, `expired=true`, `grant=none`; `ok lane 9: …` |
| 10 | `--revoke-offline` | `revoke requests 1 [failed: fault: fetch failed]`; `ok lane 10: …` |

## Lanes of discard and erase

Every command is `discard [flags]`. `bin/discard.sh` runs these lanes into the `discard/` subfolder of the evidence folder, because the expired-grant lanes use the same file names `l1` to `l10`, and checks each pass column below.

| Lane | Command | Pass |
|---|---|---|
| You see | `--upload-landed` | `lost: POST /v1/drafts reached the server (200, …)`, `live lookups with this id 0, tombstone yes`; `ok lane 2: …` |
| 1 | `bun run check` and `bun run test` at trunk and head, then `discard` at head (trunk's drive.ts has no `discard` and exits `2`; record that) | both commands pass on both sides; head prints `ok lane 1: a discarded signed-in draft … leaves a tombstone and no live lookup on the server …` |
| 2 | `--upload-landed` | the vault held the live lookup and the draft was `ready` before the discard; `ok lane 2: …` |
| 3 | `--erase-first` | `the erase reached the server first: server lookup.erased …`, the late draft's answer `saved` with the tombstone; `ok lane 3: …` |
| 4 | `--discard-stream` | `before the last chunk: … ledger personal_quota reserved units=1`, `ledger at the end of the stream: personal_quota completed units=1`; `ok lane 4: …` |
| 5 | `--second-device` | device B's row after the erase is `lookup.erased` with no text, sentence or answer; `ok lane 5: …` |
| 6 | `--crash-between` | the cut discard leaves the draft and no erase; the crash after the whole transaction leaves no draft and one erase; `ok lane 6: …` |
| 7 | `--page` | `history page=… 3 items`, three `queued`, then `pageMarks … 0 marks`; `ok lane 7: …` |
| 8 | `--ledger --keep-db <file>`, then `bin/ledger.sh <file>` | `ok lane 8: …`, and a `completed` sqlite3 row for the erased id |
| 9 | `--guest` | `draft none; drafts [] changes []`, `POST /v1/changes sent 0`; `ok lane 9: …` |
| 10 | `--offline` | `… queued`, then `server lookup.erased …` after the sync; `ok lane 10: …` |

## Lanes of the expired grant

Every command is `expired [flags]`. `bin/expired.sh` runs these lanes into the `expired/` subfolder of the evidence folder, because the discard lanes use the same file names, and checks each pass column below.

| Lane | Command | Pass |
|---|---|---|
| You see | (no flag) | `token exchange with the grant secret -> 401 session_expired`, a BYOK `draft=ready`, a quota `error=session_expired` with `the server's request log: none`; `ok expired: …` |
| 1 | `bun run check` and `bun run test` at trunk and head, then `expired` at head (trunk's drive.ts has no `expired` and exits `2`; record that) | both commands pass on both sides; head prints every store `unchanged`, `session: 1 -> 1 rows, expired false -> true, every other field unchanged`, `ok lane 1: …` |
| 2 | `--marks` | `pageMarks before the grant ended: 2 […]; after: 2 […]`; `ok lane 2: …` |
| 3 | `--byok-draft` | `draft status=ready …; POST /v1/drafts sent 0`; `ok lane 3: …` |
| 4 | `--quota-refused` | `error=session_expired`, `the server's request log: none`; `ok lane 4: …` |
| 5 | `--same-account` | `X again signIn as alice: signed_in`, `device drafts [] changes [] local []`, `ok device A: replica equals vault …`; `ok lane 5: …` |
| 6 | `--other-account` | `Y signIn as bob: refused`, then after X signs out `signed_in`; `ok lane 6: …` |
| 7 | `--no-secret` | the dump lines of lane 1; `ok lane 7: …` |
| 8 | `--late-answer` | `held: POST /oauth/token answered 401 …`, `released: …`; `ok lane 8: … (secrets grant the new grant) … (session grant the new grant expired=false)` |
| 9 | `--old-backup` | the dump lines of lane 1, then `ok device A: replica equals vault …`; `ok lane 9: …` |
| 10 | `--sign-out-pending` | `X: signOut returned leftovers drafts=1 changes=0`; `ok lane 10: …` |
