# Restore: recover after the server goes back to a backup

The server's database goes back to an older snapshot. A signed-in device notices at the next sync and recovers without the user doing anything (flows.md, "After a server restore").
`replica.compare` opens a new pull generation and the device pulls from the start. The rows the new generation does not confirm go back through `POST /v1/vault/import`. A tombstone the server lost gets a fresh `lookup.erase`. An edit the server took after the backup, on a row the backup kept (a hide), is lost.

## Sub-features

- The verdict of `replica.compare` (design.md 3.3):
  - `offer`: rows of an old generation are still owed.
  - `again`: the device confirmed a rev above the server's head rev, or the fingerprints do not match.
  - `equal`: the fingerprints match, or the second mismatch in a row turned the check off for this client version (`pending().replica` is `diverged`).
- Step 4 (the change queue) runs only once step 1 settled, so a change aimed at a lost lookup waits until the lookup has been offered back.
- A returned row whose send fails, or that the server neither saves nor refuses, gets a strike at each sync, and the fifth parks it. A row the server refuses with a code is parked at once. A parked row stays in the replica and counts in `pending().unreturned`, and it no longer holds back the queue.
- The re-pull resumes from its last adopted page after a crash.

## How to get to it (user POV)

- Look up a few words signed in, then have the operator restore last night's backup. Open any page: the next sync brings the lookups made since the backup back to the server. A hide made since the backup is gone.

## Driving it with drive.ts

Preconditions: doctor ok. Every lane is `bin/drive.sh "$MENG_EVIDENCE/<file>" restore --scenario <name> [flags]`, and `bin/restore.sh [folder]` runs lanes 1 to 10 with their pass patterns.
Each scenario signs in device A (`alice`). It takes a snapshot with `TestServer.snapshot` (`backupSqlite`, `VACUUM INTO`) and restores it between steps with `TestServer.restore`, which copies the snapshot over the server's file, reopens the store, and moves the server clock 60 s past every rev already issued.

What a restore drive prints, beyond the lines of SKILL.md:

- `device A replica.compare highestBefore=<rev> head.rev=<rev> -> <verdict>` for every compare, and `replica.unconfirmed -> <n> rows [...]`, `replica.confirm offered <n>, the server returned <n>, rejected [...]`, `replica.strike <ref> <code>`.
- `pull GET /v1/sync?<query> -> <n> rows` for every page, and `vault import push: …` for every import.
- `snapshot (VACUUM INTO) taken: vault …` and `server restored to <label> …: vault <before> -> <after>`.
- `  <label> <id>: vault <type rev hidden>; replica <type rev hidden gen strikes parked requeued>` for the lookups a lane names.
- After each sync, `  requests: …`, the requests of that sync in order (counts per path above 30).
- `ok|FAIL <what the lane checks>` lines.
- At the very end:
  - `device A replica meta: gen=… highest=… last=… diverged=… cursor=…`.
  - `device A rows outside generation <g>: <n>` with each one.
  - `device A replica vs vault per key (…)`, then one line per key: rev and kind on both sides, `same`, `DIFFERS`, or `skipped`. All keys up to 30; above that, the differing keys first.
  - `ok|FAIL device A: replica equals vault in rev and content: …`.
  - `ok|FAIL device A: replica fingerprint over <n> rows of generation <g>: stored …, recomputed …, equal: yes|NO`.
  - `device A pending(): {…}`.

The scenarios:

- `hide-after-backup` (You see, lane 1): L1 and a second lookup, snapshot, hide L1, erase the second, L2 and L3, restore, two syncs. Checks that L2 and L3 return, that the erase returns as a tombstone, that L1 stays `hidden=false` with no `POST /v1/changes` carrying it, and that the second sync compares `equal`.
- `behind` (lane 2): L1, snapshot, L2 and L3, restore, sync. Checks `again` with `highestBefore` above `head.rev`, and that the imports carry L2 and L3.
- `moved-past` (lane 3): device B signs in first. L1, snapshot, L2 and L3, restore, then device B looks up `swam` and syncs, so the server's head rev passes everything device A saw. Device A syncs. Checks `again` with `highestBefore <= head.rev` (the fingerprint, not the rev check), and that L2 and L3 return. Device B syncs and is compared too.
- `erase-stays` (lane 4): two lookups, snapshot, erase one, restore, sync. Checks a tombstone on both sides and the `POST /v1/changes` that carried the erase.
- `hide-lost` (lane 5): L1, snapshot, hide L1, restore, sync. Prints the sync's request log with `carries L1: yes|no` on each POST. Checks that nothing carries L1 and that both sides hold `hidden=false`.
- `twice` (lane 6): L1, snapshot, L2, restore, `--syncs-between <n>` syncs (default 2), restore to the same snapshot again, the next sync, a replica-vs-vault check, one more sync. `--syncs-between 1` and `--syncs-between 0` (two restores back to back) are the variants.
- `parked` (lane 7): L1, snapshot, L2 and L3, restore. The front answers 500 HTML to every `POST /v1/vault/import` whose body carries L2's id, alone or in a batch. `Meng.change` hides L1, which runs sync 1, then six more syncs. After each: `after sync <n>: L2 replica … strikes=<k> [parked error=internal]; …; pending {…}; vault L1 hidden=…`. Checks the park at five strikes, that L2 stays in the replica and not on the server, and that the hide of L1 lands. The final comparison skips L2's key and names it.
- `wait` (lane 8): L1, snapshot, L2. Offline, hide L2 (`queued`). Online, restore, then sync 1 with `POST /v1/vault/import` offline and sync 2 live. Prints `request order: …` with `[L2]` and `[the change]` tags. Checks that no `POST /v1/changes` leaves in sync 1, and that in sync 2 the change goes after the import that returned L2.
- `diverged` (lane 9): calls `skewReplicaDigest` from `@meng/store-idb` right before every `replica.compare`. One skew is not enough: `again` resets the digests and the re-pull rebuilds them clean. L1, then sync 1 (`again`, a re-pull from the start, the return, then the recheck in the same sync: `equal`, `pending().replica` is `diverged`), sync 2 and 3 (one pull each, no `again`). Then snapshot, L2, restore, and a sync that must still return `again` through the rev check and bring L2 back. The fingerprint line prints `(corrupted on purpose)` instead of failing.
- `crash-page` (lane 10): `--rows <n>` seeded lookups (default 600, so 1,200 entities and three pages), a pull, snapshot, L2 and L3, restore. The sync crashes right after the second `GET /v1/sync` of the re-pull returns, before that page is adopted: `sync after the restore: crashed after main:fetch`. Prints `after the crash: replica meta gen=… cursor=set; rows of generation …`. A new `Meng` on the same factory syncs twice. `first GET /v1/sync after the reopen asked ?cursor=…` shows that the pull resumed at the page the crash lost. `--crash-after` is refused for `restore`.
- `perf` (the perf box): `--rows <n>` seeded lookups (default 10,000), a pull, snapshot, `--lost <n>` more (default 1,000), a pull, restore. Times the one sync that re-pulls and returns: `restore sync: <ms> ms wall; …`, then `ok|FAIL restore sync wall time <ms> ms within the 30000 ms budget …`.

## Gotchas

- Sign in every device before the snapshot. A grant issued after the backup does not exist on the restored server.
- The server's `store` is a getter. A `createVault` built before a restore holds a closed store, so the drive builds a fresh one per seed.
- A seeded lookup with no answer brings a word, so `--rows 10000` is 20,000 entities and 40 pages. The restore sync reads 45 pages: one before the compare, 40 for the re-pull, and 4 for the recheck of the 2,000 returned rows. Importing a lookup makes its word at `learning`, so the device returns words before lookups and offers no lookup while a word is owed. So 1,000 lost lookups go back in ten `POST /v1/vault/import` of 200 rows: five of their words, then five of lookups. One measured run of the restore sync took 1,807 ms wall (budget 30,000 ms).
- While a returned row is owed and not yet parked, `returnRows` ends `reached` and step 4 is skipped. In `parked` the queued hide waits through syncs 1 to 4 and lands in sync 5, the sync that parks L2.
- In `parked`, `pending().unreturned` counts parked rows only. It reads 0 during the four strikes and 1 after the park, and `pending().replica` reads `complete` throughout.
- The cursor after a re-pull is the backup's head, so the sync after a restore pulls again the rows that came back through the import and the erase. `pulled=` is not zero there, and nothing changes.
- `diverged` needs the owner's test-only export. drive.ts looks it up at run time, so the file type-checks with or without it.
- `perf` seeds the vault before anything is timed, so the run takes far longer than the number it prints. Run it alone: drives side by side skew the wall time.
