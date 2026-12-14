# Sync: push local entries, send the change queue, and two devices

A signed-in device syncs in four steps (flows.md, "Sync"): step 1 pulls `GET /v1/sync` page by page, step 2 pushes drafts, step 3 pushes `local` entries (guest ignore rules, fetched dictionary entries) through `POST /v1/vault/import`, and step 4 sends the change queue through `POST /v1/changes`, only after step 1 settled, in the order the user made the changes, in batches of 200.
`Meng.change` enqueues and then syncs; it returns each change's verdict, or `queued` when the change did not leave. Only one sync runs at a time. A `sync()` called while one runs makes the running one do one more full round.

## Sub-features

- `sync({maxAge})` does nothing when the last settled pull of this `Meng` is newer than `maxAge` ms. The extension calls it when a page opens.
- A head change that fails alone (a counted failure: any status but 401, 426, 429, 503, or a body that is not Meng's) gets a strike and stops step 4 until the next sync. The fifth strike parks it. A per-change `rejected` verdict parks it with its code at once.
- `parked()` lists parked changes. `resendChange(id)` unparks one and syncs. `dropChange(id)` deletes one.
- A guest ignore rule is a `local` entry. After sign-in, step 3 imports it; the import path only adds what the account lacks, so an account rule with the same key wins, and `replica.adopt` of the server's rule deletes the `local` entry.
- A pulled lookup emits `onChange` with its page key. A pulled word emits `all` unless it is new and at `learning`, which draws like no row. A pulled ignore rule or dictionary entry emits `all` when it is newer than the row the device held, or drops a `local` entry. So in `two-devices` device B sees only the page key.

## How to get to it (user POV)

- Sign in on two browsers. Look up a word on one; open the same page on the other a minute later. The mark shows.
- Hide a lookup while offline, unhide it, reconnect. The lookup stays visible everywhere.

## Driving it with drive.ts

Preconditions: doctor ok. Every lane is `bin/drive.sh "$MENG_EVIDENCE/<file>" <scenario> [flags]`. Each scenario signs in device A (`alice`), and some open device B, a second factory and fake auth driver of the same account with its own clock. Each ends with `ok|FAIL <device>: replica equals vault in rev and content: …`, which compares every replica row with `changedSince(user, 0)` on the server as key-sorted JSON.

- `two-devices`: B signs in, A looks up `ran` on page P (BYOK, so the draft goes at once), B `pageMarks(P)`, B `sync({maxAge: 30000})` right away (skipped: B pulled at sign-in), B's clock moves 31 s, B `sync({maxAge: 30000})` (one pull), again at once (skipped), B `pageMarks(P)`. Prints `device B GET /v1/sync during the stale maxAge sync: <n>` and `onChange since: …`.
- `sync-overlap`: one change queued while `/v1/changes` is offline, then `Promise.all([sync(), sync()])`. Prints both results and `server request log during the overlap (<n>): …`, then one more sync alone and its log.
- `sync-html`: a guest ignore rule (local), sign in with draft, import and change pushes offline, one BYOK lookup (a draft and a local dictionary entry), one queued change. Then twelve syncs: each of `/v1/sync`, `/v1/drafts`, `/v1/vault/import`, `/v1/changes` answers 200, 403 and 502 with an HTML body while the other pushes are offline. One `ok|FAIL <path> <status>: still held …; vault unchanged; requests …` per round, then a live sync that sends everything.
- `sync-order`: every Meng path offline, `change` hide then unhide, back online, sync. Prints the `changes push: […]` body order and verdicts and `vault <id>: hidden=… rev a -> b`.
- `sync-park`: offline, hide a lookup id no vault holds, then hide the real lookup; online, sync. Prints `parked: …` and the vault's `hidden`.
- `sync-resend-drop`: one change rejected `not_found` (parked at once), one struck five times by `POST /v1/changes` answering 500 HTML (parked `internal`), then `resendChange` on the struck one and `dropChange` on the rejected one.
- `sync-guest-rule`: B sets the account rule `host example.com ignored=false`; A, a guest, sets `ignored=true`, signs in and syncs. Prints the server's and A's ignore rows, A's `local` rows and `pageMarks ignoredBy`.
- `sync-notice-all`: A and B signed in, A looks up `ran`, B pulls, A sets `word.status ran known`, B syncs. Prints `device B onChange during the sync: …`.
- `sync-pull --rows <n>` (default 10000): writes n lookups with no answer into A's vault (n lookups and n words), then a new device B signs in and syncs once more. Prints `rows per page […]` of every `GET /v1/sync` and `ok|FAIL no page held more than BATCH.page=500 rows`.

## Gotchas

- Fakes (`offline`, or a status with an HTML body) sit in drive.ts's `fetch` wrapper, so a faked request never reaches the server, and `server.requests` does not list it.
- An overlapping `sync()` makes two pulls by design (the second round), the second with an empty page or the rows the first round's changes moved. Record the count; do not expect one.
- In `sync-html`, steps 2 and 3 run even when the pull fails: only step 4 waits for the pull.
- `sync-pull --rows 10000` takes about 3 s for the pull and 20 s for the seeding.
