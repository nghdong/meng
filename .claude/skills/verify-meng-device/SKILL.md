---
name: verify-meng-device
description: Drive the Meng device client (createMeng in packages/client over the IndexedDB store in packages/store-idb) the way the extension does, on a fresh fake-indexeddb with an in-process server and a loopback fake Anthropic, and capture proof. Use to verify a device-side change live, to run the device lanes (guest BYOK, guest quota, usage reports, switchBackend, sign-in, signed-in BYOK and the draft push, signed-in quota and the pull, the change queue and two devices, recovery after a server restore, sign-out and the start-up recovery of a cut sign-out, discarding a draft and erasing a saved lookup, an expired grant, the device export and the library reads), or when a claim about drafts, pageMarks, crashes, guest tokens or what leaves the device needs evidence beyond unit tests.
---

# Verify the Meng device client

The surface is the `Meng` interface of `@meng/client` that the extension calls: `lookup`, `pageMarks`, `history`, `discard`, `onChange`, `sync`, `switchBackend`, `change`, `pending`, `account.signIn`, `account.signOut`, and `exportPage`, `words`, `word`, `lookups`, `ignoreRules` and `config` ([features/export.md](features/export.md)).
`tests/device/drive.ts` builds it with the real `createMeng`, the real `openIdbStore` on a fresh `fake-indexeddb` factory, the real server in the same process served over real HTTP on 127.0.0.1, and `anthropicAt` pointed at a fake Anthropic on 127.0.0.1.
The server's own provider is the in-process fake of `tests/fakes/provider.ts`, so a quota lookup answers `chạy` whatever the word.
Only the provider, the dictionary source and Google are fakes. Nothing calls Anthropic or Google. Never give a run a real key.

All helpers live in `.claude/skills/verify-meng-device/bin/`. Paths below are from the repo root.
Each drive is its own process with its own factory, server port and temp folder, so drives never share state and two can run side by side.

## Launch

```sh
.claude/skills/verify-meng-device/bin/launch.sh
.claude/skills/verify-meng-device/bin/drive.sh "$MENG_EVIDENCE/<file>.txt" byok-guest
```

- `launch.sh` checks that bun is on `PATH` and installs the workspace if `fake-indexeddb` or the `@meng` links are missing. It prints `launch: ready bun=… head=…`. There is no long-lived instance.
- A drive is `bun tests/device/drive.ts <scenario> [flags]`. `drive.sh` runs it from the repo root with the environment emptied to `PATH` and a `TMPDIR` inside its run folder, so `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, `MENG_*` and `NODE_OPTIONS` from your shell never reach it. drive.ts reads no environment variable itself: the server config is pinned in `pinnedServerConfig` in `tests/device/steps.ts`. Bun does read some, so always drive through `drive.sh`: run by hand, `bun tests/device/drive.ts` inherits your shell, and with `HTTP_PROXY` or `HTTPS_PROXY` set its `fetch` goes through your proxy.
- Ready is the line `createMeng returned in <ms> ms, after 0 finished store or network steps`. The drive ends on its own; teardown is built in.
- The store opens on the first `Meng` call, and `session.recover` runs there before anything else, on every open. A drive with no session and no grant passes through it unchanged.
- `--server up` (default) starts the real server (`inProcessServer` in `tests/device/steps.ts`, behind a front that `--reply` sets) on a free port with `listen`, data in a temp folder; it prints `server up at http://127.0.0.1:<port>`. `--server down` points `backendUrl` at a port nothing listens on. `--server hang` accepts connections and never answers.
- Scenarios:
  - `byok-guest`: one lookup with the device key (flow D).
  - `quota-guest`: a guest with no key looks up on the project quota (flow C): a guest token from `POST /oauth/token`, then `POST /v1/lookups` as SSE.
  - `discard-late`: discard at the first streamed section, then let the stream end; `--discard-at` moves the discard. Prints `ok`/`FAIL the discarded lookup settles with not_found` and exits `1` on a FAIL.
  - `discard-replay`: the same place twice; discard the second lookup right after `lookup` is called, which would otherwise replay the first. `--discard-at` takes only the points a replay reaches: `start`, `reads.recall`, `local.dictionary`, `reads.item`. Any other point exits `2` with `--discard-at <step> is a step a replay never reaches`.
  - `marks`: two lookups on one page.
  - `recall`: the same place twice.
  - `usage-lost`: three BYOK lookups queue three usage reports; `POST /v1/usage` answers a 502 HTML page, the device syncs, then `/v1/usage` is live again and it syncs once more.
  - `switch-backend`: one BYOK lookup (a usage report), one quota lookup (a guest token and a draft), then `backendUrl` moves to another port and the device calls `switchBackend`.
  - `sign-in`: `--guest-drafts <n>` guest lookups (default 2), then `Meng.account.signIn` through the fake `AuthDriver` (`tests/fakes/auth-driver.ts`) and the fake Google of the server. See [features/sign-in.md](features/sign-in.md).
  - `byok-signed-in`: `--guest-drafts <n>` guest lookups (default 2, up to 200), sign in, then `--lookups <n>` signed-in BYOK lookups (default 1, 0 allowed), then `sync` until `--drafts-replies` is used up, and once more. See [features/byok-signed-in.md](features/byok-signed-in.md).
  - `quota-signed-in`: sign in, then `--lookups <n>` lookups on the quota with no key (flow A), then one `sync` (step 1, the pull). See [features/quota-signed-in.md](features/quota-signed-in.md).
  - `two-devices`, `sync-overlap`, `sync-html`, `sync-order`, `sync-park`, `sync-resend-drop`, `sync-guest-rule`, `sync-notice-all`, `sync-pull [--rows <n>]`: sync steps 3 and 4 and two devices of one account, one scenario per sync lane. Each ends with `ok|FAIL <device>: replica equals vault in rev and content`. See [features/sync.md](features/sync.md).
  - `sign-out`: sign in, one saved lookup, `--pending <n>` unsent drafts, then `Meng.account.signOut`, one lane flag per sign-out lane. Each ends with `ok|FAIL <pass condition>`. See [features/sign-out.md](features/sign-out.md).
  - `discard`: sign in, one BYOK draft whose push does not leave, `Meng.discard`, then `sync`, one lane flag per discard lane; `--guest` stays a guest. Each ends with `ok|FAIL <pass condition>`. See [features/discard.md](features/discard.md).
  - `expired`: sign in, one saved lookup, one unsent draft and one queued change; the server revokes the grant; a new `Meng` wakes over the same IndexedDB and secrets and syncs into `session_expired`, then a BYOK and a quota lookup. One lane flag per expired-grant lane. Each ends with `ok|FAIL <pass condition>`. See [features/expired.md](features/expired.md).
  - `restore --scenario <name>`: the server goes back to a `VACUUM INTO` snapshot between steps, one name per restore lane: `hide-after-backup`, `behind`, `moved-past`, `erase-stays`, `hide-lost`, `twice [--syncs-between <n>]`, `parked`, `wait`, `diverged`, `crash-page [--rows <n>]`, `perf [--rows <n>] [--lost <n>]`. Each prints every `replica.compare` verdict and ends with the replica against the vault per key, the fingerprint and `pending()`. See [features/restore.md](features/restore.md).
- Flags:
  - `--payer byok|quota`: who pays for the lookups of `byok-guest`, `discard-late`, `discard-replay`, `marks`, `recall`. `quota-guest` is always `quota`.
  - `--reply live|in-progress|already-processed|html-502|cut|shutting-down|proxy-504|new-key`: what the server's front does with `POST /v1/lookups`.
    - `in-progress`: a request with the same body is still running.
    - `already-processed`: one has finished.
    - `html-502`: a proxy page.
    - `cut`: the stream ends after its first chunk.
    - `shutting-down`: the server has been told to stop.
    - `proxy-504`: the request reaches the server and runs to the end, but a proxy answers the device with an HTML 504 before the stream opens.
    - `new-key`: one lookup, then the server's signing key changes, then the next lookup.
  - `--lookups <n>`: `quota-guest` looks up n different words, 1 to 14.
  - `--sweep-after <minutes>`: after the lookups, open the device again on the same factory with its clock that many minutes later, and `sync`.
  - `--client-version <v>`: the `meng-client` version (the server wants at least 1.0.0).
  - `--keep-db <file>`: copy the server's sqlite file there at the end, for `bin/ledger.sh`.
  - `--first-run`: no database before createMeng.
  - `--crash-after <step>`, `--report-usage on|off`, `--ai-for-words on|off`, `--text <word>`, `--delay-ms <ms>`.
  - `--discard-at section|start|<step>`: for `discard-late` and `discard-replay`. `start` is right after `lookup` is called; a step name is just before that step. Never `store.open`.
  - `--requests`, `--dump`.
  - `sign-in` only: `--as <name>` (the Google account, default `alice`), `--running` (sign in at the first section of one more lookup, paid per `--payer`), `--switch-during` (while the sign-in window is open, move `backendUrl` to a second listening server and call `switchBackend`), `--then-as <name>` (sign in again as another account), `--old-replica` (seed one replica row with no session first). Other scenarios refuse these four.
  - `quota-signed-in` only: `--sign-out-between` (the real store's `session.beginSignOut` right after `drafts.finish`, before `replica.adopt`), `--other-device` (a second device of the same account looks up the same place first), `--expire-access` (rotate the server's signing key before the lookup), `--personal-units <n>` (`MENG_PERSONAL_UNITS_PER_DAY`), `--no-project-key` (no `ANTHROPIC_API_KEY` on the server), `--adopt <n>` (write n lookups into the vault on the server, then a first pull). Other scenarios refuse these.
  - `sign-out` only: `--pending <n>`, `--leftover keep|discard|none` (the first `signOut` call), `--then keep|discard|none` (a second call when the first stops to ask, default `keep`), `--then-sign-in <name>` (Y signs in after the sign-out; also Y's name in lanes 5, 6, 7, 9, default `bob`), and at most one of `--open-draft`, `--late-lookup`, `--late-pull`, `--hung-sync`, `--secret-race`, `--crash-leaving`, `--other-secret`, `--revoke-offline`. Other scenarios refuse these.
  - `discard` only, at most one: `--upload-landed` (the push reaches the server, its answer is lost), `--erase-first` (the push is stuck on the network until after the erase), `--discard-stream` (a quota lookup discarded while the server's provider waits after its first chunk), `--second-device`, `--crash-between` (the discard transaction cut between the delete and the enqueue, then a crash right after a whole one), `--page` (three erases found through `HistoryQuery.page`, while offline), `--ledger` (with `--keep-db`), `--guest`, `--offline`. Other scenarios refuse these.
  - `expired` only, at most one: `--marks`, `--byok-draft`, `--quota-refused`, `--same-account`, `--other-account`, `--no-secret` (no revoke; the secret is gone before the wake), `--late-answer` (the answer of an old-grant exchange held across a new sign-in), `--old-backup` (a restore to a backup taken before X's grant), `--sign-out-pending`. `--then` and `--then-sign-in` also work here, for lanes 6 and 10. Other scenarios refuse these.
  - `byok-signed-in` only: `--drafts-replies <offline|status,...>` (the replies of the next `POST /v1/drafts` requests, faked in front of Meng with an HTML body), `--reserved` (a `reserved` ledger row for the first signed-in lookup), `--replayed` (a second device of the same account, AI for words off, looks up the same place), `--vault-bytes <n>`, `--resend`. `--crash-after` also takes `fetch /v1/drafts`, a step with its subject.
- `bun tests/device/drive.ts` with no scenario prints the list.

## Doctor

```sh
.claude/skills/verify-meng-device/bin/doctor.sh
```

It drives `byok-guest --server down --first-run`, which needs no server, and checks that the lookup settles with `result=explained` and that `requests to meng: attempted=0 completed=0`. It prints `doctor: ok createMeng returned in … ms` or `doctor: FAIL <why>`.
Run it first, and again after any drive that looks wrong.

## Drive

What a drive prints, line by line, in this order:

- `createMeng returned in <ms> ms, after <n> finished store or network steps`. Steps are counted by `freeRun` in `tests/device/steps.ts`.
- `lookup <id> "<text>" on <url>`, then each event: `event dictionary entry=…`, `event section <key> +"…"`, `settled <id> at=device draft=<open|ready|rejected> result=<explained|reused|none> answer=… recalled=<replay|reuse|none> error=<code|none>`.
- `crashed after <thread>:<step>` when `--crash-after` fired. `explain-done` means `drafts.finish`, the step right after the provider's last event.
- Step names:
  - `store.open`, `drafts.sweep` (right after the open, and at each `sync`).
  - `reads.recall`, `drafts.open`, `ai.send`, `ai.next`, `drafts.finish`, `usage.push`, `reads.item`.
  - `local.dictionary`, `dictionary.lookup`, `local.put`.
  - `fetch` (a request to Meng leaves; the first of a quota lookup is the token request), `fetch.read` (one read of a response body).
  - `usage.take`, `usage.clear`.
  - `session.signIn`, `session.beginSignOut`, `session.endSignOut`, `session.recover`, `session.expire`, `session.current`, `drafts.discard`, `drafts.ready`, `drafts.settle`, `drafts.strike`, `drafts.resend`, `replica.state`, `replica.adopt`, `replica.compare`. The sign-in window's own requests (`/oauth/authorize`, the Google callback) do not go through `freeRun`; the code exchange is a `fetch` step.
- `rotated the server signing key …` for `--reply new-key`. `usage rows <n> …` and `sync <label>: pulled=… pushed=… reachable=…` for `usage-lost`. `before switchBackend: …` and `after switchBackend: guest token …, usage rows …, RemoteConfig …, drafts …` for `switch-backend`. `drafts before the sweep: <statuses>`, `opened the device again …` and `sync <n> minutes later: …` for `--sweep-after`. For `sign-in`: `before sign-in: session …, draft owners […], usage rows <n>, replica lookups <n>`, `signIn <label>: signed_in|refused|crashed|threw: …`, then `after sign-in: session …`, `secrets …` (the secret itself is never printed, only `held`), `draft owners […], guest drafts <n>, …`, `history …`, `pageMarks …`, `onChange since signIn was called: …`, and `requests to meng since the start: pulls <n>`. `--then-as` adds `device data unchanged by the second sign-in: yes|NO; secrets unchanged: yes|NO` and the revoke requests; `--switch-during` adds `second server access log: <n> requests`. For `byok-signed-in`: `drafts push <n>: <status>, vault lookups after it <n>, body <the first 240 characters>` for each `POST /v1/drafts`, or `offline` or `<status> with an HTML body` for a faked reply; `after the send right after the lookup: draft <status=… attempts=… error=…|none>`; `pageMarks before any sync: …`; `sync round <n>: …` with the first lookup's draft after it; then `vault lookups <n>, distinct <n>, each sent draft once: yes|no, saved in id order: yes|no`, a receipt and ledger line per saved lookup, `byok ledger rows today: …`, and `drafts pushes <n>; requests to meng carrying the device key anywhere (URL, header, body): <n>`.
- For `quota-signed-in`: `after the lookup: draft <…|none>, replica row <…|none>` per lookup, `provider calls on the server during these lookups: <n>` (the server's fake provider), `token exchanges with the grant secret during these lookups: <n>; lookup requests [<status> …]`, `ledger on the server: <id>=<outcome> …; vault holds <n> of them`, then `sync after the lookups: …` (or `crashed after …: before any sync, draft …` and `sync on a new Meng after the crash: …`) with each lookup's draft and replica row. `--other-device` adds the second device's `signIn` and `lookup` lines and `this device has not synced since: replica lookups <n>, vault lookups <n>`. `--adopt` adds `wrote <n> lookups …` and `the pull took <ms> ms, …; replica lookups <n>`. `--sign-out-between` adds `between drafts.finish and replica.adopt: session.beginSignOut on the real store returned user=…`. Its last line, after the reopened-store lines, is `replica fingerprint over <n> rows: stored {…}, recomputed from the rows {…}, equal: yes|NO`.
- For `sign-out`: a five-line state block (`session …`, `replica rows …; meta keys […]`, `drafts by owner: …`, `changes <n>, local <n>, usage <n>`, `secrets …`) after each step, `<label>: signOut(…)` and `signOut returned signed_out|leftovers drafts=<n> changes=<n>|crashed|threw: …`, and `device A session.beginSignOut|endSignOut|recover(…) -> …` and `replica.adopt user=… rows=… -> true|false` for each of those store steps. Accounts print as `X(alice)` and `Y(bob)`. `held: …` and `released: …` mark a held `GET /v1/sync`; `bearer=` is the `sub` of the access token a request carried.
- For `discard`: `before the discard: draft …; server <missing|lookup rev=… hidden=…|lookup.erased rev=…>`, `after the discard: draft none; erases queued for <id>: <n>`, `changes push: [lookup.erase …] -> <status> …`, and `at the end: server … (live lookups with this id <n>, tombstone yes|no); replica …; draft …; erases queued <n>`. `lost: …` and `late: …` mark a `POST /v1/drafts` whose answer was lost or that reached the server late; `server: the provider sent its first chunk and now waits` and `ledger … reserved|completed units=<n>` mark `--discard-stream`.
- For `expired`: the `sign-out` state block after each step, `token exchange with the grant secret -> <status> <ok|code>` for each exchange (never the body), `device A after the wake session.expire|signIn|recover(…) -> …`, then `device dump before the wake -> after it, store by store:` with one `<store>: <n> -> <n> rows, unchanged|CHANGED` line per store and `session: … expired false -> true, every other field unchanged|CHANGED`, and `pending(): session <none|active|expired>, …`. A quota lookup adds `during the quota lookup: requests that left the device for meng: …; the server's request log: …; provider calls on the server <n>`.
- Then, after closing the old connection and reopening the store over the same factory (`reopened the store … session <user=… | none>`): `drafts <n>` with each draft and its `owner=`, `pageMarks <pageKey> <n> marks`, `history <n> items`, `onChange <n> notices: …`, `usage rows <n>`.
- `guest token <none|yes (for <origin>)>`. The token itself is never printed.
- `requests to meng: attempted=<n> completed=<n>`, then `token requests <n> [<status> …]`, `lookup requests <n> [<status> …]`, `usage requests <n> [<status> …]`, `sign-in requests: authorize <n>, callback <n>, revoke <n>`. Then `requests to the provider: <n>, carrying the device key: <n>`, `requests elsewhere: <n>`, `dictionary calls <n>`. The counts come from a wrapper on the global `fetch`.
- `kept the server database at <file>` with `--keep-db`.
- `--requests` adds `request <method> <origin><path> x-api-key=<the device key|another key|none>` for each request as it leaves, and `response <method> <path> <status> <content-type>`. `--dump` prints every row of every object store.
- `recall` adds `ok` or `FAIL` lines for the replay and the provider call count, and exits `1` on a FAIL. `discard-replay` adds one such line: the discarded second lookup settles with its own id and `not_found`.

The feature recipes are in [features/README.md](features/README.md). Read the index, then the feature file.

The interleaving check is separate: `bun tests/device/explore.ts --quick` runs the explorer and prints `<runs> runs (…), <n> violations`. `--only=<text>` runs the scenarios whose name holds that text. The signed-in scenarios (those that set `signedIn` or `recover`) end with one more sync on a fresh `Meng` and compare the replica with the vault. So is the perf probe, `bun tests/device/perf.ts` (flow D), `bun tests/device/perf.ts --quota` (flow C: 300 quota lookups after 30 warm-up) or `bun tests/device/perf.ts --push` (100 pushes of 50 drafts after 10 warm-up), which prints one `PASS` or `FAIL` line per budget. Record either with `bin/record.sh`.

## Evidence

- Evidence goes in `$MENG_EVIDENCE`, default `/tmp/meng-evidence/verify-meng-device/`. A lane writes its named file there, for example `$MENG_EVIDENCE/l2-server-down.txt`.
- `bin/drive.sh <file> <scenario> [flags]` appends the command line with the head SHA, the full output and the exit code, and prints the same. Its last line counts what the run left in its `TMPDIR`; anything left turns the line into `FAIL: the run left <n> temp entries` and the exit code into `1`. `bin/record.sh <file> <command> [args]` does the same for any other command.
- Both pass the text through `bin/redact.sh`. drive.ts never prints its key: it writes `<device key>`, and the per-run key is random.
- Prove the user path: the `Meng` methods the extension calls, never a store method called by hand. Capture the action and the state after it: the event lines, then the reopened store's drafts, pageMarks and history. A claim about what left the device cites the `requests …` lines.

## Cleanup

```sh
.claude/skills/verify-meng-device/bin/cleanup.sh
```

`drive.sh` and `export.sh` delete their run folder when bun exits, and drive.ts deletes its server data folder on exit and on SIGINT, SIGTERM and SIGHUP.
`cleanup.sh` is for an interrupted run. A run folder `/tmp/meng-verify-device/<id>` is named after the pid of its `drive.sh` or `export.sh`. With no argument, it cleans only runs whose script is gone, and prints `cleanup: kept …` for a drive still running, so a drive in another terminal is safe. `cleanup.sh <id>` cleans that run even while it runs.
To clean a run, it signals only the pid recorded in its `drive.pid`, and only while that pid runs `tests/device/drive.ts` or `bin/export.ts`, then removes the folder. It never touches `$MENG_EVIDENCE`. Never kill by process name.

## Helpers

| Script | Use |
|---|---|
| `bin/launch.sh` | check bun and install the workspace |
| `bin/doctor.sh [evidence file]` | one no-server scenario; `doctor: ok` or `doctor: FAIL` |
| `bin/drive.sh <evidence file> <scenario> [flags]` | one scenario with an emptied env, appended to evidence |
| `bin/record.sh <evidence file> <command> [args]` | append any command and its output to evidence |
| `bin/redact.sh` | blank keys, bearer tokens and grant secrets on stdin |
| `bin/quota-signed-in.sh [evidence folder]` | lanes 2 to 10 of [features/quota-signed-in.md](features/quota-signed-in.md), each into its own file; one `pass` or `FAIL` line per lane |
| `bin/sign-out.sh [evidence folder]` | the "You see" drive and lanes 1 (head half) to 10 of [features/sign-out.md](features/sign-out.md), each into its own file; one `pass` or `FAIL` line per lane |
| `bin/discard.sh [evidence folder]` | the "You see" drive and lanes 1 (head half) to 10 of [features/discard.md](features/discard.md), each into its own file under `discard/`, lane 8 also through `ledger.sh`; one `pass` or `FAIL` line per lane |
| `bin/expired.sh [evidence folder]` | the "You see" drive and lanes 1 (head half) to 10 of [features/expired.md](features/expired.md), each into its own file under `expired/`; one `pass` or `FAIL` line per lane |
| `bin/restore.sh [evidence folder]` | the restore chain of lane 1 and lanes 2 to 10 of [features/restore.md](features/restore.md), each into its own file; one `pass` or `FAIL` line per lane |
| `bin/export.sh <evidence file>` | `Meng.exportPage` through `exportFile` (guest, before and after the first pull, offline) and the library reads; one `ok` or `FAIL` line per check |
| `bin/ledger.sh <kept db file>` | the server's ledger rows and the count of lookup rows, read-only, from a `--keep-db` copy |
| `bin/cleanup.sh [run id ...]` | stop drives whose `drive.sh` is gone (or the named runs), remove their folders, keep evidence |
