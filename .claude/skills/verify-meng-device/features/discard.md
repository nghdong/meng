# Discard a draft and erase a saved lookup

The user presses "discard" on a draft, or "delete" on a saved lookup. `Meng.discard` deletes the draft. Signed in, it also queues a `lookup.erase` for that id in the same `DeviceStore` transaction, since the draft may already sit on the server with its answer lost on the way back.
An erase that reaches the server before the draft leaves a tombstone for an id the server never had, and the late draft gets the tombstone verdict. A quota lookup still streaming on the server meets the tombstone at `closeGate` and saves nothing.
`Meng.change` with `lookup.erase` erases a saved lookup: the server keeps a tombstone, every device's replica drops the content at its next sync, and the ledger row stays. Flows.md, "Bỏ một bản nháp, xoá một lượt tra".

## Sub-features

- A signed-in discard: the draft goes, one erase is queued, and the next sync leaves a tombstone on the server.
- The draft's push landed but its answer was lost (erase after the draft), and the push stuck on the network until after the erase (erase before the draft).
- A discard while the server still streams a quota lookup: nothing saved, the ledger row closes with full units.
- A tombstone reaching a second device of the account.
- The delete and the enqueue are one transaction: a cut between them leaves neither.
- Erasing every lookup of one page found through `HistoryQuery.page`.
- The ledger row of an erased lookup stays.
- A guest discard queues nothing. An erase while offline returns `queued`.

## How to get to it (user POV)

- Look up a word signed in, then press "discard" on the popup or in history.
- Open history filtered to one page, select its lookups, press "delete".
- Delete a lookup with the network off, then come back online.

## Driving it with drive.ts

Preconditions:

- Doctor ok.
- `MENG_EVIDENCE` set to the evidence folder, for example `/tmp/meng-evidence/discard-expired`. The lane files go in its `discard/` subfolder, since the lanes of [expired.md](./expired.md) use the same `l1` to `l10` names.

Every run of `discard` except `--guest` signs in X (`--as`, default `alice`) through `Meng.account.signIn`, with BYOK on. `--discard-stream` and `--ledger` switch to the quota for their lookup (`prefs: BYOK off …`).
Lines to read: `before the discard: draft …; server …`, `after the discard: draft none; erases queued for <id>: 1`, `changes push: [lookup.erase …] -> 200 …`, and `at the end: server lookup.erased rev=… (live lookups with this id 0, tombstone yes); replica …; draft none; erases queued 0`. `server …` is the vault entry for the id: `missing`, `lookup rev=… hidden=…` or `lookup.erased rev=…`.
Each command ends, after the usual reopened-store and request lines, with one `ok|FAIL <pass condition>` line, and exits `1` on `FAIL`.

| Lane | Command | Passing output |
|---|---|---|
| You see | `bin/drive.sh "$MENG_EVIDENCE/discard/you-see.txt" discard --upload-landed` | the lane 2 output below: `lost: POST /v1/drafts reached the server (200, …)`, then `live lookups with this id 0, tombstone yes`; `ok lane 2: …` |
| 1 (head half) | `bin/drive.sh "$MENG_EVIDENCE/discard/l1-regression.txt" discard` | `before the discard: draft status=ready …; server missing`, `changes push: [lookup.erase …] -> 200`; `ok lane 1: a discarded signed-in draft (…) leaves a tombstone and no live lookup on the server (server lookup.erased rev=…, live lookups 0, draft none, erases queued 0)` |
| 2 | `… discard/l2-erase-after.txt" discard --upload-landed` | `before the discard: draft status=ready …; server lookup rev=… hidden=false`; `ok lane 2: the push landed (…) but its answer was lost (…); after the discard and a sync the lookup is not alive on the server (…)` |
| 3 | `… discard/l3-erase-before.txt" discard --erase-first` | `the erase reached the server first: server lookup.erased …`, `late: POST /v1/drafts reaches the server only now -> 200`, `the late draft's answer: 200 {"verdicts":[{…"status":"saved"}],"entities":[{"type":"lookup.erased",…}]}`; `ok lane 3: …` |
| 4 | `… discard/l4-discard-stream.txt" discard --discard-stream` | `server: the provider sent its first chunk and now waits`, `before the last chunk: server lookup.erased …; ledger personal_quota reserved units=1`, `ledger at the end of the stream: personal_quota completed units=1`; `ok lane 4: … settled error=not_found` |
| 5 | `… discard/l5-second-device.txt" discard --second-device` | B's row before the erase holds the text, sentence and answer; after it `{"entity":{"type":"lookup.erased","value":{"erasedAt":…,"id":…,"rev":…}},"gen":0}`; `ok lane 5: … content left []` |
| 6 | `… discard/l6-crash.txt" discard --crash-between` | `inside the discard transaction of <a>: the draft delete ran (draft gone) …`, `cut mid-transaction: threw: transaction aborted; draft status=ready …; erases queued 0`, `<b> …: crashed after main:drafts.discard; draft none; erases queued 1`; `ok lane 6: …` |
| 7 | `… discard/l7-page.txt" discard --page` | `history page=https://example.com/story: 3 items`, three `change erase …: … queued`, `queued: … changes [queued/0/none queued/0/none queued/0/none]`, `after the sync: pageMarks https://example.com/story 0 marks; history page 0 items; pageMarks https://example.org/other 1 marks`; `ok lane 7: …` |
| 8 | `… discard/l8-ledger.txt" discard --ledger --keep-db "$MENG_EVIDENCE/discard/l8-ledger.sqlite"`, then `bin/record.sh "$MENG_EVIDENCE/discard/l8-ledger.txt" bin/ledger.sh "$MENG_EVIDENCE/discard/l8-ledger.sqlite"` | `erased lookup <id>: server lookup.erased …; ledger personal_quota completed units=1`; `ok lane 8: …`; then a sqlite3 row `<id>  user  personal_quota  word@1  completed  1  12` |
| 9 | `… discard/l9-guest.txt" discard --guest` | `guest draft … before the discard: status=ready owner=guest …`, `after the discard: draft none; drafts [] changes [] …; POST /v1/changes sent 0`; `ok lane 9: …` |
| 10 | `… discard/l10-offline.txt" discard --offline` | `change erase <id> while offline: … queued`, `while offline: server lookup rev=…; … pending() changes {"parked":0,"queued":1}`, then `after the sync: server lookup.erased …`; `ok lane 10: …` |

`bin/discard.sh [evidence folder]` runs the twelve commands above (lane 8 as two), each into its own file under `<folder>/discard/`, and prints one `pass` or `FAIL` line per lane. Lane 1's `bun run check`, `bun run test` and its trunk side run by hand. Trunk's drive.ts has no `discard` and exits `2` with its usage; record that.

Flags of `discard` only (other scenarios refuse them), at most one per run: `--upload-landed`, `--erase-first`, `--discard-stream`, `--second-device`, `--crash-between`, `--page`, `--ledger`, `--guest`, `--offline`.

## Gotchas

- `--upload-landed` and `--erase-first` act in drive.ts's fetch wrapper on the next `POST /v1/drafts`, the push right after the lookup. `lost` sends it to the server and throws a network error at the device. `late` throws at once and keeps the request; `deliverLate` sends it after the erase.
- `--discard-stream` cannot use the server of `inProcessServer`, whose fake provider streams with no delay and is read to the end on the server whatever the client does. That lane serves a second `App` from `createApp` over the same sqlite store, whose provider stops after its first chunk until the lane releases it. The discard and the sync run once the provider has stopped, and the line `before the last chunk: … ledger … reserved` proves the stream was still open when the erase landed.
- `--crash-between` cannot cut with `--crash-after`: the delete and the enqueue are one step, `drafts.discard`. It patches `IDBObjectStore.prototype.add` once. The first add to `changes` inside the discard reads the draft in the same transaction (gone), then aborts the transaction, as a process death would. Then it crashes right after a second, whole discard and wakes a new `Meng` to sync.
- `--keep-db` must point outside the run's `TMPDIR`, or `drive.sh` counts the copy as a leftover temp entry. `bin/discard.sh` keeps it in the evidence folder.
- `--ledger` reads the ledger in process (`tx.ledger.entry`) and, through `bin/ledger.sh`, with `sqlite3`. `lookup rows: 1` there is the tombstone, which stays a row of the `lookups` table.
