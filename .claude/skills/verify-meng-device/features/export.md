# Export the device's library, and read it

The extension's Options page exports with `exportFile(meng)`, which walks `Meng.exportPage` page by page. Each page is one IndexedDB transaction over the drafts, `local` and the replica, and nothing leaves the device. A key held in two stores gives one line: the replica's lookup wins over the draft with the same id, and a dictionary entry is the newer of the two.
The header's `complete` is true for a guest, who has no replica. For a signed-in device it comes from `ReplicaState.pulled`, which a pull sets when it reaches the end of the server's log. A new generation clears it, so an export after a server restore says `complete=false` until the next full pull.
The same device answers the library reads from its replica only (`words`, `word`, `lookups`, `ignoreRules`), never from drafts or `local`. `config` returns the stored `RemoteConfig`. With none stored, it waits for `GET /v1/config`, then falls back to the bundled one.

## Sub-features

- `export-guest`: a guest's drafts and `local` entries, `complete=true`, no request.
- `export-before-pull`: signed in, with a sign-in sync whose pull failed: `complete=false`.
- `export-full`: after a pull, with one draft that never left and the network gone: one line per lookup, the vault's saved lookups plus the draft, `complete=true`, no request.
- `export-interleaved`: an export that runs page by page while a sync saves a draft holds every lookup exactly once (explorer scenario 35).
- `library-reads`: `words`, `word`, `lookups` and `ignoreRules` on the replica, and `config`.

## How to get to it (user POV)

- Open the extension's Options page and press export, signed in or not, online or offline. The file is NDJSON: a header line, then one line per entity.
- The webapp and the extension in a real Chrome are verify-meng-web's `features/export-import.md`. This file is the device client under them.

## Driving it with drive.ts

drive.ts has no export scenario. The export drive is `bin/export.sh`, which runs `bin/export.ts` with the same emptied environment and temp-folder check as `drive.sh`. It calls only `Meng` methods and `exportFile`, on the in-process server with `TestServer.fetch` (no port) and the in-process provider, so it needs no fake Anthropic.

Preconditions:

- Doctor ok.

Steps:

- **Every case in one run.** `bin/export.sh "$MENG_EVIDENCE/export.txt"`. Expect, in order:
  - `export guest: complete=true, 2 lines (lookup 1, dictionary 1), requests to meng during it 0` and `ok a guest export …`.
  - `signIn while GET /v1/sync answers an HTML 502: signed_in`, then `export signed in, before the first pull reached the end: complete=false …` and `ok an export before the first pull says complete=false`.
  - `export signed in, after a pull, with one unsent draft, network gone: complete=true, 8 lines (lookup 3, word 2, dictionary 3), requests to meng during it 0`, then `ok … complete=true`, `ok one line per lookup: the vault's 2 saved plus the unsent draft (file 3, distinct 3)` and `ok the export reads only the device …`.
  - `library reads: words 2 [ran:1 walked:1], word(ran) lookups 1, lookups 2 next=null, ignoreRules 0` and `ok lookups() reads the replica only, not the draft: 2 of the vault's 2`.
  - `config(): api,contracts,dictionary,minClient,payers,quota,server`, then `[exit 0] [temp entries left by the run: 0]`.
- **Interleaved with sync.** `bin/record.sh "$MENG_EVIDENCE/explore-export.txt" bun tests/device/explore.ts --quick --only=export`. Expect `PASS … an export that runs page by page while sync saves a draft holds every lookup exactly once` and `0 violations`. It takes about two minutes.
- **The flag itself.** `quota-signed-in --adopt 1000 --dump` ([quota-signed-in.md](./quota-signed-in.md), lane 10) shows `"pulled":true` in the `dump meta` row keyed `"replica"`.

## Gotchas

- Any `FAIL` line makes the exit code `1`. The counts in the `export` lines are what this run builds, not a rule. The rule is in the `ok` lines.
- `complete=false` after a restore is proven by `packages/store-idb/test/export.test.ts`, not by this drive. `restore` lanes print `replica meta:` without `pulled`.
- The explorer's export thread calls `DeviceStore.reads.exportPage` with one row per page, so that a sync can land between any two pages. That makes it a store-level check, not the user path.
