# Meng system design, v1

> Source of the "Constraint" and "Proposal" rows: [product brief](https://claude.ai/artifact/MQyQufh6Qk9ZDKXv8mCecY).

**The server is the only full vault. A device keeps a replica and the things that have not reached the server yet.**

The **vault** is the store of one account. It holds lookups, lemmas, dictionary entries, and ignore rules. Every write rule of the vault lives in the `@meng/core` package and runs only on the server. The extension keeps a **receive-only replica** in IndexedDB, so underlines and hover work without the network. Next to the replica sit the things that have not reached the server: drafts, queued changes, and a few device-only entries.

A guest has no vault. Each guest lookup is a **draft** on the device, which holds what was captured from the page and the AI's answer. A draft is enough to save, underline, hover, and export to a file. When the guest signs in, one transaction attaches every draft on the device to the account. The drafts then go up to the server by the same path a BYOK lookup takes. For a guest, the server still builds the prompt, calls the AI, and writes the ledger, but it saves no text.

A "Constraint" is a hard rule. A "Proposal" may be kept, changed, or replaced, with the reason recorded in [decisions.md](design/decisions.md).

## Document map

The docs keep only what the code cannot tell you. The signatures of every port are real `.ts` files, and the docs point at them instead of copying them. A doc comment there states only a contract that no type, name, test or design document states. Two steps of `bun run check` keep the docs and the code in agreement.

- `tools/check-docs.ts` fails on any of these: a link to a file that does not exist, a section or a test that is mentioned but does not exist, a backticked name that is not in the code, a name in the "Signatures" table that the linked file does not export, or a package table in section 2 that disagrees with `package.json`. A backticked name that starts with a capital letter must be an export. Any other backticked name must appear in the code of a `.ts` file, as an identifier or inside a string. Comments do not count as code, and neither do the planted faults in `tools/check-tools.ts`.
- `tools/check-tools.ts` plants each kind of fault above, and each kind of import that section 2 forbids, then checks that the checkers report exactly that fault. A checker that misses a planted fault fails `bun run check`.

| To learn | Read |
|---|---|
| What the system does and does not do, what the data looks like, which invariants must hold | this file |
| Endpoints, HTTP conventions, accounts | [design/api.md](design/api.md) |
| How each flow runs, with diagrams | [design/flows.md](design/flows.md) |
| Why each choice was made, what was rejected, what is still open | [design/decisions.md](design/decisions.md) |
| Which tests must exist | [design/tests.md](design/tests.md) |

| Signatures | File |
|---|---|
| `sayOf`, `saidOf`, `SAY_URL`, `SAY_FEATURE` | [`packages/domain/src/say.ts`](../packages/domain/src/say.ts) |
| `Capture`, `Lookup`, `LookupDraft`, `Entity`, `ChangeBody`, `ImportEntity`, `ERRORS`, `LIMITS`, `deriveKeys`, `pageKeyOf`, `entityStamp`, `entityBytes` | [`packages/domain/src/model.ts`](../packages/domain/src/model.ts) |
| `decideRecall`, `assignLemma`, `reduceChange`, `mergeImported`, `replacesEntry`, `ignoreRulesFor`, `bestPerPlace` | [`packages/domain/src/rules.ts`](../packages/domain/src/rules.ts) |
| `ReportDraft`, `ReportReceipt`, `ReportDetail`, `ReportImage`, `REPORT_LIMITS`, `reportImageTypeOf` | [`packages/domain/src/report.ts`](../packages/domain/src/report.ts) |
| `HELD_KEY`, `HeldKeyStatus`, `HeldKeyView`, `HeldKeyDeposit`, `HeldKeyChange`, `heldSecretProblem` | [`packages/domain/src/held.ts`](../packages/domain/src/held.ts) |
| `GROUP`, `GroupStatus`, `LedGroup`, `JoinedGroup`, `GroupInvite`, `GroupDraft`, `GroupChange`, `GroupJoin`, `cleanName`, `maskEmail` | [`packages/domain/src/group.ts`](../packages/domain/src/group.ts) |
| `LibraryReads`, `SyncPage`, `VaultHead`, `LookupEvent`, `DraftVerdict`, `ImportResult`, `ExportPage`, `UsageReport`, `SentenceDraft`, `SentenceTranslation`, `RemoteConfig`, `AdminOverview`, `AdminUser` | [`packages/domain/src/views.ts`](../packages/domain/src/views.ts) |
| `Store`, `Tx`, `VaultTx`, `Reads` | [`packages/core/src/store.ts`](../packages/core/src/store.ts) |
| `Vault`, `VaultRules`, `createVault`, `commitDraft`, `pullPage` | [`packages/core/src/vault.ts`](../packages/core/src/vault.ts) |
| `runLookup`, `openGate`, `closeGate`, `takeLane`, `leaveHeldLane`, `giveBack`, `GuestAllowance` | [`packages/core/src/lookup.ts`](../packages/core/src/lookup.ts) |
| `translateSentence` | [`packages/core/src/translate.ts`](../packages/core/src/translate.ts) |
| `LedgerTx`, `chargesOf`, `poolLimits`, `heldLimits`, `groupLimits`, `reserve`, `settle`, `release`, `closeStale`, `recordByok`, `recordGuestUsage` | [`packages/core/src/billing.ts`](../packages/core/src/billing.ts) |
| `HeldKey`, `HeldTx`, `HeldReads`, `KeySealer`, `HeldLane`, `depositHeldKey`, `changeHeldKey` | [`packages/core/src/held.ts`](../packages/core/src/held.ts) |
| `KeyGroup`, `Membership`, `GroupsTx`, `GroupReads`, `createGroup`, `joinGroup`, `removeMember`, `stopGroup`, `resumeGroup`, `groupStatus`, `groupInvite` | [`packages/core/src/group.ts`](../packages/core/src/group.ts) |
| `AccountsTx`, `Grant`, `quotaKeyOf`, `userIdOf` | [`packages/core/src/accounts.ts`](../packages/core/src/accounts.ts) |
| `ReportsTx`, `ReportReads`, `StoredReport`, `fileReport`, `withdrawReport`, `senderOf` | [`packages/core/src/reports.ts`](../packages/core/src/reports.ts) |
| `ActivityTx`, `ActivityReads`, `ActivityCounts`, `ActivityCounter`, `ActivityFlush`, `ActivityKeys`, `periodsOf`, `daysOf` | [`packages/core/src/activity.ts`](../packages/core/src/activity.ts) |
| `AdminReads`, `AdminWindow`, `adminWindow`, `periodOfRange`, `adminOverview` | [`packages/core/src/admin.ts`](../packages/core/src/admin.ts) |
| `buildPrompt`, `contractOf`, `parseAnswer`, `ExplainEvent` | [`packages/prompt/src/index.ts`](../packages/prompt/src/index.ts) |
| `ProviderAdapter`, `explain` | [`packages/providers/src/index.ts`](../packages/providers/src/index.ts) |
| `Routes`, `BATCH`, `chunk`, `parseRequest`, `readResponse` | [`packages/wire/src/index.ts`](../packages/wire/src/index.ts) |
| `openSqliteStore`, `backupSqlite`, `checkIntegrity`, `MIGRATIONS` | [`packages/store-sqlite/src/index.ts`](../packages/store-sqlite/src/index.ts) |
| `openIdbStore`, `dumpIdbStore`, `seedReplica`, `openRecentFiles` | [`packages/store-idb/src/index.ts`](../packages/store-idb/src/index.ts) |
| `Meng`, `MengLibrary`, `PageMarks`, `MarkView`, `HistoryItem`, `PendingSummary`, `exportFile`, `importFile` | [`packages/client/src/index.ts`](../packages/client/src/index.ts) |
| `createMeng`, `DeviceStore`, `DeviceSession`, `AuthDriver`, `PrefsDriver`, `DictionaryPort` | [`packages/client/src/extension.ts`](../packages/client/src/extension.ts) |
| `createWebMeng` | [`packages/client/src/web.ts`](../packages/client/src/web.ts) |
| `ServerDeps`, `createApp`, `authenticate`, `run`, `COMMANDS`, `RATE_LIMITS`, `FEATURES` | [`apps/server/src/app.ts`](../apps/server/src/app.ts) |
| `heldLane`, `heldRoutes`, `checkSealer`, `HeldParts` | [`apps/server/src/held.ts`](../apps/server/src/held.ts) |
| `groupRoutes` | [`apps/server/src/group.ts`](../apps/server/src/group.ts) |
| `kmsSealer`, `KMS_KEY_NAME` | [`apps/server/src/kms.ts`](../apps/server/src/kms.ts) |
| `LookupAlarm`, `LookupOutage`, `OutageTeller`, `cloudLogTeller` | [`apps/server/src/alarm.ts`](../apps/server/src/alarm.ts) |
| `agentRoutes`, `AGENT_PATHS`, `AgentLogin`, `AgentHost` | [`apps/server/src/agent.ts`](../apps/server/src/agent.ts) |
| `TOOLS`, `readToolCall`, `readRegistration`, `readAgentTokenRequest`, `readRpc`, `MCP_VERSIONS` | [`packages/wire/src/agent.ts`](../packages/wire/src/agent.ts) |
| `guestNetworks` | [`apps/server/src/guests.ts`](../apps/server/src/guests.ts) |
| `ServerConfig`, `ENV`, `parseConfig` | [`apps/server/src/config.ts`](../apps/server/src/config.ts) |
| `Surface` | [`apps/extension/src/content/surface.ts`](../apps/extension/src/content/surface.ts) |
| `ExtensionPrefs`, `ContentRequest`, `BackgroundNotice`, `PageCall`, `PanelRequest`, `PageState`, `ReportOpening`, `LookupSnapshot`, `ErrorLogEntry` | [`apps/extension/src/protocol.ts`](../apps/extension/src/protocol.ts) |

Three parts of the extension have no type of their own in the table above, so they are listed here. The PDF viewer is [`apps/extension/src/pages/viewer.tsx`](../apps/extension/src/pages/viewer.tsx). The dictionary source that the extension calls directly is `dictionaryPort` in [`apps/extension/src/background/dictionary.ts`](../apps/extension/src/background/dictionary.ts). The implementations of `AuthDriver` and `PrefsDriver` on the Chrome API are `chromeAuth` and `chromePrefs` in [`apps/extension/src/background/drivers.ts`](../apps/extension/src/background/drivers.ts).

---

## 0. Scope of v1

v1 does five things:

1. Look up a word or a passage on a web page or in a PDF, with streaming. The user makes two independent choices: who pays for the AI (the project's quota or their own key, BYOK), and whether to sign in. A signed-in user may also keep an Anthropic key at Meng, which then pays for their lookups on every device (section 3.6).
2. Save lookups, and underline them again when the page is reopened, even offline.
3. Sync. For a signed-in user, a lookup made on device A shows up when the same page is opened on device B.
4. Webapp. A signed-in user opens a web page to view and search their data on the server, erase lookups, and download the data as a file.
5. AI connector. A signed-in user adds the server's `/mcp` address to their own AI, such as Claude or ChatGPT. The AI reads their words and lookups over MCP to quiz and explain. It changes nothing. The server calls no AI for it ([api.md](design/api.md), "AI clients").

Two intentions guide the choices below:

- **No lock-in to the project's key.** BYOK calls the AI provider directly in every mode.
- **No lock-in to the project's server.** There are three ways out: not signing in (the data stays on the device, with the basic features), self-hosting (one container), and an export file that any instance can import. The invariant that comes with it is that a guest on BYOK can look up, save, underline, and export while the server does not answer, even on the first run.

| User | On the device | Features |
|---|---|---|
| Guest | drafts, dictionary entries, ignore rules | look up, save, reuse an earlier lookup, underline, hover, the lookups of the open page in the side panel, discard a lookup, turn off underlines on a page or on every page of a host, export a file |
| Signed in | the vault replica, what is waiting to be sent | adds grouping by lemma, word status, sync, the webapp, importing a file |

**Not built.** v1 does not have these:

- Review: schedules, grading, a due list, rescheduling. `tools/boundaries.ts` already forbids core and the server from importing a review scheduling package.
- An AI that changes the vault in any way (word status included), or reads a word's status or the full address of a page. The AI connector has one scope in `AGENT_SCOPES` and three read-only tools in `TOOLS`.
- Client ID Metadata Documents for AI clients. They register through dynamic client registration instead.
- Undo.
- Merging lemmas ("ran" into "run"). The `lookup.lemma` change sets the lemma of one lookup.
- Full features for guests (lemmas, word status), which would need core to run in the extension. A user who needs full features without the project's server self-hosts.
- Importing a file onto the device while signed out.
- "Sign in for quota, but this device sends no content". The v1 server rejects every unknown request field, so it never silently saves what a client asked it not to save.
- Mobile, and lookups in the webapp.
- A history screen in the extension. `Meng.history` returns a time-ordered history with search and a page filter, and only the webapp shows one, to a signed-in user.
- A control that fixes a lemma, a control that hides a lookup, and a list of ignore rules. `Meng.change` accepts `lookup.lemma` and `lookup.hidden`. The webapp sends `lookup.hidden` only to show again a lookup an older version hid. The screens send `ignore.rule` (the side panel) and `lookup.erase` (the webapp), and the extension erases through `Meng.discard`.
- Twenty-two methods of the extension's `Meng`: `importEntities`, `budget`, `account.delete`, `account.grants`, `account.revokeGrant`, the `heldKey` methods but `heldKey.status`, the `group` methods but `group.status` and `group.leave`, and the five `admin` methods (`admin.overview`, `admin.users`, `admin.reports`, `admin.report`, `admin.reportImage`) throw `not implemented`. The webapp's `Meng` has all twenty-two; the `admin` methods answer only the accounts that `MENG_ADMIN_EMAILS` names ([api.md](design/api.md), "The admin page"). The extension's `account.me` asks `GET /v1/me` with the session's token, or with the guest token on a device with no session, so Options can show the lookups left.
- Top-ups, and paying for someone else. The v1 client reads `Receipt.payer` as an open list (`Open`), so a new payer does not break sync.
- A budget in USD. v1 caps spending with a monthly unit cap (`QuotaConfig.projectPerMonth`) and publishes the amount used at `GET /v1/budget`.
- Running on Cloudflare.

---

## 1. Three rules, commands, self-hosting

```bash
bun install
bun run check            # eslint (including import boundaries) · root tsc · typecheck of each package · self-test of the checkers · docs match the code
bun run test             # bun test on packages/*/test, apps/*/test and tests
```


Three rules are enough to make a correct change without reading the whole repo:

1. Application code talks only to `Meng` or `MengLibrary` (client), or to `Vault`, `runLookup` and `translateSentence` (server). Server routes also read through `Store.read` and `pullPage`, because a read has no write rule to uphold. Five groups of routes write directly with one `Store.write`, because they do not touch the vault. Accounts and sessions write through `Tx.accounts`, the held key routes write through `Tx.held`, the group routes write through `Tx.groups`, `POST /v1/usage` writes through `recordGuestUsage`, and the report routes write through `fileReport` and `withdrawReport`. Outside the routes, `serve` writes the active people counts through `App.flushActivity`. No file outside `store-sqlite` writes SQL, no file outside `store-idb` opens IndexedDB, and no file outside `@meng/wire` knows the JSON shape on the wire.
2. To add a fact that can change, such as word status or hidden, add a branch to `ChangeBody` in `@meng/domain`. The compiler leads you to exactly the two other places, because both are exhaustive `switch` statements: `reduceChange` and the codec of `@meng/wire`.
3. To add a table, a column, or an index on the server, append an element to the end of `MIGRATIONS` in `store-sqlite`. To add an object store or an index on the device, add it in `store-idb`, and only add. Do not edit a released migration.

**One call site for every combination.** The content script and the popup do not know whether the user is on quota or BYOK, or whether they are signed in:

```ts
// apps/extension/src/background: the only place that holds Meng
const meng = createMeng({ store: openIdbStore, auth: chromeAuth(), prefs: chromePrefs(), dictionary: dictionaryPort(config, sources), providers: { anthropic: anthropicAdapter, google: googleAdapter } });

for await (const event of meng.lookup(capture)) port.postMessage(event);          // look up, streamed
reply(await meng.pageMarks(page, { details: false })); void meng.sync({ maxAge: 30_000 });   // underlines: answer from the device at once, then pull in the background
meng.onChange((notice) => broadcast({ type: 'marks_changed', pages: notice.pages }));   // to every tab and every extension page
```

```ts
// apps/web: static files served by the server itself, on the same origin as /v1
const meng = createWebMeng({ baseUrl: location.origin });
const page = await meng.words({ cursor: null, limit: 50, sort: 'recent' });
```

`createMeng` returns at once. It waits for neither the network nor the store, and it reads `DevicePrefs` on every lookup, so changing the key or turning the AI off in Options takes effect on the next lookup.

**Self-hosting.** One container, one volume. The server is one Bun process running Hono. It reads and writes one SQLite file through `bun:sqlite` in WAL mode. It needs no Postgres, no Redis, and no queue. The same container serves the webapp at `MENG_PUBLIC_URL`. Each data file has exactly one server process.

```bash
docker run -d --name meng -p 8787:8787 --stop-timeout 40 \
  -v meng-data:/data -v meng-backup:/backup \
  -e MENG_PUBLIC_URL=https://meng.example.org -e MENG_SIGNING_KEY=… \
  -e GOOGLE_CLIENT_ID=… -e GOOGLE_CLIENT_SECRET=… \
  -e ANTHROPIC_API_KEY=… -e MENG_PROJECT_UNITS_PER_MONTH=20000 \
  -e MENG_TRUSTED_PROXY_HOPS=1 -e MENG_EXTENSION_IDS=… \
  ghcr.io/nghdong/meng-server
```

- **Configuration.** `ENV` in [`config.ts`](../apps/server/src/config.ts) lists every environment variable, which ones are required, and the default of each. Without `ANTHROPIC_API_KEY`, the instance serves only BYOK. Without `MENG_KMS_KEY`, it holds no keys of its users and the webapp offers none (section 3.6). With the key but without `MENG_PROJECT_UNITS_PER_MONTH`, the server does not start, because the spending cap never defaults to unlimited. `MENG_TRUSTED_PROXY_HOPS` is also required, even when it is 0. A wrong guess puts every client in one rate-limit bucket. `MENG_EXTENSION_IDS` holds the ids of the extensions that may sign in. It is required until the extension has a Chrome Web Store id, because `DEFAULT_EXTENSION_IDS` is empty. `MENG_ALERT_LOG` names a log of Google Cloud Logging that hears when lookups on the project's own key stop working (`LookupAlarm`); without it nobody is told.
- **Storage.** Each vault takes at most `MENG_VAULT_BYTES`, 256 MiB by default. The size of a lookup includes the raw text `raw` that the server keeps next to the AI answer. That cap holds about 60,000 lookups of an average 4 KB. The cap stops one account from filling the disk of the whole instance. `MENG_LOOKUPS_KEPT` (0 by default, which keeps every lookup) caps the number of live lookups of an account. Past it, each write that saves a lookup, whether a draft, a quota lookup or an import, erases the oldest lookups in the same transaction, at most `TRIM_PER_WRITE` of them. Oldest goes by `LookupIndex.keptAt`, then by id: the server clock for a lookup that `runLookup` runs, and for a pushed draft or an imported lookup its `capturedAt`, never later than the moment it reached the server. So a guest's old drafts brought in at sign-in do not push out the account's newer lookups, a device clock far behind cannot lose a quota lookup, and a clock ahead holds no place past its arrival. Each leaves a tombstone, which the pull carries to every device, so an old page loses its underlines. `GET /v1/config` publishes the number as `lookupsKept`. Before a guest whose device holds more drafts than that signs in, the extension says that at least that many of the oldest will be erased, counting the lookups already in the account, and offers to export first: Options and the side panel ask on the sign-in card (`lostAtSignIn`), and the popup, which has no room to ask, opens Options instead. The rows of `words` stay, but the word list is built from lookups, so a word whose lookups are all erased leaves it. The public instance keeps all for now; [deploy/gcp/README.md](../deploy/gcp/README.md), "Turn on the lookup cap", says how to switch it on.
- **Units.** Every quota counts units. A word lookup costs 1 unit and a passage translation costs 3. `MENG_UNITS_PER_WORD` and `MENG_UNITS_PER_PASSAGE` change these. By default, each account has 30 units per day, each guest has 10 units for life, and all guests together have 1,000 units per day. `GET /v1/config` publishes these numbers.
- **The public instance.** [deploy/gcp](../deploy/gcp/README.md) runs this image on a free-tier Google Cloud VM, with a Cloudflare tunnel as the TLS proxy and the secrets in Secret Manager.
- **HTTPS.** The server listens on plain HTTP. Google accepts only HTTPS redirects, and the session cookie needs `Secure`, so every public instance sits behind a proxy that handles TLS. `MENG_TRUSTED_PROXY_HOPS` tells the server where to read the client address from ([api.md](design/api.md), "Rate limits"). The proxy needs no configuration for streams, because the server already sends the header that turns buffering off.
- **First run and upgrades.** The server creates the file if it does not exist and runs the missing migrations before it listens on the port. A server build older than the file refuses to start.
- **Stopping.** On SIGTERM, the server stops accepting new lookups, waits up to 30 seconds for the running ones, then checkpoints and closes the file. After that the volume holds only one file. By default Docker waits only 10 seconds and then kills the process, so the command above sets `--stop-timeout 40`. Without that flag, a lookup that is still streaming after 10 seconds is cut off. The user loses the answer, the units are still charged, and the `-wal` file stays behind.
- **Backup.** `docker exec meng meng backup /backup/meng.sqlite` copies a consistent snapshot while the server keeps running. The command writes to a temporary file, checks it with SQLite's integrity check, and then renames it, so running it every night to the same path always leaves one fresh, complete file. Keep the backup outside the data volume, like the `/backup` volume above, because the restore step deletes every file in the data volume.
- **Restore.** Stop the container, delete every file in the data volume, put the backup file in place under the name `meng.sqlite`, then start the container again. The image runs as the user `bun` (uid 1000), so that file must belong to uid 1000. A file copied in with `docker cp` or as root does not, and the server stops at once with `attempt to write a readonly database`. Before you start again, run `chown 1000:1000` on the file in the volume from a container that runs as root, such as `docker run --rm -u 0 --entrypoint chown -v meng-data:/data <image> 1000:1000 /data/meng.sqlite`. Do not copy only the main file over a volume that still has a `-wal` file, because SQLite would merge two different states into one corrupt file. Clients need no step. Each extension notices on its own that the server rolled back (section 3.3). It sends back the lookups, words, dictionary entries, and ignore rules that the server no longer holds, and it erases again what the user had erased. A device that signed in after the backup point reports an expired session. The user signs in again, and the data on the device is intact.

  A restore still loses a few things, listed in full under "Tradeoffs accepted" in [decisions.md](design/decisions.md). Edits made after the backup point on rows that the backup still holds (hiding, fixing a lemma, word status, turning an ignore rule on or off) return to the backup's values. Every quota and budget counter rolls back to the backup point. Sessions or accounts revoked or deleted after the backup point become valid again. So do keys that their owners deleted from Meng or paused, so an instance that holds keys runs `meng held-keys pause-all` on the restored file before it starts (section 3.6). Groups go back too: a group deleted since is there again, and so is a member who left, and neither uses a key until its owner turns that key on. A user who deleted their account and created it again after the backup point must export a file from the extension before signing out, then import that file into the restored account.
- **On the extension.** In Options, the user enters the backend URL. The extension calls `chrome.permissions.request` for that origin, calls `GET /v1/config`, then saves `backendUrl`. The Options page allows changing `backendUrl` only when the device has no device session. After the change, it calls `Meng.switchBackend`. That call drops the guest token, the usage reports not yet sent, and the stored `RemoteConfig`, because they belong to the old server. It then records the new origin as the guest origin. The first report queued while the device had no origin recorded the `backendUrl` of that moment as its origin. So once the queue holds reports, a quota lookup or a `sync` that runs before the call still goes to the old server. A guest token for the old server that arrives after the call is not stored, and the report of a BYOK lookup that started before the call does not enter the queue, so nothing of the old server reaches the new one. Drafts are not tied to any server, and they stay. The Options rule is not the only guard. Each device session and each secret records the origin that issued it, and talks only to that origin (section 3.3).

---

## 2. Packages

| Package | Job | May import |
|---|---|---|
| `@meng/domain` | Types, branded IDs and keys, normalization functions, pure rules, query and response types, `ERRORS`, `LIMITS` | (nothing) |
| `@meng/prompt` | Prompt templates, section headings, a parser for each `ContractId` | domain |
| `@meng/providers` | The protocol of each AI vendor, token prices, the `explain` function that quota and BYOK share | domain, prompt |
| `@meng/wire` | The `Routes` table, JSON shapes, stream event names, the export file format, and in `./agent` the JSON of MCP and of the OAuth for AI clients | domain |
| `@meng/core` | Vault semantics, the server-side lookup flow, budget rules, the `Store` port | domain, prompt |
| `@meng/store-sqlite` | SQL, migrations, the mapping between columns and entities, transactions. Implements `Store` | core, domain |
| `@meng/client` | `createMeng` holds the device-side lookup flow, sync, sign-in, and the `DeviceStore` port. `createWebMeng` is HTTP only | domain, prompt, providers, wire |
| `@meng/store-idb` | IndexedDB transactions, owner labels, fingerprints, the change signal. Implements `DeviceStore` | client, domain |
| `@meng/ui` | Components shared by the extension and the webapp, built with shadcn on React, Base UI, and Tailwind CSS (decisions.md, open question 10). Takes its data through props | domain |
| `apps/server` | The HTTP boundary, OAuth, rate limits, the project key, operator commands, the static files of the webapp | core, domain, prompt, providers, store-sqlite, wire |
| `apps/extension` | The UI, the DOM, the direct dictionary, the PDF viewer, the device's secrets and preferences | client, domain, providers, store-idb, ui |
| `apps/web` | The webapp UI | client, domain, ui |

Code that runs in the browser does not import `@meng/core`. The two lookup flows, on the server and on the device, are two separate functions. They share the pure rules of `@meng/domain` and the `explain` function of `@meng/providers`.

The boundaries are enforced at two levels:

- **`package.json`.** A package can import only the packages it declares as dependencies, and the `exports` of each package point only at its public files. `@meng/client` has three entry points: the shared types, `./extension`, and `./web`.
- **Lint**, from `tools/boundaries.ts`, with eleven edges. Seven edges say which package may not import which. Code that runs in the browser does not import `@meng/core` or `@meng/store-sqlite`. Only `@meng/client` and `apps/server` use `@meng/wire`. The content script imports only types from `@meng/client`. Only `store-sqlite` sees `bun:sqlite` (or `node:sqlite`). `apps/web` does not import `@meng/store-idb` or the `./extension` entry point. `apps/extension` does not import the `./web` entry point. Core and the server do not import the review scheduling package.
  The other four edges keep those seven from being bypassed. A file reaches another package only by its package name, never by a relative path. The content script imports only files in its own folder and `protocol.ts`. `protocol.ts` only imports and re-exports types, so it cannot pass any value to the content script. The module name of every import is a fixed string. The rule reads both `import()` and `export … from`. The one other form it lets through is `import(chrome.runtime.getURL('<file>.js'))`, with a fixed file name: the content script loading a file that the extension's build makes from a source in the same folder (`layers.js`, from `src/content/layers.ts`), whose imports the lint reads like any other. The lint stops mistakes, not deliberate evasion. Code that builds a module name at run time, in a way the rule does not read, still gets through.

Each piece of state and its only writer:

| State | Writer | What others do |
|---|---|---|
| Vault entities and the `changes` log | the functions of `Vault` and `runLookup`, inside `Store.write` | read, or send drafts, changes, and imported entities |
| The ledger, budget counters | `reserve`, `settle`, `release`, `closeStale`, and `recordByok`. `openGate`, `closeGate`, `commitDraft`, and `translateSentence` call them inside `Store.write`. The `serve` command of `run` also calls `closeStale` once at start-up | read through `GET /v1/me` and `GET /v1/budget` |
| Guest usage counters | `recordGuestUsage`, which the `POST /v1/usage` route calls inside `Store.write` | the operator reads them with the `meng usage` command |
| Reports ("Báo lỗi hoặc góp ý") | `fileReport` and `withdrawReport`, which the report routes call inside `Store.write`. `fileReport` also purges reports older than `REPORT_LIMITS.keepDays`, and so does `serve`, at start-up and every 6 hours. Deleting an account deletes its reports | the operator reads them with the `meng reports` command, and on the reports tab of the admin page |
| Active people counters | `serve`, every 5 minutes and on stop, through `App.flushActivity` and `Tx.activity`. `ActivityCounter` holds the people seen as fingerprints, never keys; the numbers go to `activity`, and the fingerprints of the current periods to `activity_keys` in the same transaction, so the next run takes them back. It is the one writer besides the routes that calls `Store.write` directly, and it touches no vault | the operator reads them with the `meng stats` command, next to the exact counts of `Reads.ledgerPeople`, and on the admin page of the webapp |
| Accounts, identities, sessions | the sign-in, token exchange, revocation, and account deletion routes of `apps/server`, the OAuth routes for AI clients among them, through `Tx.accounts` inside `Store.write` | read through `GET /v1/me` and `GET /v1/grants` |
| The device session, the replica, drafts, the change queue | `DeviceStore`, one transaction per method | the content script and the extension pages read through `Meng` |
| Tokens, BYOK keys, preferences | `apps/extension`, in `chrome.storage.local` | `@meng/client` reads them through `AuthDriver` and `PrefsDriver`. BYOK keys never leave the device, because the extension reads them only to call the vendor, and no request it makes to Meng has a field that holds a key. The one route that takes a key, `POST /v1/held-key`, is called by the webapp alone, with a key its owner pastes there (section 3.6) |

---

## 3. Data model

### 3.1 Domain types (`@meng/domain`)

Types are in [`model.ts`](../packages/domain/src/model.ts). Pure rules, with no I/O, are in [`rules.ts`](../packages/domain/src/rules.ts).

There are two kinds of data, and they do not mix:

- **Append-only facts.** `LookupFacts`, `changes` rows, and `ledger` rows. They are written once. A ledger row is inserted once and closed once.
- **Current-state entities.** `Word`, the two assigned fields `lemma` and `hidden` on `Lookup`, `IgnoreRule`, and `DictionaryEntry`. `Word`, the two assigned fields, and `IgnoreRule` change only through a `Change`, or are inserted on import by `mergeImported`. `DictionaryEntry` has no change. The import path inserts it, and replaces a whole entry by `replacesEntry`. The incoming entry must be fetched later, lose no source the old one had, and have different content.

Three things can delete facts. `lookup.erase` erases the content of one lookup and leaves a tombstone. The lookup cap of the instance (`MENG_LOOKUPS_KEPT`, section 1) erases the oldest lookups the same way. Deleting the account deletes the whole vault.

A draft (`LookupDraft`) is neither kind. It is the input of a `commitDraft` that has not happened yet, and it carries its own answer. The server needs nothing else to save it.

**Four ways to make a thing disappear.** They are four separate concepts:

| Concept | Applies to | Meaning | Reversible |
|---|---|---|---|
| `Word.status` | a lemma | the learning stance. `learning` means being learned, `known` means already known, `skipped` means not to be learned. A new word starts at `learning`, because a lookup signals "not understood yet" | yes |
| `Lookup.hidden` | a lookup | removes that lookup from underlines, hover, and lists, unless the user turns on "Hiện mục đã ẩn". Its answer is still reused for the same word in the same sentence | yes |
| `IgnoreRule` | a page or a host | no underlines and no hover there. The M button still works, and lookups are still saved | yes |
| `lookup.erase` | a lookup | erases the content for good from the server, from every replica, and from every later export file. Only a tombstone with the id remains | no |

`skipped` does not mean hidden. A `skipped` word still has its history and still shows on hover. For now the screens do not show it, and the underline does not depend on it (open question 7 in [decisions.md](design/decisions.md)). Hiding is the everyday cleanup tool. Erasing is for when it is really needed, for example after a mistaken click on private text.

**Rules of `Change`.** These five statements are the contract of `Vault.append`.

1. Each `Change` is a command with an `id`. Changes apply in the order they reach the server. There is no compare-and-write.
2. One `append` call is one transaction. Core reduces the changes in order, each on the state that already includes the changes before it in the same call.
3. The verdict is `applied`, `duplicate`, or `rejected`. All three are final verdicts, and a change leaves the queue when it gets any of them.
4. A bad change does not fail the whole batch. It gets `rejected`, and the other changes in the batch still apply.
5. Every `applied` change leaves a row in `changes`, even when the value does not change. Once an `id` is in `changes`, every resend of it is `duplicate` and writes nothing.

`rejected` depends on the state when the change arrives. `lookup.hidden` for a lookup that does not exist yet gets `not_found`. So the device never queues a change that targets a lookup that is still a draft. A draft can only be discarded, and discarding comes with a `lookup.erase`. That change is always `applied`, because an id that never existed also gets a tombstone, so the erase wins whether it arrives before or after the draft.

**Recall.** `decideRecall` decides whether a new lookup calls the AI. If the lookup is at the same place on the same page, and the old lookup has an answer or the AI cannot be called right now, it returns the old lookup and creates no record. If it is the same word in the same sentence at another place, it creates a new record that copies the answer, with no AI call and no quota spent. The same function runs in two places. On the device, it runs over the replica and the drafts, for every user, guests included. On the server, it runs in the gate of `runLookup`, over the candidates that `related` returns. Each half of `related`, same place and same word or passage, holds only the 250 lookups with the newest rev. So on the server, an old lookup outside that window is neither returned nor copied, and the new lookup may call the AI and spend quota.

**Vietnamese text asked in English.** A lookup whose page is one of `SAY_URL` holds Vietnamese text and asks how to say it in English. It is a lookup like any other, with an empty context, and `sayOf` reads from its page what it asks: a `phrase` gets two or three ways to say it, a `sentence` gets its English. Such a lookup is always a passage to `deriveKeys`, however short, so it never brings a word into the word list. Its answer is a passage answer under a contract of its own (`SAY_CONTRACTS`): `translation` is the English used most, and `sections` hold the rest, which `saidOf` reads back. A server that answers these lookups lists `SAY_FEATURE` in `api.features`.

**Two kinds of keys.**

- **Name keys** (`LemmaKey`, `WordKey`) are the name of a word after normalization. They are in entities, on the wire, and in export files. Their normalization rule is frozen in v1. A change could fold two lemmas into one key, and that would need lemma merging, which is not built.
- **Index keys** (`PageKey`, `PlaceKey`, `SpotKey`) are derived by `deriveKeys` from the facts of a lookup. They are not in entities and not on the wire. The server keeps them as columns next to the lookup, and the device keeps them as indexes. `KEYS_VERSION` is the version of this rule. Each store records that number next to its indexes, and when it opens and finds a different number, it rebuilds the indexes from the facts. So the server and the extension do not need the same version of the key rule, because each side is consistent on its own. A page ignore rule is the only thing about a page that must travel on the wire. It holds the page URL, or `pdf:` plus the fingerprint, and does not hold a `PageKey`. When comparing, `ignoreRulesFor` computes `pageKeyOf` for both the URL in the rule and the open page, with the key rule of the side that is running.

| Rule | Definition |
|---|---|
| text normalization | lowercase, then remove every control character that is not whitespace, NFC, collapse every run of whitespace (the Unicode White_Space set) into one space, and trim both ends |
| `WordKey`, `LemmaKey` | text normalization, curly quotes changed to straight quotes, then characters that are not letters or digits removed from both ends. Combining marks count as part of a letter |
| mode | `word` when `text` after text normalization has at least one letter or digit, at most 3 words, at most 40 characters counted in code points, and none of the marks in `. ! ? ; :`. Anything else is `passage` |
| `PageKey` of a web page | the URL without the part after `#`, without the parameters listed in `TRACKING_PARAMS` (`utm_*`, `fbclid`, `gclid`), keeping every other parameter in order and exactly as written. With no parameter left, the `?` goes too. It does not go through a URL parser |
| `PageKey` of a PDF | `pdf:` plus the fingerprint of the file, so the same file opened from two URLs is one page |
| `SpotKey` | in word mode, `WordKey`, the character U+0001, then the hash of the normalized sentence. An empty sentence hashes the lookup id instead, so it matches no other lookup. In passage mode, U+0002 then the hash of the normalized `text` |
| `PlaceKey` | the hash of `PageKey`, the page number for a PDF, and the anchor. Without an anchor, the hash of `PageKey` and `SpotKey` |
| hash | synchronous SHA-256, the first 16 bytes, base64url. The hash of several parts is the hash of the JSON of the array of parts |

`@meng/domain` has a [golden vectors](../packages/domain/test/golden-vectors.json) file for these rules and for `entityStamp`. The tests run that file.

**Limits.** `LIMITS` holds the maximum length of each field of `Capture`, of the raw text, and of the model name, the largest token count a client may send, and the number of surface forms returned for a word. `Surface` truncates to it at capture time. The server rejects anything over it. Raising a limit changes the contract, because a new client then sends what an old server rejects.

**Open lists.** A field whose value comes from a list that can grow (payer, provider, error code, word status, dictionary source) has the type `Open` where it is read. The codec keeps an unknown value as it is, and the UI shows a generic label. So a newer server that adds a value does not stop an older extension from syncing, and an older server can still import a file from a newer build.

The entity type (`Entity.type`) has one more rule. A new type must open a new entity family (`EntityFamily`) rather than join an existing one. An old client skips types it does not know, and compares only the fingerprints of the families it knows (section 3.3). A new type inside an old family would make that family's fingerprint never match on an old client.

### 3.2 Storage on the server (one SQLite file)

The DDL is the first element of `MIGRATIONS` in [`store-sqlite`](../packages/store-sqlite/src/index.ts). The file opens with `journal_mode = WAL`, on one connection. Every write is one `Store.write`: `BEGIN IMMEDIATE`, the synchronous code of core, `COMMIT`. There is no `await` between a read and a write, so what a transaction reads is what it overwrites, and there is no retry loop.

| Table | Primary key | Holds |
|---|---|---|
| `settings` | `key` | the salt for `QuotaKey` and `UserId`, the version of the key rule that the indexes use |
| `users` | `id` | `quota_key`, email, the head `rev` of the vault, the bytes the vault takes, one fingerprint per entity family |
| `identities` | `(provider, subject)` | which Google account is which user |
| `grants` | `id` | one session: the hash of the secret, the client, the last use, the revocation time |
| `lookups` | `(user_id, id)` | `rev`, `mode`, `lemma`, `hidden`, three index keys, `facts` (the JSON of `LookupFacts`), `raw`. A tombstone has `erased_at` not NULL and every content column NULL |
| `words` | `(user_id, lemma)` | `rev`, `status` |
| `dictionary` | `(user_id, word_key)` | `rev`, `entry` (JSON) |
| `ignore_rules` | `(user_id, scope, value)` | `rev`, `subdomains`, `ignored` |
| `changes` (append-only) | `(user_id, id)` | `kind`, the client that sent it, the time recorded on the change, the change body |
| `ledger` | `lookup_id` | the day, the owner, the payer, the model, the contract, `outcome`, `units`, four token counts, the cost, and for a `group_key` row the group and the `QuotaKey` of its lead |
| `funds` | `(owner, period)` | `used`, the gate counter derived from `ledger` |
| `held_keys` | `user_id` | the AI key an account keeps at Meng: its ciphertext, vendor, model, last four characters, monthly cap, who paused it, why the vendor refused it, until when it rests, and `fingerprint`, a keyed hash that no two rows share |
| `key_groups` | `id` | a group that shares its lead's held key: the lead (one group each), two names, the most people, the lookups of one member a day, who paused it, the invite code and when it ends |
| `group_blocks` | `quota_key` | the lead of a group the operator paused, and the id of that group. While the row stands, this person creates no group |
| `group_members` | `user_id` | the group a person is in (one each): the name they typed, whether they use the group's AI, when they joined and, for one the lead took out, when |
| `usage_daily` | `(day, provider, model)` | the count and the four token counts of the BYOK lookups that guests report |
| `closed_accounts` | `quota_key` | the number of accounts that an identity has deleted |
| `activity` | `period` | for one UTC day (`2026-12-15`), ISO week (`2026-W51`) or month (`2026-12`): how many different users and guest tokens made a signed call, how many made a lookup that went through, and how many server runs counted them (`runs`) |
| `activity_keys` | `(period, kind, key)` | the fingerprint of each person seen (`seen`) or who looked up (`lookup`) in a current period: `u:` or `g:` and an HMAC of the period and the principal key under the signing key. Deleted once the period is over |

Notes on invariants:

- `rev` is an increasing number per account. Each entity written gets its own `rev` in the write transaction. Write transactions run one after another, so `rev` order is commit order, and a cursor on `rev` misses no row.
- A `rev` is never issued twice. `VaultTx.nextRev` takes the larger of the head rev plus 1 and the server clock in milliseconds. So a server that just rolled back to a backup does not reissue a number it already issued for other content, and every write after the restore has a `rev` larger than every lost write. This rule needs one condition. The server clock must not go back past the backup time.
- `lookups.facts` has no `UPDATE` statement except the erase. Only `lemma`, `hidden`, and `rev` are updated. `raw` is the raw text of the answer. It stays on the server and is not synced. `answer` in `facts` is its parsed form, and it can be rebuilt when the parser is wrong.
- The fingerprint of an entity family is the sum of `entityStamp` over every row of that family. Each write function of `VaultTx` moves it in the same transaction. The last sync page carries it to the device (section 3.3).
- No row of the four entity tables is deleted while the account exists. An erased lookup leaves a tombstone. A removed ignore rule is a row with `ignored` equal to 0.
- Deleting an account deletes its `users` row, and every table that points at it follows. `ledger`, `funds`, `closed_accounts` and `group_blocks` do not point at `users`, because they are owned by a `QuotaKey`. `usage_daily`, `activity` and `activity_keys` belong to no one: the fingerprint of a deleted account stays until its period ends, and nothing in the file links it to the account.
- `ledger` has one row for each AI call the project pays for, and one row for each BYOK lookup of a signed-in user. A guest BYOK lookup has no row there. It only adds to `usage_daily`.
- `ledger.day` and `ledger.at` come from the server clock. The server does not compare a lookup `id` with its clock, so a device with a wrong clock can still look things up.

**Ledger and counters.** The ledger is the source of truth about money. `funds.used` is the gate counter derived from the ledger, and it exists only to block atomically before tokens are spent. A lookup the project pays for passes through every one of its counters, and each counter can be rebuilt from the columns of the ledger:

| Counter (`owner`, `period`) | Cap | Rebuilt from the ledger, as the sum of `units` over the rows with… |
|---|---|---|
| `q_<quotaKey>`, UTC day | `personalPerDay` | payer `personal_quota`, owned by that `QuotaKey`, on the same day |
| `g_<guestId>`, `lifetime` | `guestLifetime` | payer `anonymous_pool`, owned by that guest |
| `pool`, UTC day | `anonymousPoolPerDay` | payer `anonymous_pool`, on the same day |
| `project`, UTC month | `projectPerMonth` | any payer other than `byok`, `held_key` and `group_key`, with a day in that month |
| `h_<quotaKey>`, UTC month | the cap its owner chose, in micro USD | payer `held_key` owned by that `QuotaKey`, or `group_key` with that lead, in that month: the sum of the cost, not of `units` |
| `h_<quotaKey>`, UTC day | `HELD_KEY.lookupsPerDay` | the same rows, on that day: their number |
| `n_<groupId>`, UTC day | the group's `size` times its `perDay` | payer `group_key`, that group, on that day: the number of rows |
| `n_<groupId>:<quotaKey>`, UTC day | the group's `perDay` | the same rows, owned by that member's `QuotaKey` |

A user's lookup passes two counters, and a guest's lookup passes three, after the share of its network, which is in memory and not in the ledger ([api.md](design/api.md)). A lookup on a held key passes the two `h_` counters and none of the project's; one on a group's key also passes the two `n_` counters. `chargesOf` returns exactly that list, with the amount for each, from a ledger row. The gate and the close both call it with the time recorded on the row, so a refund goes back to exactly the counters that were charged, even when the lookup spans UTC midnight.

**Two ids derived from the identity.** `QuotaKey` is a one-way hash of the Google identity (`quotaKeyOf`). The personal quota belongs to it, not to the account, so deleting the account and signing in again does not reset the day's quota.

`UserId` is also a hash of that identity (`userIdOf`), which also takes in the number of accounts the identity has deleted. This has two consequences, and both are deliberate:

- An account that the server lost when it rolled back to a backup is created again under the same old `UserId` at the next sign-in. That user's device recognizes the account, and the replica on the device returns to the server (section 3.3).
- An account that the user deleted and then created again has a new `UserId`. A replica left behind on another device belongs to the old id, so it cannot be sent back into the new account.

**The gate** (`openGate`) is one transaction. In order, it checks whether the vault already has a lookup with this id, runs `decideRecall`, checks whether the ledger already has a row for this id, checks that the user's vault has room, and then runs `reserve`, which either inserts a `reserved` row and adds to every one of its counters, or writes nothing. No transaction spans the call to the AI provider. The gate commits, then the stream runs, then `closeGate` opens a new transaction that saves the lookup and closes the ledger row together. `closeGate` saves through `commitDraft`, so it stops at a tombstone. A lookup discarded while it is still streaming is not saved when the stream ends. If the account is deleted mid-stream, nothing is saved, and the ledger row is still closed.

**Counting units.** The gate reserves the units of the lookup by `QuotaConfig.weights`. The default is 1 for a word lookup and 3 for a passage translation. A Vietnamese phrase asked in English weighs what a word weighs, a Vietnamese sentence what a passage weighs. One question decides how a ledger row is closed: did the request reach the provider?

| Outcome | `outcome` | `units` |
|---|---|---|
| The provider finished answering, including a refusal or a cut for length | `completed` | full |
| The request was sent but gave no usable result: the guest's client disconnected, 120 seconds passed, or the process died | `aborted` | full |
| The provider did not accept the request: no connection, or an error with no charge | none, because `release` removes the ledger row | the counters are refunded, and a counter that drops to 0 loses its row too |

Once the request has gone out, the units recorded are never lower than what the provider may have charged. Disconnecting at the right moment does not buy a free lookup. The one exception is a translated sentence that fails on Meng's quota before the AI wrote anything, while the reader still waits ([api.md](design/api.md), "Translating a sentence"). On the other hand, a lookup that the provider did not accept leaves no row in the store. So a guest cannot pile up rows with failed lookups, and the client can resend the same id.

**Abandoned rows.** A stream is cut after 120 seconds (`STREAM_DEADLINE_MS`), so a `reserved` row older than 240 seconds is certainly held by no one. `closeStale` closes such rows as `aborted` and keeps their units. It runs at start-up for every `reserved` row, and in both the gate and `commitDraft`, right before the ledger row of the id is read. There is no scheduled job.

**The storage cap of a vault.** Each row an account holds has a size, computed by `entityBytes` as a fixed 128 bytes plus its JSON. A lookup also counts the UTF-8 length of `raw`, the raw-text column outside that JSON. Entities, tombstones, and change log rows all count. `users.bytes` is the total, and each write function of `VaultTx` moves it in the same transaction. A write that would push the total over `VaultRules.vaultBytes` gets `vault_full` and writes nothing, except `lookup.erase`. An erase always applies, even when the tombstone for an id that does not exist, or its change log row, pushes the total over the cap. Erasing a live lookup gives back the size of its content, `raw` included. The fixed 128 bytes give both tombstones and change log rows a cost, so every other write stops at the cap. Only `lookup.erase` has no total cap. The tombstone for an unknown id and the change log row of each erase are still written, and only `RATE_LIMITS` slows that growth.

**`byok` rows have a daily cap.** Ledger rows outlive the account. So one identity can write at most `BYOK_ROWS_PER_DAY` `byok` rows per UTC day, which is 2,000. A lookup over the cap is still saved and still carries its receipt. Only the ledger row is not written.

**Guest usage.** A guest BYOK lookup costs the project nothing. The extension reports it only so the project knows how much it is used. Anyone can get a guest token, so this route must not make the store grow with the number of requests. `recordGuestUsage` adds each report to one row of `usage_daily`, keyed by day, provider, and model. A model whose price the server does not know is counted together under the name `other` (`OTHER_MODEL`). So the number of rows per day is bounded by the number of models the server knows, not by the number of requests.

`projectPerMonth` is the only spending cap that v1 has for the project key. After a restore, every counter rolls back to the backup point, and v1 has no command to reset them. A counter must always equal the total rebuilt from the ledger, and the ledger rolled back too. The operator has two safeguards for that case. One is the spending limit on the admin page of the AI provider. The other is lowering `MENG_PROJECT_UNITS_PER_MONTH` until the month ends.

### 3.3 Storage on the device

The whole device has one IndexedDB database named `meng`, managed by `store-idb`. Each method of `DeviceStore` is one transaction. The PDF viewer's list of recent files lives in the same database, in a store no `DeviceStore` transaction touches, because a `FileSystemFileHandle` can be kept only in IndexedDB. IndexedDB has transactions only within one database, so everything that must change together lives in this database, including whose data the device holds.

| Object store | Key | Holds | Source |
|---|---|---|---|
| `session` | one row | `DeviceSession`: the account whose data the device holds, the origin of the server that issued the session, the session in use, and the `leaving` and `expired` marks | sign-in, sign-out |
| `lookups` | `id` | the replica of lookups and tombstones. Indexes: `rev`, `pageKey`, `placeKey`, `spotKey`, `lemma`, `gen`, and `lemmaForm` on the lemma plus `WordKey`, for the surface forms of `pageMarks` | server |
| `words` | `lemma` | the replica. Indexes: `rev`, `gen` | server |
| `dictionary` | `wordKey` | the replica of dictionary entries. Index: `gen` | server |
| `ignore` | `[scope, value]` | the replica of ignore rules. Index: `gen` | server |
| `local` | type and key | device-only entries: dictionary entries the device fetched itself, and guest ignore rules | device |
| `drafts` | `id` | `StoredDraft`: the draft, the owner label, the state, the failure count. Indexes: `pageKey`, `placeKey`, `spotKey` | device |
| `changes` | an increasing number | `QueuedChange`: the changes of the signed-in account that wait to be sent, in the order they entered, with at most one `lookup.erase` per id. Index: `lookupId` | device |
| `usage` | an increasing number | usage reports of guest BYOK lookups | device |
| `meta` | name | the cursor, the pull generation number, the fingerprint of each family, the result of the last comparison, the key rule version. The time of the last sync lives in the memory of `Meng`, not here | sync |
| `recentFiles` | `id` | `RecentFile`: the files the PDF viewer opened, at most `RECENT_FILES_CAP`, read through `openRecentFiles`. A web file keeps its URL, a file on this computer keeps the `FileSystemFileHandle` Chrome gave when it was picked or dropped, never its bytes. Index: `openedAt`. Not vault data: no sync, no export, kept after sign-out | device |

The four replica stores hold only what the server has issued. Each of their rows also carries the number of the pull generation that confirmed it ("Replica and pull generations" below). The `gen` index lets the comparison and the send-back read only the rows of old generations.

`chrome.storage.local` holds what does not need to share a transaction with the data: `backendUrl`, the BYOK keys (one per provider), `DevicePrefs`, `ExtensionPrefs`, the session secret, the guest token, the last `RemoteConfig` received, the PDF highlights and notes (`readPdfNotes`), and which of Meng's highlights this device last knew in a file (`readPdfFile`). The extension sets the access level of this area to trusted contexts only, so the content script cannot read it (section 3.5).

Secrets and the device session both record the origin of the server that issued them. The client takes the URL of a request from the same record that holds the token of that request, not from `backendUrl`. So a token never goes to a server other than the one that issued it, even when the user changes `backendUrl` in the middle of a sign-in. Every operation on a secret (marking it expired, deleting it, revoking it) targets one session by its id, so a late answer for an old session does not touch the new one.

**Three things called a session.** The docs give them three separate names.

| Name in the docs | Type | Lives in | Meaning |
|---|---|---|---|
| device session | `DeviceSession` | the IndexedDB of the device | which account's data this device holds |
| session | `Grant` | the `grants` table of the server | one sign-in of one extension or one browser. Each one can be revoked on its own |
| `Session` | `Session` | one request | who is behind this request, built by `authenticate` |

**The device session and owner labels.** `session` says whose data the device holds. Each draft carries an owner label, either `guest` or a `UserId`. The label is read from `session` in the same transaction that creates the draft, so there is no gap between reading the owner and writing. Four rules keep the labels right:

- Sign-in sets `session` and gives every `guest` draft to that account, in one transaction. This is what the constraint row "signing in attaches the data on the device to the account" requires.
- While an account is signed in and not in the middle of signing out, the device has no `guest` draft. At start-up, `session.recover` reattaches the drafts created during a sign-out that was cut off.
- Sign-out ends with one transaction. The account's drafts become `guest` drafts or are deleted, the change queue is dropped, and the replica and `session` are deleted. After that the device has no row under the name of that account.
- Only sign-out deletes the replica. An expired session deletes nothing. Replica rows left on a device with no session belong to no account, and no read path sees them, so the next sign-in deletes them in the transaction that sets the session.

Every method that writes the replica takes the account that the caller believes it is serving, and does nothing when `session` is no longer that account. A late response can never write into the data of another account.

**Expired session.** The server returns `session_expired` when it no longer holds the session of the device. There are four causes: the session was revoked, the session went unused for more than 180 days, the account was deleted, or the server just rolled back to a backup older than the session. The device cannot tell these four causes apart, and in the last case the replica may be the only copy of the data left. So the device only sets the `expired` mark and drops the broken secret. The replica, the drafts, and the change queue stay where they are.

While the device session has the `expired` mark, underlines and hover still work. BYOK lookups still work, and their drafts wait. A quota lookup gets the `session_expired` error without calling the server. Sync stops, and the UI invites the user to sign in again.

When the user signs in again to the same account, the `expired` mark is cleared, and everything resumes where it stopped. `UserId` is a function of the Google identity (section 3.2), so an account that the server lost in a restore comes back under the same old id, and the device recognizes it. The next sync sends back what the server is missing. To sign in with a different account, the user signs out of the old one first. Sign-out deletes the replica, so before that step the UI offers to export the data on the device to a file.

**Drafts** have three states:

| State | Meaning | Sent | Underlined |
|---|---|---|---|
| `open` | the lookup is running and has only its `Capture`. It is written before the AI call, so a process killed mid-stream does not lose track of the lookup | no | yes, with no meaning yet |
| `ready` | the lookup has an outcome (`DraftResult`) | yes, when signed in | yes |
| `rejected` | the server refused it with a final code, or sending it alone failed 5 times, counted as in [api.md](design/api.md), "Verdicts for what the device sends" | no, until the user clicks to send it again | yes |

A result completes only the `open` draft that its own lookup created. If the draft was discarded or already saved by the server, a late result is ignored and does not recreate the draft. An `open` draft older than 15 minutes belongs to a dead lookup. The next start-up and every sync turn it into `ready` with the error `interrupted`, unless its lookup is still running on the `Meng` that runs the sweep.

**Replica and pull generations.** `replica.adopt` is the method that writes the replica, together with `drafts.settle`, `changes.settle`, and `replica.confirm` for the entities the server returns when it accepts a draft, a change, or a sent-back row. All four copy by the same rule. A pull generation is one pull from the start, and each replica row carries the number of the generation that confirmed it. When an entity arrives, `adopt` does the following, in one transaction:

- If the existing row belongs to the current generation, it is overwritten when the incoming `rev` is larger.
- If the existing row belongs to an old generation, it is overwritten whatever its `rev`. The server decides, and the device sends no change to bring the server back to the version the device once held.
- One exception, because an erase is final. If the incoming version is a live lookup and the row it would replace is a tombstone, the device keeps the tombstone, gives it the incoming `rev`, and queues a `lookup.erase` again, unless the queue already holds an erase for that id.
- A second exception, for a word of an old generation that the device still owes the server. The answer to this device's own lookup (`drafts.settle`, and `replica.adopt` called with `'lookup'`) does not overwrite that word, because the server creates the lemma at `learning` when it saves the lookup. The row stays and records the `rev` of the version it did not copy. A pull page in the same generation that carries exactly that version does not overwrite it either, so the word waits for its own send-back. A version with a different `rev` still overwrites it, as in the rule above.
- When a lookup arrives, the draft with the same id is deleted. When an ignore rule or a dictionary entry arrives, the entry with the same key in `local` is deleted, unless the dictionary entry in `local` can replace the incoming one by `replacesEntry`.
- The fingerprint of that entity family moves. The fingerprint counts only rows of the current generation.

After the last sync page, `replica.compare` compares the replica with the `VaultHead` of the server, which is the head rev and the fingerprint of each family. The device compares only the families it knows. The comparison checks these cases in exactly this order.

1. Rows of an old generation have not been sent back yet. The device sends them back first. It finishes the open generation before it opens another one.
2. The highest rev that the device confirmed before this pull is larger than the head rev of the server. The server rolled back to a backup, and the device opens a new generation.
3. The device has a row newer than the head rev it just read, because one of its own sends finished during the pull. The device treats this as a match, and the next sync compares again.
4. The fingerprints of every family match. Both sides hold the same set of (key, rev).
5. The fingerprints differ. The device opens a new generation. If the previous comparison also differed, with no match in between, the fault is in the comparison and not on the server. The device stops comparing fingerprints, and `PendingSummary.replica` reports `diverged`. Steps 3 to 5 run again only when the client version changes, because the device cannot see the server version (decisions.md).

Opening a new generation deletes nothing. It resets the cursor to the start, and every existing row becomes "not confirmed". The new pull confirms each row the server still holds. A row that is not confirmed is a row the server lost, and the device sends it back. Lookups, words, dictionary entries, and ignore rules go through `POST /v1/vault/import`. A tombstone cannot be imported, so the device queues a `lookup.erase` again for it. The server may create an entity on its own when it receives another row, because importing a lookup creates its lemma in the `learning` state. So the device sends back words first, then dictionary entries, then ignore rules, and lookups last, and it sends no lookup while it still owes a word that is not parked. While the replica still owes rows (`owing`), the draft-push step sends nothing. An entity that the server returns for a different row in `replica.confirm` does not overwrite a row the device still owes. That row waits for its own send-back. A quota lookup during that time is still saved by the server, and the second exception above holds the owed word until its send-back. Once the send-back is done, the same sync pulls again and compares once more. If that comparison matches, a later restore is the first mismatch. A wrong fingerprint computation mismatches at that same comparison, and the device stops comparing after exactly one more pull.

A row that the server will not take back must not block everything after it. Each time sending back that row alone fails, it gets one count, counted the same way as for drafts. After 5 counts, or when the server refuses it with a final code, the row is parked. It stays in the replica, still shows, is still in export files, and `PendingSummary.unreturned` counts it. The device never deletes a row because the server refused it.

The signals in step 2 and step 5 play different roles. The rev is certain proof, because the head rev of a server cannot be lower than a rev it has issued unless it rolled back. Step 2 does not rely on the fingerprint computation, and it cannot repeat unless the server rolls back again. So the stop rule of step 5 does not block step 2. The fingerprint catches the case the rev cannot see: the server rolled back and then accepted more writes, so its head rev has passed the rev of the device. This comparison is sound only because a `rev` is never issued twice (section 3.2). The same key with the same `rev` is certainly the same content. The fingerprint computation may be wrong, so it has a stop rule. A bug in the computation does not turn into a reload of the whole vault on every sync.

This mechanism replaces the server announcing that it was just restored. The operator runs no command. After a restore, three things return to the server from each extension: rows the server no longer holds, erases, and changes still in the queue. What does not return is an edit the server accepted after the backup point on a row the backup still holds, such as a hide, a lemma fix, a word status change, or an ignore rule toggle. The `rev` of a row cannot tell which of its fields is newer, so the device does not guess. The full list is under "Tradeoffs accepted" in [decisions.md](design/decisions.md).

The pull generation number and the result of the last comparison belong to the replica. The sign-out transaction deletes them with the replica, so a `diverged` state cannot carry over to the next account.

**Device-only entries** are the dictionary entries the device fetched itself and the guest ignore rules. They live in the `local` store, apart from the replica. A dictionary entry is on the device before the server knows about it, because the extension itself fetches it. Clicking "Tra lại" calls the dictionary source again and writes the fetched entry, with a new `fetchedAt`, into `local` by the rule in the next paragraph. A guest ignore rule applies on the spot.

On read, the device merges the two places. For dictionary entries, the entry in `local` wins when it can replace the entry of the replica by `replacesEntry`. For ignore rules, the rule in the replica wins over the rule with the same key in `local`. The same `replacesEntry` rule decides whether a refetched entry is written to `local`. A "Tra lại" while Google is blocked does not replace an entry that has a translation, and a "Tra lại" that returns the same content writes nothing.

When signed in, every sync sends the entries in `local` through the import path. That path only adds what the account does not have yet, so a guest rule never overwrites a rule the account has set. Dictionary entries are the exception, and they can replace an older entry by `replacesEntry`. The version the server returns goes to the replica, and the entry in `local` stays only when it can replace that version, again by `replacesEntry`. So an entry with the same content as the server's entry leaves `local` after one sync, even when the server clamped its `fetchedAt`. When sending an entry fails 5 times, the device stops sending it. It is still used on the device and is still in export files. The ignore rules of a signed-in user do not go into `local`. They go through the change queue like every other change.

**The change signal.** After every write, `store-idb` calls the functions registered through `onChange` with a `ChangeNotice`. It carries the list of `PageKey` values of the lookups and drafts that just changed, or `all` when what changed is not tied to one page: a word status, an ignore rule, a dictionary entry, or the device session. The background turns it into a `BackgroundNotice` to every tab and every extension page (section 3.5).

Each `store-idb` transaction does `await` only on its own IndexedDB requests. An `await` on any other promise closes the transaction partway through.

### 3.4 Access patterns

| Access pattern | Path | Cost |
|---|---|---|
| Underlines on page open | content → `meng.pageMarks(page, { details: false })` → one read-only transaction over `session`, `ignore`, `local`, `lookups` and `drafts` by `pageKey`; then `meng.formsOf(lemmas)` on `lemmaForm` only for the quotes not found as saved, and `meng.markDictionary(id)` on `local` and `dictionary` when a card opens. The side panel and Meng PDF read the whole marks, with `words` and `dictionary` by key | 0 requests |
| Recall, on the device | `reads.recall(keys)` → `lookups` and `drafts` by `placeKey` and `spotKey` → `decideRecall` | the number of lookups of that exact word |
| Recall, on the server | `VaultTx.related(keys)`, one range on `ix_lookups_spot` plus `ix_lookups_place` | same as above |
| Word list | `words(query)` of `LibraryReads`. On the server, it groups by `lemma` on `ix_lookups_lemma`, a covering index with enough columns to count without reading `facts`. It sorts and cuts the page with `wordPage`, then reads `meaning` only for the rows of the page, with one seek per word on `ix_lookups_meaning`. On the device, it reads the values of every lookup in the `lemma` index, because the index key does not give `spots` or the hidden flag, then uses the same `wordPage` | the number of lookups of that user |
| Word detail | `word(lemma)` reads `words` by key, counts on the `lemma` index, and reads at most 50 surface forms (on the server, a scan of `ix_lookups_lemma_id` by descending `id`) with their dictionary entries. The lookups of the word are read page by page with `lookups({ lemma })` | the number of lookups of that word |
| Time-ordered history | The webapp uses `lookups(query)` by descending `id`. The extension uses `meng.history(query)`, which merges `lookups` with `drafts`. Both can filter by a page, by mode, and by the hidden flag. On the server each filter has its own index, pinned with `INDEXED BY`: `ix_lookups_page`, `ix_lookups_lemma_id`, `ix_lookups_hidden`, `ix_lookups_passage` | one page |
| Search | `words` or `lookups` with `search` scans for a substring over the vault of one user. It goes through the `search` bucket | the whole vault of that user |
| Quota check (the gate) | one transaction that reads one `lookups` row, the recall candidates, one `ledger` row, and two or three `funds` rows, then writes or does not | atomic |
| Sync, pull | `pullPage` → `Reads.changedSince`, the union of four ranges by `rev`, with `VaultHead` in the same snapshot | 1 row read when nothing is new |
| Export | The webapp uses `GET /v1/vault/export`, page by page in key order. The extension uses `reads.exportPage`, page by page in key order over the union of the replica, the drafts, and `local`. Each key gives exactly one row, even if the store changes during the export | everything, in pages |
| Active people | the `meng stats` command calls `Reads.activity` with the last 30 days, 12 weeks and 12 months, each by key, and `Reads.ledgerPeople` for each of those periods, a range of `ix_ledger_day` | 54 rows, and the ledger rows of 12 months |
| Admin page | `GET /v1/admin/overview` reads `ledger` in the window by `ix_ledger_day` twice (by bucket and in total), `usage_daily` and `activity` for at most 31 days, `funds` for the month, and for the all-time row every account, every grant and the guest rows of `ledger` by `ix_ledger_principal`. `GET /v1/admin/users` reads `ledger` in the window by `ix_ledger_day`, and for each account of the page its grants, the count of its lookups and its `funds` row of today. `GET /v1/admin/reports` reads a page of `reports` by `ix_reports_at`, the start of each message only, and counts the images of each row; a report opens with the weight of each image (`ReportReads.reportOutline`), and each image call reads one image by its key | the ledger rows of 30 days, and per account its grants and lookups; for reports, one page, one report, or one image of at most 5 MB |
| Cost report | the `meng usage` command calls `Reads.usage`, which reads `ledger` by `ix_ledger_day` plus the `usage_daily` rows of that day | the number of AI calls that day |

The word list groups at read time, over the data of one user. `lookups` is an ordinary table with a rowid, because its rows are a few KB long, and a rough measurement showed a table without rowid about nine times slower at 50,000 lookups. All write transactions run one after another in one process, and each transaction has only a few statements by key.

Reads also run synchronously on that same connection, so a read request must not hold the process for long. Three limits handle this. No route returns a list without a cap. Every list comes in pages, including ignore rules and the lookups of one word, and a page holds at most `BATCH.page` rows, which is 500. Every filter that the `read` bucket serves runs on an index. Every read request goes through the `read` bucket, and a request with `search` goes through the narrower `search` bucket. On the real schema with 50,000 lookups, a page of 500 rows takes 3 ms, a search takes about 120 ms, and a page of 50,000 rows takes 714 ms.

When the store cannot write (a full disk), the gate transaction fails before any token is spent. The server returns `capacity_exhausted`, and the dictionary still works because it does not go through the backend.

### 3.5 Extension contexts

The types of every message are in [`protocol.ts`](../apps/extension/src/protocol.ts). The extension runs in four kinds of context, and only the background holds `Meng`. A "surface" is a place with text to look up, either the content script of a web page or the PDF viewer.

| Context | Does | Calls the background with |
|---|---|---|
| Background (service worker) | holds `Meng`, the store, the network, and the secrets | |
| Content script of a web page | captures the selection, underlines, shows the popup. Implements `Surface` | the `lookup` port and `ContentRequest` |
| PDF viewer, an extension page | like the content script, on a PDF file. Implements `Surface` | the `lookup` port and `PageCall` |
| Subtitle script of a YouTube watch page (`youtube.js`) | draws the video's captions as whole sentences in the page, where the content script of the same page looks words up in them | `ContentRequest` (`prefs`, `video_prefs`, `video_translate`) |
| Side panel, history, Options | shows and edits data | `PageCall` |

The other message flows:

- **Notices.** The background sends each `BackgroundNotice` two ways: `chrome.tabs.sendMessage` to each tab, and `chrome.runtime.sendMessage` to every extension page. The first way reliably reaches only content scripts, so the PDF viewer and the side panel listen on the second.
- **Preferences.** The content script cannot read `chrome.storage.local`. It asks for `ExtensionPrefs` with the `prefs` request and listens for the `prefs_changed` notice.
- **Actions the popup offers.** When a lookup fails, the popup offers to sign in or to open the keys of Options, according to `actionsFor` of the error code. The content script cannot do either on its own, so `ContentRequest` has `sign_in` and `open_options`, whose `section` names the part of Options that opens by itself (`OptionsSection`).
- **The side panel and the page.** The side panel takes the id of the active tab and sends a `PanelRequest` to the surface of that tab. It gets back a `PageState`: which page is open, how many places on the page each lookup matches, and which place is highlighted. The panel gets the data of each lookup with `pageMarks`. A request to the content script targets the top frame of the tab (`frameId: 0`), because content scripts also run in iframes. Every `PanelRequest` is idempotent, because a surface may receive the same request twice.
- **Frames.** The content script runs in every frame of a page, `about:blank` and srcdoc frames included (match_origin_as_fallback in the manifest). A frame below the top asks the background once for `FrameStart`: the page of its tab (the top frame's URL and title), its marks and the prefs. Its lookups belong to that page, and it does nothing more until it has marks to draw or the user selects text in it. Frames talk through the background with `relay`, which carries a message to the top frame, to one frame or to all of them as `Relayed`, naming the frame that sent it. A frame that holds places tells the top frame, which then answers each `PanelRequest` for the whole tab: it gathers the places of those frames (`mergeStates`) and sends "go to" and "look up here" to the frame that holds the place. A frame that opens a card tells the others, which close theirs, and a frame too small for the card shows it in the top frame (`guestCard`).
- **Reports.** "Báo lỗi hoặc góp ý" is one extension page, `report.html`, opened in a new tab next to the page it came from. The popup's "Báo lỗi" (only for a Meng-side error: `internal`, `provider_unavailable` or an unknown code), the side panel's ⋯ menu and the flag on a word, the PDF dock's file menu and the Help fold of Options open it. A content script asks the background with `open_report`. The background keeps the `ReportOpening` in `chrome.storage.session`, which content scripts cannot read, under a random id that the page's URL names, and the page takes it. Every surface sends the code of each error it shows with `log_error`. The background alone writes them to the error log on the device (`ERROR_LOG`: the last 20 within 24 hours), so no write is lost. The content script keeps a `LookupSnapshot` of the last lookup of its tab: the selection, the text Meng took, the sentence, the anchor, and about 300 characters of the HTML skeleton around it (`skeletonOf`: tags and class only, every other attribute dropped). It never leaves the tab unless the user opens a report from that tab and turns "Chỗ bạn vừa tra" on. The side panel reads it with the `last_lookup` request. What the page sends is `detailsOf` of what the user ticked, and the preview shows exactly that.

**Dressing for the host.** Meng is a guest wherever it shows, and dresses as its host does ([decisions.md](design/decisions.md)). In Chrome's frame the host is Chrome: the side panel, the options, the quick lookup and the report carry `data-meng-scheme="auto"`, and when Chrome is dark the tokens of `globals.css` take their night values (`MENG_NIGHT`); no code watches for it, since Chrome's own Light or Dark setting reaches `prefers-color-scheme` of an extension page. On a page the host is that page: each time the card opens, the content script reads the tone of the page behind the box the card is about to take (`toneBehind`, from the page's styles alone) and draws it from `PAGE_STYLE` or `NIGHT_STYLE`; the card of a word read from an image dresses for that image instead, light or dark around the word (`OcrTones`); the hint under the M, the frame and the note of an image, the bird's words and the notice do the same. Inside a video player the card keeps the player's look (`VIDEO_STYLE`). Meng PDF and the webapp are Meng's own house and do not change.

**Redrawing.** When a page renders text after it opens, the content script redraws the marks it holds onto the new text, at a capped rate, without asking the background (`Channel.redraw`, [decisions.md](design/decisions.md)). It reads `pageMarks` again when the URL changes, after a lookup, and when `marks_changed` names the page.

**Turns.** Underlines may come a little late; the page they stand on must not get slower. A page with no looked-up place is never read: `textSurface` builds its index only at a selection. On a page with some, a draw works for `TURN_MS` (8 ms), shows what it found and lets the page run before its next turn (`nextTurn`). A redraw keeps the underlines that stand until it ends, so nothing blinks, and a draw under way ends with the run of Meng that began it.

**Fields.** A word selected in an input or a textarea is looked up as on the page (`fieldCapture`), with no anchor, since nothing can be underlined inside a field. In a field or an editor the M dot shows only after a mouse selection made a while after the last keystroke (`editingQuiet`); Alt+M always works.

**Manifest permissions.** `storage`, `unlimitedStorage`, `sidePanel`, `identity`, `alarms`, `activeTab`, `contextMenus`, `offscreen`, `system.display`, and `scripting`. `system.display` names the screen layout under which the quick lookup window keeps its place (`layoutKey`); it reads the screens' sizes and places only, and shows no warning (Chromium 158, `chrome.management.getPermissionWarningsByManifest`, 20/12/2026). `activeTab`, `contextMenus` and `offscreen` read the text in images, and none shows a warning at install: `activeTab` lets the background capture the visible tab only after the Alt+M shortcut (`commands`) or the image menu, and the background takes one picture for each (`granted`), `contextMenus` adds that menu item, and `offscreen` runs Tesseract. The extension pages allow `'wasm-unsafe-eval'` for Tesseract's bundled WebAssembly. `layers.js` and, on YouTube only, `video-panel.js` and `video-ai.js` are the web accessible files, at a per-session address (`use_dynamic_url`), so a page cannot fetch them to learn that Meng is installed. The image menu shows only where the content script runs. The extension does not request the `tabs` permission, because that permission shows a warning about browsing history, and the extension does not need it. The origins of the default backend, of the two AI providers (Anthropic and Google's Gemini API), and of the three dictionary sources are host permissions, and so are the three patterns the content script matches (`http://*/*`, `https://*/*`, `file:///*`). With `scripting` they let the background put a new version into the open tabs ("Updating without a reload" below). They add no warning: the install prompt already names every website because of the content script, and a real update from 0.5.3 went through without Chrome asking again or turning Meng off (Chrome for Testing 159, 31/12/2026, with an added `history` permission as the control, which did turn it off). Never `<all_urls>`: it alone would let `chrome.tabs.captureVisibleTab` take a picture with no press of the user. The origin of a self-hosted backend is one of those patterns, and Options still asks `chrome.permissions.request` for it, which matters when the user has limited Meng to some sites. Reading the clipboard for quick lookup is requested at run time too (`optional_permissions`: `clipboardRead`), only when the user turns on auto-paste in Options, so installing or updating Meng shows no new warning.

**Updating without a reload.** Chrome runs the content scripts of a new version only in pages that load after it, and cuts off the old ones in the pages already open. So on an install and on every update the background puts the new version into the open tabs itself (`takeOver`): the tabs on show first, then from the one used last, one after the other. In each tab:

1. `arrive` runs in every frame and sends one DOM event. A content script that Chrome cut off answers it: it ends its `Life`, which stops every listener, observer and timer and takes away what it drew, and hands over a `Handover` (the open card, whether Meng paused the video for it, the M dot, the addresses of the video's captions) and the fields it knew to hold a secret. All of it happens in one task, so the page never shows two Mengs.
2. The content scripts of the manifest run, the same files with the same matches. A page that was still loading may get them twice, and the second run finds the place taken (`Life.page`).
3. `resume` opens the same card or offers the M dot again. A lookup cut short comes back as the M dot, for the reader to press. The card on a subtitle waits for `youtube.js`, which draws the subtitles first.

The page could forge these events, so a script that still works ignores them, `arrive` lets through only the shape of a `Handover`, and nothing in one starts a lookup. A version from before this one cannot leave; its tab stays as it was until it is reloaded. A tab that does not answer within `TAB_WAIT_MS` holds up no other and does its part when it wakes. A discarded tab loads the new version by itself. The reasons are in [decisions.md](design/decisions.md).

**Quick lookup.** A word met outside the browser (in an editor, a terminal, a chat) is looked up in `quick.html`, a small window of its own. Of the manifest's two commands, `QUICK_COMMAND` is global: its key (Ctrl+Shift+1, Command+Shift+1 on a Mac) works from any app while Chrome runs, and the user changes it on Chrome's shortcuts page. The background opens the window with `openQuick` where the reader last left it under the present screen layout (`layoutKey`, `keptPlace`, kept on the device by `watchQuick`, never synced nor exported), else over the Chrome window used last (`quickPlace`), or brings the open one to the front and sends it a `QuickWake`; the side panel's ⋯ menu and Options open it the same way with the `open_quick` request. The box takes English and Vietnamese. `guessOf` works out on the device, with no AI call, what the text asks: English to explain or translate, Vietnamese to put in English (the page is then one of `SAY_URL`, `captureOf`), or a question Meng cannot answer yet, which the bird answers with the words it can look up. The button at the end of the box says which before the person asks, and where the guess may be wrong the foot of the card offers the other reading. A paste over the whole box is the lookup itself, with no Enter; typing and Enter is the other way in. Asking again for what is on show or on its way does nothing (`answers`): each ask is saved as a lookup of its own, and "look up again" is a button of the card. With auto-paste on, the window reads the clipboard once when the key is pressed, and `clipOf` holds back what does not read as English to look up (a password, code, a link) or is longer than a lookup: it is neither put in the box nor sent. Vietnamese on the clipboard is held back too, and sent at one press. Up to three words are a bare word (`wholeCapture`); longer text is translated as a passage, and each of its words can be picked for a word lookup in its own sentence (`wordCapture`). The window sends the same `LookupPortRequest` as a page and draws its card from the popup's rules (`quickView`). The same box, `QuickLookup`, stands first in the side panel for a word that is in the reader's head and nowhere on the page: there it reads no clipboard by itself, and while it holds a lookup or a note the page's list steps aside until the box is empty again (the X, Esc, or deleting the text). Every English quick lookup is saved under one page, `QUICK_URL`, which is not an address, with no anchor: no content script ever draws it, and the webapp lists it under the title "Tra nhanh".

**Words of Meng's own English.** A way to say something, or a word picked in a sentence that Meng translated, is shown and not kept: `Meng.lookup` with `save: false` leaves nothing on the device or in the vault, and what a way opens to (`Meng.entryOf`) costs no lookup. Only the button "Lưu vào kho từ" keeps it, as a word lookup of its own on `QUICK_URL` with the answer it was shown with (`Meng.keep`, `wayCapture`), and a second press discards it. When no lookups are left, the person's or the project's, the card of Vietnamese text shows the English of the dictionary's translator (`Meng.gloss`). A server that does not list `SAY_FEATURE` is sent none of these lookups: the card says the server is too old. The reasons are in [decisions.md](design/decisions.md).

**Video subtitles.** On a YouTube watch page Meng's subtitles show whenever YouTube's own captions are on: they follow the player's CC button and its C key, and Meng never turns captions on or off by itself. The M button in the player's controls opens Meng's settings panel; its switch "Phụ đề Meng" picks Meng's version or YouTube's own captions. The settings are remembered (`VideoPrefs`, part of `ExtensionPrefs`, saved with the `video_prefs` request). The feature is two more content scripts that the manifest loads on `https://www.youtube.com/*` only, and two files the subtitle script loads when they are first wanted, the panel and the AI button, so no other page runs a line of it. It adds no permission, and it calls the AI only when the reader presses that button ([decisions.md](design/decisions.md)).

**Meng's layers on a page.** Everything the content scripts draw on a page is an act of one stage (`stage.ts`, `stageOf`): ink (underlines, subtitles), invitations (the M dot, a red dot on an image), answers (the card, the reading frame), boards (Meng's panel on a player), and one voice for the bird, the toast, the note and the pill. A surface declares its act in `ACTS`, tells the stage what it opens (`Stage.opening`), asks it before it appears by itself (`Stage.may`), and leaves Esc to it (`Stage.escape`). A menu of the page's own comes first (`Stage.hostOpened`). The stage holds no element and listens to no event; its only timer runs while a silenced notice of a lasting state waits for the others to finish ([decisions.md](design/decisions.md)).

- `youtube-page.js` runs in the page's main world, where the player lives. It answers one DOM event (`TRACKS_WANTED`) with the video's list of caption tracks (`TRACKS_ANSWER`), which `trackListOf` checks again on the other side.
- `youtube.js` runs in the top frame, in the isolated world. It reads the English track and a Vietnamese one, with `fetch` from the page (`captionsUrl`): the video's own written Vietnamese track when it has one, else YouTube's translation (`pickTracks`). Then `sentencesOf` joins the caption fragments into sentences and cuts each sentence into units of at most two lines of `LINE` characters, broken at clause boundaries, and in a written track where its cues end, so a unit starts at its cue's own time. `withVietnamese` puts the translation of each sentence under it and deals a long one out over its units, at the written Vietnamese track's own cues. A track with no punctuation takes its sentence starts from the Vietnamese, which has punctuation (`timedSentences`), and falls back to pauses.
- The whole transcript is drawn as ordinary text inside the player, one block per sentence. By default the sentence being said shows whole, with the unit being said bright, the units already said a little dimmer and the units to come dimmest (`VideoView` `sentence`). A sentence longer than `PAGE` characters shows a page at a time while the video plays (`pagesOf`, cut between units, with an ellipsis at the end of a page) and whole once it is paused or hovered, and the Vietnamese under it is the whole sentence's, or its page's. The display zone of the panel switches to the short view, where only the unit being said shows, as film subtitles do (`unitAt`). There a paused unit that is a part of a longer sentence shows an ellipsis where the sentence goes on, and the button "Xem cả câu" in place of the Vietnamese, since half a sentence is never translated while the video is paused. The button stands there for a sentence or a video with no Vietnamese too, and only the setting that hides the Vietnamese takes it away. A pointer that rests on the words, or a press on that button, opens the whole sentence: its other units show above and below, dimmer, and the Vietnamese is the whole sentence's. It folds again after the pointer leaves, as the video plays, or at another sentence, and never while a card is open or text is selected. So the content script of the page needs nothing new: a click on a word (`Surfaced.lookUpAt`) or a drag is a lookup whose sentence is the whole sentence, marks come back underlined, the hover card and the side panel work, and the side panel's "go to" seeks the video (`SurfaceDeps.onFocus`). The card of a word clicked in the subtitle stands on that word, so its sentence stays on screen while the card is open, also when the video stops just past the sentence's end (`holds`). Once the video plays or is moved on to another sentence, the card closes (`Surfaced.closeCard`), so no card is left open out of sight for the next Esc. The two scripts share the isolated world and meet on one object, `surfaceHost`. A video's lookups are kept under `pageAddress`, the address with only the video's id.
- A pointer that rests on the subtitle for `HOVER_REST_MS` pauses the video, and the video plays again `HOVER_RESUME_MS` after the pointer leaves; a pointer that only crosses it does not pause. The panel's switch "Rê chuột thì dừng video" turns this off (`VideoPrefs.hoverPause`): the video then keeps playing and the hovered sentence stays put until the pointer leaves. Hovering an underlined word opens its card as on a web page, in fullscreen too, and moving to another underlined word switches the card at once. Closing a lookup's card plays the sentence again from its start, unless `VideoPrefs.replay` is off. Keys A, S and D go to the sentence before, replay, and go to the next. The Vietnamese line shows only while paused by default (`VietnameseMode`).
- The AI button stands at the right end of the Vietnamese line (`video-ai.js`, `createVideoAi`), only while that line holds a whole sentence of at most `LIMITS.sentence` characters and the video is paused or hovered. A press asks the background (`video_translate`), which takes the request only from a YouTube tab and calls `Meng.translate`: the sentence, three before it, two after it and the title of the video go out, never its address. The old line stays, dimmed, until the AI's takes its place; the star is then solid, and a press goes back and forth between the two. When there is no translation the old line stays and one line over it says why, with a button where the reader can do more than press again (`WAYS`): sign in, or set a key. The button itself stays under the pointer. The button names the price, unless a key on the device pays or the last answer on this page came from a held key: until then the page cannot know of one, and a price too high is the safe mistake. A press with the mouse leaves the focus alone, so the player's keys go on working. The background keeps the last `VIDEO_LINES` translations on the device by video and sentence (`keepTranslation`), and the AI's words show again the next time; a press for a sentence already kept, or being translated for another tab, asks nothing again. Signing out erases them, and they are neither synced nor exported. A sign-out leaves a mark (`setSigningOut`) until it has erased them, the text of images and who paid last, so the next worker finishes one that was cut short before anything kept is read.
- The text is the size of film subtitles times one of four steps (`VIDEO_SIZES`, default the second), changed with A− and A+ in the panel, and sits on a dark, soft or no background (`VideoBackground`).
- The panel (`video-panel.js`, `createPanel`) is drawn in a closed shadow root inside the player, so it works in fullscreen. Its first page holds the switch, the size, the Vietnamese line and the hover switch, then four zones that open in place like YouTube's gear menu: the words looked up in this video (a row seeks to its sentence and opens its card, `Surfaced.openPlace`), the display, the mouse and keys, and this video's subtitles with a report step. A report sends the video's address with the time, the sentence on screen in English and Vietnamese, the tracks used and the version, as the details of a `bug` report through the background (`video_report`), which takes the request only from a YouTube tab; the reader can withdraw it at once (`video_report_withdraw`).
- When captions are on, YouTube's own captions stay until Meng's are ready and come back when Meng fails or its switch is off, so the screen is never without captions because of Meng. When captions are off, Meng shows nothing.

**Files on this computer.** The content script also matches `file:///*`, so an HTML file opened from disk can be looked up like a web page. Chrome runs it there only once the user turns on "Allow access to file URLs" for Meng on `chrome://extensions`; the switch is off by default and adds no install warning. Without the `tabs` permission Chrome hides the URL of a file tab, as of a `chrome://` page. So when the active tab gives the side panel no answer, shows no web URL, and `chrome.extension.isAllowedFileSchemeAccess` is false, the panel's "no text" screen puts a note first (`fileHint`): it names the switch as Chrome labels it in Chrome's own language (`fileSwitchLabel`) and opens Meng's row on `chrome://extensions`. It may also show on a `chrome://` page, so it asks whether a file is open. With the switch on, a file page answers, so the note stays hidden. The page URL of a lookup on a file is its path on disk; the privacy page says so. A PDF that Chrome's own viewer shows from disk answers `PdfTabRequest` too, so the side panel's button opens it in Meng in one click like a web file; the content script answers `PdfRequest` only on `http` and `https` pages, because its `fetch` fails on a `file://` URL. The viewer reads that file itself (`fromPath` in the viewer), which Chrome allows an extension page under the same switch. No permission is asked and no host permission is added. Without the switch the tab never answers, and the user picks or drops the file as before.

**Sync timing.** The background sets a 30-minute `chrome.alarms` alarm that calls `meng.sync()`. `pageMarks` also calls `sync({ maxAge: 30_000 })` in the background each time a page opens. Each user write calls the sender at once.

**PDF.** The extension does not intercept opening a PDF file. The user opens the viewer from the side panel, with the button beside ⋯. On a tab where Chrome's own viewer shows a PDF, the side panel asks the tab's content script for its file (`PdfTabRequest`), names the file in its header, says it is a PDF with "Mở file này bằng Meng", and the same button opens the viewer next to that tab on that file (`viewerUrl`), read from the tab as below. Otherwise the user gives the empty viewer a file in one of two ways: by choosing a file on disk, or by pasting the URL of a file on the web. The user can also drop a file onto the viewer. With a URL, the viewer does not download the file itself and does not request permission for its origin. The user opens that URL in a Chrome tab, then the viewer asks the content script of that tab for the bytes of the file (`PdfRequest`). The content script fetches the URL of its own tab again, from the same origin, so it needs no host permission. If no tab has that file open, the viewer opens it in a background tab and reads it from there, as it does for a web file of "Gần đây" (below). A URL typed without its scheme is tried with `https://` first, and with `http://` first for this computer or the local network (`urlsOf`). A `file://` URL, from a tab or pasted, is read by the viewer itself once "Allow access to file URLs" is on (see "Files on this computer"); with the switch off it says so, names the switch as Chrome labels it (`fileSwitchLabel`), and offers Meng's row on `chrome://extensions`. Such a file opens with no URL in its `PageRef`, as a picked file does, so a lookup in it sends no path on disk to the server; only the device's "Gần đây" keeps the URL. The viewer also lists the PDF files open in other tabs (`PdfTabRequest`), so the user can pick one instead of pasting its URL. It lists the files it opened before under "Gần đây", on the empty screen and in the dock's file menu, each with its name, where it came from, the page it was left on and when it was last opened, and a button to remove it (`RecentFile`). A file on this computer that was opened from its tab opens again by its `file://` URL; one that was picked or dropped opens again through the handle Chrome gave when it was picked with `showOpenFilePicker` or dropped; Chrome asks once to allow reading it again, and a file that was moved or deleted is reported with a button to pick it again. A web file opens again by its URL: through a tab that has it open, or else through a background tab the viewer opens and closes itself, reading the bytes from that tab as above. A link that no longer leads to a PDF (expired, or behind a sign-in) is reported with a button that opens it in a visible tab. The list stays on the device and the file opens on the page it was left on (`PdfView`). The viewer is pdf.js's `PDFViewer`: it renders only the pages near the view, and has page navigation, zoom, fit to page or width, rotation, find, and a sidebar with the outline (with the page of each entry, `chaptersOf`), thumbnails and the notes. Its tools sit in a small dock floating at the bottom centre; scrolling down collapses the dock in place to the page number and scrolling up brings it back (`DOCK` holds the rules). It has no download and no print. Ctrl and the mouse wheel, or a pinch on a trackpad, zoom the file and never Chrome's page, whose zoom every page of Meng shares; Ctrl+0 also puts Chrome's zoom back to its default. Before a file is open, Chrome's own save, find and zoom keys do nothing there. A selection on a page can be highlighted in one of four colors, with an optional note (`PdfNote`); the sidebar lists them. A highlight is drawn as one band per line under the text layer (`lineBoxes`), so a justified line shows no gaps between its words. A highlight with a note shows a small speech bubble in its color just above its end (`paintNotes`); the pointer on the bubble shows the first lines of the note above it, a click opens the note card below the highlight's last line, where a click on the text edits it in place and saves as it is typed. A click on a highlight with no note opens a small toolbar under it: its color, a note, a lookup and delete (`HighlightTools`). The card and the toolbar flip above near the edge of the window and never cover the highlight or its bubble (`besideNote`, `peekPlace`). Every change to the highlights and notes of the open file is a step of one history, kept for as long as the tab: Ctrl+Z or ⌘Z takes the last back and Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y makes it again, up to `HISTORY_STEPS` steps, with no time limit (`record`, `undo`, `redo`). A step holds only the highlights it touched, so a change another tab made meanwhile stays. In the note's text box the keys belong to the text box, and a round of writing is one step. A delete says so for a few seconds above the dock, with the key that brings it back; other undos scroll to the highlight, flash it once and say what came back in a small dark line. A selection may run over two pages in a row, never more (`spanFits`): it is one highlight in two pieces (`PdfNote` `next`), and a lookup over the page break joins the two pages, a word cut by a hyphen whole again (`readPrinted`, which reads the sentence and the paragraph from the lines as they are printed). A selection over three pages or more takes neither, and a line where the strip would stand says so. They stay on the device, in `chrome.storage.local` under the file's fingerprint (`notesKey`), so the same file shows them again however it is opened. They are not vault data: they do not sync, are not in the export, and stay after sign-out. The reader can also save them into the file itself, from the file menu or with Ctrl+S (⌘S on a Mac): each becomes a standard PDF highlight whose author is Meng (`NOTE_AUTHOR`), with its note as the comment, so other PDF readers show them. pdf.js appends the change to the end of the file (`rewrite`), so the bytes the file had stay as they were. A file picked or dropped on this computer is written in place once Chrome allows it; any other file (from the web, or from a `file://` tab) is saved as a new file the reader names, which the next save writes. Until then a bronze dot on the file menu and a line in the notes list say that some notes are not in the file. Before writing in place, Meng reads the file on disk again: if another app changed it since it opened, the notes are written onto the file as it is now, so that app's changes stay; if it has become a different file (another fingerprint), Meng does not write over it and offers to save a new file. When a file opens, Meng reads its own highlights from it (`scanFile`, `readNotes`), known by their author and one of Meng's four colors (`isMengColor`): one this device does not hold joins the notes, unless this device knew it in the file and dropped it since (`learnNotes`), and the viewer shows the file without them, since Meng draws them itself. A file locked with a password, or whose permissions forbid adding notes, is not written. A file that a digital signature covers as it is (`signedToEnd`) is saved as a new file, with a line saying why, so the original keeps a valid signature. The dock's view menu can split the view into two panes on the same open file, each with its own page, zoom and scroll, and a divider to resize them. The pane last clicked or scrolled is the active one: the dock, find, the sidebar and the side panel's "go to" act on it. A page rendered in both panes shows its underlines and highlights in both (`Region` mirrors). The split, the share of the width and the page of each pane are remembered per file on the device (`PdfView`). While a file loads, the viewer shows what it is doing (fetching from the tab, opening, reading the text of page x of y), in a small card above the dock once a file is open. A text layer exists only for a rendered page, so the viewer also reads the text of every page with `getTextContent` (`textOfContent`), in the order the text layer would hold it. Each PDF page is a `Region`: a rendered page is searched in its DOM, any other page in that text, where its places are found and counted but have no range until the page renders. Going to such a place from the side panel scrolls to its page first. Meng PDF reads the text in a file's pictures on the device, with the same Tesseract files as images on the web, in the viewer itself (`createScanner`): the viewer draws the page, so no picture of the tab is taken and none leaves the device. A page whose text holds no word (`textless`) and that paints a picture is read whole; on a page with text only its figures are read (`scanTargets`, `isFigure`); a page with no picture is never read. The picture is drawn at up to four times its size and its light evened out first (`flatten`). The page in view and the next are read as they come into view, one at a time (`startScanRun`), with a light sweeping over the page and a line above the dock that says Meng reads it on this computer; the first page read in a file says how to look a word up and offers to read the whole file, which goes on page by page with its progress and a button to stop, and goes on when the file opens again. The words read become invisible text in the page's text layer (`layScan`) and join its text (`withScan`), so selection, the M dot, lookups, underlines, highlights and find work as on text. A double click or Alt+M on a picture not read yet reads its page first and then picks or looks up the word under the pointer. A word Tesseract is not sure of (`UNSURE_BELOW`) is kept, and the view menu's switch draws a dotted line under such words; a page where nothing could be read says so once. The card of a word read from a picture says so on a quiet line, with "đã sửa" once the reader typed the word. A single word Meng was not sure of is not looked up at once: the card says what Meng read and what it may be, the word of the same file read clearly that looks most like it (`guessWord`), with a button to look that up and one to type the word (`SurfaceDeps` `scanAt`, `retyped`). A page turned by its `/Rotate` is read upright and its words are laid back on the page turned (`turnBox`). What was read stays on the device under the file's fingerprint, page by page (`scanKey`, `scanIndexKey`), so a file opened again is never read twice; it is not vault data, never syncs, and the file menu erases it (`forgetPdfScans`), as sign-out does (`forgetOcrLayers`). Where a page paints its pictures is read from its operator list (`imageBoxes`, `pictureAt`); a picture over most of a page with text is its background and does not count.

### 3.6 Keys held at Meng

Anyone signed in may send one Anthropic key to Meng and have it pay for their lookups on every device. A server offers this only when `MENG_KMS_KEY` is set; it then lists `HELD_KEY_FEATURE` in `RemoteConfig.api.features`, and the webapp shows the page `#/nhom/ai` (`HeldKeyScreen`). The key a user sets in the extension is a different one and never leaves the device.

**Who pays, in order.** A key on the device comes first, and the server never hears of that lookup until it is saved. Of the lookups and sentences that reach `POST /v1/lookups` and `POST /v1/translations`, `takeLane` tries the caller's held key, then the key of the lead of their group (section 3.7), then the project's quota. The user is not asked: the later payers cost them nothing. The receipt says who paid (`held_key`, `group_key`). The extension shows it in two places: Options lists what can pay in this order, the one that pays now open with what is left (`payersOf`), and a lookup card names the payer in the tooltip of its AI sign, with one line on the card after the server changed the payer by itself (`createPayer`).

**What the key is.** `sealed` is the ciphertext of Cloud KMS (`kmsSealer`), made with the account and the vendor as additional authenticated data, so a ciphertext copied to another account's row does not open. The plain key exists in the memory of the server while it is sealed and during each call to the vendor. No log, response, export or error text holds it. Whoever runs the server can still read it at that moment, and the page that takes the key says so.

**What the key can do.** `heldLane` calls only the adapters in `HeldParts`, each at the vendor's fixed official address, never at `ANTHROPIC_BASE_URL`, and only the models the adapter lists. The prompt and the length of the answer are those of every quota lookup. No route takes a prompt. The text of a lookup is still the caller's, at most `LIMITS` long, and its raw answer comes back to them, so someone who tries may talk the model into another task. What bounds that is the length, the lookups a day and the monthly cap, and the page promises no more than those.

**Limits.**

- The owner picks a monthly cap from `HELD_KEY.caps`. Meng cannot read the limit or the balance at Anthropic, so it counts by its own price table. The gate holds `HELD_KEY.holdMicroUsd` for a running lookup, more than any lookup costs, and `settle` moves the counter to the real cost, so lookups in parallel cannot pass the cap together. The spend belongs to the `QuotaKey`: deleting the key or the account and sending one again does not start the month again.
- One account per key: the row carries an HMAC of the key under the signing key, and a second account that sends the same key gets `held_key_taken`. Otherwise one key sent by many accounts would fill the server's room.
- One key per account, `MENG_HELD_KEYS_MAX` keys per server, and `HELD_KEY.lookupsPerDay` ledger rows per key and day.
- Sending a key asks the vendor whether it works, which could serve to test stolen keys, so that route has two buckets of its own ([api.md](design/api.md), "Rate limits").
- `heldSecretProblem` refuses an admin key and the token of a Claude subscription before any call. It requires no prefix: Anthropic adds kinds of keys (`sk-ant-usr-` for a personal key), and whether a key works is Anthropic's answer, asked before the key is kept. A key scoped to a whole organization works only when each request names a workspace, so Meng reads that answer as a refusal and the page asks for a key scoped to one workspace.

**When the vendor refuses.** The request did no work, so `leaveHeldLane` removes its ledger row and the same lookup goes on with the next payer. A key the vendor calls wrong (a 401, a 403 that Anthropic itself wrote as `permission_error`, or the 400 for a key scoped to no workspace), or whose account has no money or limit left (`ProviderError.spent`), rests for `HELD_KEY.restMs`, and its owner sees why on the page of the key. The first lookup after the rest tries it again, and an answer clears the trouble. An overload, a rate limit or any other 403 rests nothing. A failure after the request was sent is not asked again, because the vendor may have charged for it.

**Not a synced entity.** The row is deleted for good, by its owner or with the account, and no device ever holds it. Backups keep the ciphertext until they are deleted; `HeldKeyStatus.backupDays` tells the owner how long. A restore brings back deleted and paused keys, so the operator runs `meng held-keys pause-all` on the restored file, and each owner turns theirs on again.

**The operator's switches.** `MENG_HELD_KEYS` is `open`, `closed` (no new key) or `paused` (no key is used either). `meng held-keys owners` lists the owners' emails, for writing to them after an incident, and `meng held-keys delete <email>` removes the key of one owner. When the server starts it seals and opens a test text (`checkSealer`) and logs whether the KMS key works, since a wrong role or scope would otherwise show only to the first person who sends a key. The admin page shows only counts (`AdminOverview.heldKeys`). [deploy/gcp/README.md](../deploy/gcp/README.md), "Keys held at Meng", has the setup and what to do after an incident.

**Other vendors.** Each row names its vendor, `HeldKeyStatus.offers` lists what the server takes, and `HeldParts.providers` is where a second adapter goes. v1 takes Anthropic only (decisions.md).

### 3.7 Groups

A person who keeps a key at Meng may share it with one group, such as a class. The lead creates the group on `#/nhom` (`GroupScreen`), sets two limits, and sends an invite link (`#/vao/<code>`, `InviteScreen`). A member's lookups then go on the lead's key, inside those limits. A server that holds keys also lists `GROUP_FEATURE`.

**One group per person.** A person leads a group or is in one, never both. `createGroup` needs a held key. The lead's own lookups are not the group's: they go on their key as before.

**Limits.** The lead picks from `GROUP.sizes` and `GROUP.perDay`, and the form shows what a full month could cost. `reserve` checks the member's day, the group's day (`size` times `perDay`), and the lead's own cap and rows in one step (section 3.2), so members at the same time never pass any of them together. Past a limit, or while the group or the key is paused, resting or deleted, the member's lookup goes on with Meng's quota, and nobody is blocked. A smaller size keeps everyone who is in.

**The invite.** A code has ten characters from `INVITE_CODE`, works for `GROUP.inviteMs`, and lets in anyone who has it and is signed in. A new code stops the old one, and taking a member out makes a new code, or they could walk back in. Before sign-in the page asks `GET /v1/invites/{code}`, which tells the two names, the limits and whether the group is full. Google's sign-in comes back to the first page, so the code waits in the tab's session storage (`keepInvite`).

**What each side learns.** Before the button that joins, the page says four things: what the member gets, what the lead sees, where the text goes, and that they can always leave. The lead sees the name the member typed, a masked email (`maskEmail`) and the number of lookups of today, and never a word, a sentence or a date of a lookup. The number is live, so a lead who keeps asking for it can tell about when a member looks words up. The word, its paragraph and the title of the page go to the lead's account at Anthropic, whose logs the lead may be able to read, so the page says that too. Meng sends the vendor nothing that names the member.

**Leaving.** A member turns the group's AI off (`uses`) or leaves at any time. When the lead takes someone out, the row stays with `removedAt` until that person puts the note away or joins another group. Deleting the group or the lead's account deletes its members' rows. None of these rows is a synced entity.

**When something is wrong.** Anyone signed in can report a group from the invite or from their own page. The report goes with the others (`POST /v1/reports`) and carries the id of the group. `meng groups pause <id>` then stops the group and its invite. Its lead can neither start it again nor create another: `stopGroup` writes the lead's `QuotaKey` to `group_blocks`, which stands after the lead deletes the group, or the account and signs in again, until `meng groups resume <id>`. A lead who comes back with another Google account is another person to Meng, and the next report has to catch that; `meng groups list` shows every group with its lead's email. Names lose control and format characters and are at most `GROUP.nameLength` characters (`cleanName`), so a name cannot pose as other text of the page.

---

## 4. Invariants

The statements below must hold at all times. Most are enforced by a type or by a transaction. The rest need tests in [design/tests.md](design/tests.md).

**Content and money**

- The client cannot send a prompt. `Capture` has no prompt, mode, or key field. `PromptInput` has no URL field.
- The server saves content only for signed-in users, never a lookup asked with `save: false`, and a translated sentence for nobody. `Tx.vault` needs a `UserId`, and the `Principal` of a guest has no such field.
- A BYOK key does not leave the device. `UsageReport` has no content field and no lookup id.
- A key held at Meng got there because its owner pasted it into the webapp. It reaches the store only as a ciphertext bound to its owner and vendor, no response or log holds it, and it goes only to the vendor's official address, only from `runLookup` and `translateSentence`, only for a lookup or a translated sentence of its owner or of a member of the group they lead.
- A held key never spends more than the cap its owner chose for the month, by Meng's count, and a lookup it pays for touches no counter of the project.
- A member never makes more lookups on a group's key than the lead allows in a day, and the whole group never more than `size` times that.
- No answer that a lead can get holds a word, a sentence, a page or the time of a member's lookup. The count of today is live, so it tells when it moves.
- No route that a guest can call leaves a new row per request. `POST /v1/usage` only adds to a daily counter. Counting active people writes one row per period, never a key. A quota lookup that the provider did not accept leaves no row.
- Each account has a storage cap, and each identity has a cap on ledger rows per day. No account can fill the disk of the whole instance.
- No route returns a list without a cap.
- Each AI call the project pays for has a ledger row, inserted before the call, in the transaction that checked every counter. That row is removed only when the provider did not accept the request or, for a translated sentence, had written nothing.
- A budget counter always equals the total rebuilt from the ledger (the table in section 3.2).
- Once a request has reached the provider, the units recorded never drop to 0.
- The personal quota does not reset when an account is deleted and created again.

**Vault**

- Every write rule of the vault runs in one place, inside `Store.write`. Code that runs in the browser cannot import `@meng/core`.
- A `rev` is never issued twice for two different contents, even after a restore.
- `LookupFacts` is written once and is `readonly` throughout.
- No synced entity is deleted without leaving a tombstone, unless the whole account is deleted. The device sends back every row the server lacks, so a row that vanishes without a trace comes back to life.
- An id with a tombstone never comes back to life. The three paths that write a lookup all stop at a tombstone: `commitDraft` (including when `closeGate` calls it at the end of a stream), `openGate`, and `mergeImported`.
- `Lookup` is a union, and in `word` mode `lemma` is not null.
- Entities on the wire and `ImportEntity` carry no index keys, and `ImportEntity` carries no `rev`, so the server cannot wrongly accept either from a file.
- For a file with no two rows under the same key, the result of an import depends only on the set of entities in the file and the state of the vault, not on the row order or the batching. That holds while the vault is under its storage cap. When a batch hits `vault_full`, which rows get in depends on the order. Every file that Meng exports has exactly one row per key.

**Device**

- The replica is never read or written under an account other than the one in `session`.
- Only sign-out deletes the replica of an account. An expired session, a mismatch with the server, or a pull from the start deletes no row. Replica rows left on a device with no session are deleted at the next sign-in ([flows.md](design/flows.md), "Sign-in").
- A lookup that has started has a draft on disk before the AI call goes out. A result that has arrived is on disk before any request carries it to Meng.
- A draft leaves the device only when the server has returned a final verdict for it, or when the user discards it, one at a time or through the discard choice at sign-out. Sign-out never silently deletes a draft, in any state.
- A guest draft belongs to the first account that signs in after it. The attachment is part of the sign-in transaction, and does not depend on whether any sync runs.
- The changes of a device reach the server in exactly the order the user clicked. A change or a draft that the server never accepts does not block the ones after it for more than 5 syncs.
- A guest on BYOK can look up, save, underline, and export while the server does not answer or hangs, even on the first run.
- After a sync whose comparison ends at step 4 (section 3.3), the replica and the vault hold the same set of (key, rev) in every entity family the device knows.
- After a server restore, three things return to the server from each extension: rows the server no longer holds, erases, and changes still in the queue. An edit accepted after the backup point on a row the backup still holds does not return.
- The device never deletes a replica row because the server refused to take it back.
- A change leaves the device only after the pull of the same sync has settled, so it does not reach the server before the row it targets.
- A token goes only to the server that issued it.
