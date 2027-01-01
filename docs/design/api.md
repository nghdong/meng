# Meng API

> Part of the [v1 design](../design.md). HTTP is a thin layer over `Vault`, `runLookup`, `translateSentence`, `pullPage`, and `Store.read`. The account routes and `POST /v1/usage` write directly with one `Store.write`. The `Routes` table in [`@meng/wire`](../../packages/wire/src/index.ts) lists the endpoints as types, with what the client sends and what the server returns. This file records the conventions and the semantics that the types cannot express.

## Conventions

- **Authentication.** A request carries exactly one of three credentials, and `authenticate` turns it into a `Session`. The three are different token types and are not interchangeable (see "Accounts" below). A guest can call the endpoints marked "guest" in the table below, and a user can call the endpoints marked "user". A guest who calls any other endpoint receives `401 unauthenticated`. A user who calls `POST /v1/usage`, the guest-only endpoint, receives `403 forbidden`. The endpoints marked "public" and the `/oauth` routes do not go through `authenticate`, because the caller has no token yet. The one exception is `POST /oauth/revoke`, which goes through `authenticate` because it revokes the session of the access token that comes with it.
- **Versioning.** Routes carry the `/v1` prefix, which only gains additions and never changes meaning. If a meaning ever has to change, `/v2` runs alongside it and `/v1` stays for at least 6 more months. The client sends `Meng-Client: extension/1.4.2` or `web/<build>`. An extension older than `RemoteConfig.minClient` receives `426 client_too_old`. The webapp is always the build that the server serves.
- **Compatibility in both directions.** The extension updates itself through the Chrome Web Store, while a self-hosted server updates when its owner chooses. So both directions of version skew must work:
  - *Old client, new server.* The client reads responses loosely: it ignores unknown fields, unknown stream events, and unknown `Entity.type` values, shows an unknown `AnswerSection.key` by its `label`, and keeps unknown values of the `Open` lists as they are. Adding a `ContractId`, a payer source, or an entity type does not stop an old client from syncing. A new entity type always opens a new family, so the fingerprints of the families that an old client knows keep their meaning.
  - *New client, old server.* The server reads requests strictly, and an unknown field is `invalid_request`. An old server must not silently ignore a field that a later version added. The client sends a field, or calls an endpoint, that was added after the first version of `/v1` only when the server names that feature in `RemoteConfig.api.features`.
  - The rules that derive index keys are not part of this contract. Each side derives its own keys ([design.md](../design.md) section 3.1).
- **Errors.** An error body is `{ "error": MengError }`. The HTTP status comes from `ERRORS`. An error after the stream has opened goes in the `done` event.
- **Bodies that are not Meng's.** A captive portal, a WAF, or a self-hoster's proxy can each return its own `200`, `403`, or `502`. `readResponse` returns null for any body that does not have Meng's shape, whatever the status, and the client treats null as "no verdict yet".
- **Size limits.** `BATCH` holds every number. A request body is at most 1 MiB. A batch carries at most 50 drafts, 200 changes, 200 import entities, or 100 usage reports. A read page holds at most 500 rows, and the server lowers a larger `limit` to that number. The length of each field follows `LIMITS` and is counted in Unicode code points, not UTF-16 code units, so an emoji counts as one. `parseRequest` enforces those numbers on every request, the `raw` of a BYOK draft included. `maxTokens` cannot cap the number of characters that the provider returns, so `explain` stops `raw` at `LIMITS.raw` and reports `stop: 'max_tokens'`. A batch over the limit receives `413 too_large`. The client splits batches with `chunk`, by both item count and byte count. A batch of 200 long passages can weigh more than 1 MiB, while one item within `LIMITS` always fits in a batch.
- **Rate limits.** Every request passes through exactly one bucket of `RATE_LIMITS` (two for `POST /v1/held-key`), read requests and requests that the budget gate will refuse included. A request over the limit receives `429 rate_limited` with `retryAt`. The counters live in the memory of the process.

  | Bucket | Cap | Counted by | Applies to |
  |---|---|---|---|
  | `anonymous` | 600 per minute | client address | public endpoints, webapp files, the OAuth steps except the two of `sign_in`, exchanging a code or a secret for an access token, and every request refused before its own bucket |
  | `sign_in` | 120 per minute | client address | `GET /oauth/authorize` and `GET /oauth/agent/authorize`, whose query is at most `AUTHORIZE_QUERY_MAX` characters |
  | `guest_grant` | 60 per hour | client address | issuing a guest token |
  | `lookup` | 20 per minute | principal | `POST /v1/lookups` and `POST /v1/translations` together |
  | `write` | 60 per minute | principal | drafts, changes, file import, account deletion, session revocation |
  | `read` | 120 per minute | principal | every `GET` under `/v1` without `search` |
  | `search` | 20 per minute | principal | a `GET` with `search` |
  | `usage` | 30 per minute | client address | `POST /v1/usage` |
  | `held_key` | 5 per hour | principal | `POST /v1/held-key` |
  | `held_key_address` | 20 per day | client address | `POST /v1/held-key`, after `held_key` |
  | `report` | 20 per hour, counting only the reports the server kept | client address | `POST /v1/reports` |
  | `report_bytes` | 64 MiB of bodies per hour, every body counts | client address | `POST /v1/reports` |

  When the extension's guest token request is refused with `rate_limited`, the client reports `guest_grant_limited`, so the popup and Options say that many devices on this network just started, instead of "too fast".

  `anonymous` counts by address because its requests carry no usable token. Either they have no token, or they were refused before the route's bucket (a wrong token, a token of a deleted account, a guest token on a user route, a user token on a guest route, a client that is too old, a route that does not exist, a malformed body). `guest_grant`, `usage`, `report` and `report_bytes` count by address because anyone can get a guest token for free, so a bucket per principal cannot stop someone who gets a new token for each request. The client address comes from `MENG_TRUSTED_PROXY_HOPS`. With 0 it is the address of the socket, and with n it is the nth entry from the right of `X-Forwarded-For`. The client writes the rest of that header itself, and the server does not trust it. The server groups IPv6 addresses by their /64 prefix.

  The `read` and `search` buckets exist because every query runs synchronously on one connection, so one slow read makes everyone else wait ([design.md](../design.md) section 3.4). For the same reason, no endpoint returns a list without a cap.
- **Verdicts for what the device sends.** Drafts, changes, and the entities that the device sends back all travel in batches, and each item gets its own verdict in the response body.

  | Response | That item |
  |---|---|
  | A final verdict in the body: `saved`, `replayed`, or `rejected` for a draft, and `applied`, `duplicate`, or `rejected` for a change | leaves the queue. A `rejected` draft stays on the device in that state. A `rejected` change stays on the device, parked with that code |
  | `in_progress` for a draft | stays. The next sync sends it again. It does not count as a failure |
  | The whole request fails with no verdict per item | stays. If the request carried several items and the failure is of the kind that counts toward the 5 (table below), the device resends the items one at a time. If the failure does not count, the device stops that send until the next sync. If the request carried one item, see the table below |
  | The 5th failure of the same item | a draft becomes `rejected`. A change is parked (`parked`), and the changes after it go ahead |

  When a request that carries exactly one item fails, the failure is one of two kinds, and only the second kind counts toward the 5:

  | The whole request fails because of | Counts as a failure |
  |---|---|
  | A network error, a timeout, `401`, `426 client_too_old`, `429`, `503` | no. These are failures of the connection, of the session, or of the send rate, and a later resend will go differently |
  | `500 internal`, a code from `FINAL_ITEM_ERRORS` for the whole request, or a body that is not Meng's | yes, if the pull of the same sync succeeded |

  The condition "the pull succeeded" separates a failure of the item from a failure of the connection. A lost network or a captive portal breaks the pull too, so no item counts. The device parks an item only when the server can answer and that item alone does not get through.

  The device sends changes only at the end of a sync, after the pull step of that sync has succeeded. So the condition "the pull succeeded" always holds for changes. A draft carries everything the server needs, so the device sends drafts at any time.

  A row that the device sends back after the server rolled back follows the same count. After 5 failures, or when the server refuses the row with a final code, the device parks the row. The device does not delete it.

  The user sees everything that is parked. A `rejected` draft shows in the history, and `Meng.resend` or `Meng.discard` handles it. A parked change shows through `Meng.parked` with its last error code, and `Meng.resendChange` or `Meng.dropChange` handles it. A row that could not be sent back shows through `PendingSummary.unreturned`, and `Meng.retryReturns` tries again.
- **Request forgery protection for the webapp.** The session cookie is named `__Host-meng`. It has `HttpOnly`, `Secure`, `SameSite=Lax`, and `Path=/`, and it lives 180 days (`Max-Age=15552000`). The `__Host-` prefix stops a subdomain of the same site from overwriting the cookie. Every non-`GET` request that carries the cookie must have an `Origin` header equal to `publicUrl`, or it receives `403 forbidden`. When a request has an Authorization header, the server ignores the cookie and makes no `Origin` check. A cookie that does not point to a live `web` session receives `401 session_expired`.
- **Untrusted content in the webapp.** Text taken from pages and the answers of the AI render in the same origin that holds the cookie. The server sends `WEB_CSP` with the webapp's files: only their own scripts run, and the page connects only to the server that sent it. `X-Content-Type-Options: nosniff` goes with them. The webapp shows page text and answers only as text, and it creates only `http(s)` links.
- **Webapp files.** At start-up the server reads every regular file in the webapp's build directory into memory once (`loadWebFiles`), and it skips symbolic links. `GET /` returns `index.html`, and every other file is served at its own path, such as `/assets/index-…js`, through the `anonymous` bucket. Any other path is still a JSON `404 not_found`, and no path reads the disk. If the build directory is missing, or `index.html` is missing, the server prints one line at start-up and `/` returns `404`. The webapp routes by hash (`#/words`), so the server needs no fallback to `index.html`.
- **Validation at the boundary.** `parseRequest` turns JSON into domain types once. The code inside trusts the types and does not check them again.
- **Timeouts.** Every client request has a 10-second timeout, except `POST /v1/held-key`, which waits for the vendor and the key service and has 30 seconds, and `POST /v1/translations`, which waits for the AI and has 30 seconds. The stream of `POST /v1/lookups` instead has a 30-second timeout between two events, and the server sends a `: ping` line every 15 seconds. A timeout is `offline`.
- **Operational logs.** The logs never record a request body. They record only ids, error codes, and token counts.

## Endpoints

| Endpoint | Who can call | Request → Response | Calling again |
|---|---|---|---|
| `POST /v1/lookups` | guest, user | `{ capture, force, save? }` → a stream of `LookupEvent` | the key is `capture.id`. See "Quota lookups" |
| `POST /v1/translations` | guest, user | `SentenceDraft` → `SentenceTranslation` | `409` once the id has run. See "Translating a sentence" |
| `POST /v1/drafts` | user | `{ drafts }` → `PushDraftsResult` | insert-if-absent by id. See "Pushing drafts" |
| `POST /v1/usage` | guest | `{ entries }` → `204`. Each entry is a `UsageReport`, with no content field and no id. A user token → `403 forbidden` | additive, so the device does not send again. See "Usage reports" |
| `POST /v1/changes` | user | `{ changes }` → `AppendResult` | each change by its `id` ([design.md](../design.md) section 3.1, "Rules of `Change`") |
| `GET /v1/sync?cursor&limit` | user | → `SyncPage` | read-only. See "Sync" |
| `GET /v1/words` | user | `WordQuery` → a page of `WordSummary` | read-only |
| `GET /v1/words/{lemma}` | user | → `WordDetail`, or `404`. It does not contain the lookups of the word, which are read through `GET /v1/lookups?lemma` | read-only |
| `GET /v1/lookups` | user | `LookupQuery` → a page of `Lookup` | read-only. The read path for passage lookups, for hidden lookups, and for every lookup on one page |
| `GET /v1/ignore-rules?cursor&limit` | user | → a page of `IgnoreRule` | read-only |
| `GET /v1/vault/export?cursor` | user | → `ExportPage`, a page of `ImportEntity` and the cursor of the next page | read-only, by key. Tombstones are not exported. See "Export and import" |
| `POST /v1/vault/import` | user | `{ entities }` → `ImportResult` | per `mergeImported`, which only adds what the vault lacks, so calling again changes nothing |
| `GET /v1/me` | guest, user | → `Me`. `principal.admin` is true for a webapp session that the admin routes answer, and absent otherwise, so the webapp shows the admin link without calling them | read-only |
| `POST /v1/me/delete` | user | `{ confirm: 'delete' }` → `204` | calling again → `401`, because the account no longer exists |
| `GET /v1/grants` | user | → every live `GrantView` of the account, meaning neither revoked nor unused for more than 180 days. `current` marks the session of the request itself. The list is not paged. The server filters the newest `BATCH.page` sessions that `Reads.grants` returns | read-only |
| `DELETE /v1/grants/{id}` | user | → `204`. Revokes one of the caller's own sessions, the current one included. The id of another account, or an id that does not exist → `404 not_found`. The owner check runs in the same `Store.write` as the revocation | calling again → `204` |
| `GET /v1/budget` | public | → `Budget`, the project units spent this month and the cap | read-only |
| `GET /v1/held-key` | user | → `HeldKeyStatus`: whether the server takes a key now, the caller's key as `HeldKeyView`, and what may be sent. On a server that holds no keys, the held key and group routes are all `404 not_found` | read-only |
| `POST /v1/held-key` | user | `HeldKeyDeposit` → `HeldKeyStatus`. See "Held keys" | replaces the key |
| `POST /v1/held-key/change` | user | `HeldKeyChange` → `HeldKeyStatus`. `paused: false` also ends a rest. No key → `404 not_found` | sets the same values |
| `DELETE /v1/held-key` | user | → `HeldKeyStatus` with no key | changes nothing |
| `GET /v1/group` | user | → `GroupStatus`: the group the caller leads, or the one they are in, or the one they were taken out of. See "Groups" | read-only |
| `POST /v1/group` | user | `GroupDraft` → `GroupStatus` | calling again → `409 leads_group` |
| `POST /v1/group/change` | user | `GroupChange` → `GroupStatus`: the pause and the two limits | sets the same values |
| `POST /v1/group/invite` | user | → `GroupStatus` with a new invite code; the old one stops | makes another code |
| `POST /v1/group/remove` | user | `{ member }` → `GroupStatus` without that member, with a new code | calling again → `404 not_found` |
| `DELETE /v1/group` | user | → `GroupStatus` with no group | calling again → `404 not_found` |
| `POST /v1/group/join` | user | `GroupJoin` → `GroupStatus` | a member of that group changes nothing |
| `POST /v1/group/leave` | user | → `GroupStatus`. Also puts away the note of a person who was taken out | changes nothing |
| `POST /v1/group/use` | user | `{ uses }` → `GroupStatus` | sets the same value |
| `GET /v1/invites/{code}` | public | → `GroupInvite`: two names, the limits, whether the group is full. No such code, an old one, or a group the operator paused → `410 invite_expired` | read-only |
| `POST /v1/reports` | guest, user | `ReportDraft` → `ReportReceipt`. The body cap is `BATCH.reportBytes`, not 1 MiB. See "Reports" | each call keeps one more report |
| `DELETE /v1/reports/{id}` | guest, user | → `204`. Deletes a report the caller sent. Another sender's code, or a code that does not exist → `404 not_found` | calling again → `404` |
| `GET /v1/config` | public | → `RemoteConfig`; `lookupsKept` (since PR 13) is how many lookups an account keeps, 0 for all, and an older server leaves it out | read-only |
| `GET /v1/admin/overview?range` | admin | `range` is `day`, `week` or `month` → `AdminOverview`: the totals and the bars of the admin page. See "The admin page" | read-only |
| `GET /v1/admin/users?range&cursor&limit` | admin | → a page of `AdminUser`, by lookups in the range, then by last use | read-only |
| `GET /v1/admin/reports?cursor&limit` | admin | → a page of `AdminReport`, newest first | read-only |
| `GET /v1/admin/reports/{id}` | admin | → `AdminReportDetail`. A report that is gone (deleted by its sender, or expired) → `404 not_found` | read-only |
| `GET /v1/admin/reports/{id}/images/{index}` | admin | `index` is the place of the image from 0 → `AdminReportImage`, the bytes in base64 | read-only |
| `GET /healthz` | public | → `200` when the server can open the store | read-only |

An admin is a webapp session (the cookie, never a token) of an account whose verified Google email `MENG_ADMIN_EMAILS` lists. Every other session, a guest token included, gets `404 not_found`, as if the route did not exist, before its query is read, so a malformed query gets `404` too; a call with no session gets `401` as on every route. The answers carry `cache-control: no-store`, because they name accounts.

Every read route of the webapp (`words`, `lookups`, `ignore-rules`) calls the `LibraryReads` of `Store.read`, the same interface that the extension calls on the replica. There is no separate endpoint for dictionary entries. Entries that the device fetched itself go up through `POST /v1/vault/import` and come down through sync.

## Quota lookups (`POST /v1/lookups`)

`runLookup` runs three steps: gate, stream, close. The gate (`openGate`) is one transaction and checks the cases in exactly this order:

| The gate sees | Outcome | AI | Ledger |
|---|---|---|---|
| User, the vault already has this id (a lookup or a tombstone) | `done` with `replayed` | no | unchanged |
| User, `decideRecall` returns replay | `done` with `replayed`, pointing at the old lookup. Nothing is saved under the new id | no | unchanged |
| User, `decideRecall` returns reuse | saves a new record that copies the answer, then `done` with `reused`. If the vault is full, the "vault full" row below applies | no | unchanged |
| The ledger already has a row for this id, still `reserved` | `409 in_progress` | no | unchanged |
| The ledger already has a row for this id, closed | `409 already_processed` | no | unchanged |
| User, vault full | `done` with `unanswered` and the error `vault_full`. Nothing is saved, because the server does not call the AI for an answer it has no room to save. The gate treats the vault as full when `bytes + LARGEST_LOOKUP_BYTES > vaultBytes`, that is, when there is no room left for the largest possible lookup (about 260 KB). So quota lookups stop that much short of the cap, while drafts from `POST /v1/drafts` can still be written up to the exact cap | no | unchanged |
| User with a held key that is neither paused nor resting, and whose counters have room | inserts a `reserved` row with the payer `held_key`, adds to the two `h_` counters, then streams with that key. If the vendor refuses before it does any work, the row goes away and the lookup goes on with the rows below | yes | one row |
| User in a group whose AI they use, when neither the group nor its lead's key is paused or resting, and whose counters have room | the same with the payer `group_key`, the lead's key and the two `n_` counters besides the lead's `h_` counters | yes | one row |
| The instance has no project key | `done` with `unanswered` and the error `project_quota_off` | no | unchanged |
| A counter is full | `done` with `unanswered` and the error for that counter (table below) | no | unchanged |
| Anything else | inserts a `reserved` row, adds to every counter, then streams | yes | one row |

| Full counter | Error code |
|---|---|
| `q_<quotaKey>` | `quota_exhausted` |
| `g_<guestId>` or `pool` | `anonymous_limit_reached` |
| `project` | `budget_paused` |

A guest's lookup also needs room in the share of its network, before any counter of the ledger is asked. `GuestAllowance` says so, and a full share answers `anonymous_limit_reached` with `retryAt` at the next UTC midnight, like a full `pool`. `guestNetworks` counts by client address and lets each network hold at most `MENG_GUEST_NETWORK_PERCENT` percent (20 by default) of the units that other networks have not used today, and an IPv6 /48 one and a half times that. With a pool of 2000, a network alone on a quiet day may take 400, and a network that comes when 1000 are gone may take 200. Only a lookup that gets its ledger row adds to the count, and `giveBack` takes the units off again together with the counters, so a guest with no units left or an AI that is down costs the others on the same wifi nothing. Like the buckets, the count lives in the memory of the process, so the server writes no address down and a restart forgets it. `RemoteConfig` does not show the share.

In the last two `unanswered` rows, a user still gets a saved lookup with no answer. That lookup is the "not understood yet" signal, and it keeps the dictionary entry. The exception is a lookup with `force` at a place that already has an answer. That empty record goes through `commitDraft`, and `commitDraft` returns `replayed`, so nothing is saved and the `entities` of `done` is null. The old answer stays. A guest keeps the draft on the device. In the "vault full" row, the lookup stays on the device as a `rejected` draft.

The first row of the table is the check by id, separate from `decideRecall`. A saved lookup without an answer never runs again under the same id. Looking up again is a new lookup with a new id and `force`.

**A lookup that is only shown.** With `save: false`, the vault of a signed-in user is neither read nor written, as if a guest asked: the rows on the vault do not apply, `entities` is null, and a caller who leaves cancels the call. An account that is gone still gets `unauthenticated`, and the payers, the units and the ledger are those of any lookup. The extension asks this way for a word inside English that Meng itself wrote. When the person keeps that word, the device pushes a `reused` draft with an id of its own and the answer that was on the screen. It carries no receipt: the lookup that paid for the answer has its ledger row already. The field is left out otherwise, and a server takes it when it lists `SAY_FEATURE`.

**Vietnamese text.** The page of the lookup picks the prompt (`contractOf`): a page of `SAY_URL` asks for the English of the text. On the page of a phrase, text longer than `SAY_PHRASE_MAX` is a sentence, in the prompt and in the units.

**Stream** (`text/event-stream`). Each `LookupEvent` is one event, with `event:` set to its `type` and `data:` set to JSON. The order is zero or more `section` events, then exactly one `done`. The server sends `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` so that proxies do not batch the events. The backend does not forward the raw stream of the provider. It parses that stream and emits one event per section. `done` carries the full outcome (`LookupOutcome`), so a client that misses some `section` events still converges. A stream that breaks before `done` means the client does not know the outcome. The `open` draft stays on the device, and the device asks again with `POST /v1/drafts`.

**Responses outside the stream.** When `POST /v1/lookups` cannot open a stream, or the stream breaks, the device follows this table. The general rule is that a device that knows for certain the AI was not called settles the draft at once, and a device that does not know leaves the draft `open`.

| Response | What the device knows | Draft | The UI offers |
|---|---|---|---|
| `401`, the device has no session | the guest token is broken, for example because the server's signing key changed | the device gets a new guest token and sends again, once. If it still gets `401`, the draft settles with `none` and the error `unauthenticated` | sign in |
| `401`, the device has a session | the access token expired | the device exchanges the secret for a new access token and sends again, once. If the server returns `session_expired`, the device marks its session `expired`, and the draft settles with `none` and the error `session_expired` | sign in again |
| `409 in_progress` | a lookup with the same id is running on the server | stays `open`. The result arrives through sync or through `POST /v1/drafts`. A guest has neither path and the server saves nothing for guests, so a guest's draft stays `open` until the sweep after 15 minutes, then becomes `ready` with `interrupted` | wait |
| `409 already_processed` | the lookup with the same id finished, and the device did not receive the result | settles with `none` and that code | look up again |
| Any other `MengError`: `413`, `422`, `426`, `429`, and `503 shutting_down` while the server is stopping | the server refused before calling the AI | settles with `none` and that code | per `actionsFor` of the code |
| A network error, a timeout, a body that is not Meng's, or a stream that breaks before `done` | it does not know whether the server received the request | stays `open`. The next sweep turns it into `ready` with the error `interrupted` once it is older than 15 minutes | retry |

**Aborted or failed lookups.**

| Case | User (the server saves) | Guest (the server keeps no content) |
|---|---|---|
| The client disconnects mid-stream | the server reads the rest of the stream and saves it, charging the full units. The result reaches the client through sync | the server cancels the provider call and closes the ledger row `aborted`, charging the full units. The device keeps a draft with no answer |
| The provider does not accept the request | the lookup is saved without an answer, with the code of `failureOf`. `release` removes the ledger row and gives back every counter | `release` removes the ledger row and gives back every counter. The client keeps a draft with no answer, and it can send the same id again |
| The same, because Meng's own key is refused or out of credit | the same, always with `provider_unavailable`. `failureOf` never sends out `key_rejected`, which to the extension names a key on the device | the same |
| The provider refuses to answer, or cuts off because the answer is too long | the lookup is saved with what arrived. The ledger row closes `completed`, charged in full | the client keeps a draft with what arrived. Charged in full |
| The stream runs past 120 seconds | the server cancels the provider call. The lookup is saved without an answer, with the error `provider_unavailable`, and the part already received is dropped. The ledger row closes `aborted`, charged in full | the server cancels the provider call. The ledger row closes `aborted`, charged in full |
| The client resends the same `capture.id` | if it is saved, `replayed`. If it is running, `409 in_progress` | if it is running or its units are charged, `409`. If the earlier lookup went through `release`, it runs again as a new lookup. The client resends the same id only when it has received no bytes |
| The user discards the lookup while the server is still streaming | the `lookup.erase` change writes a tombstone. At the end of the stream, `closeGate` finds the tombstone and saves nothing. `done` carries `replayed` for that same id, with the tombstone and no answer. The ledger row still closes, charged in full | does not apply, because the server saves nothing for guests |
| The account is deleted while the server is still streaming | nothing is saved. The ledger row still closes with the actual outcome of the stream | does not apply |
| The process dies between the gate and the close | the `reserved` row stays. The next start-up closes it `aborted` and keeps the units. The result is lost | same as the left column |
| The server receives SIGTERM | it stops accepting new lookups (`503 shutting_down`) and waits up to 30 seconds for the running lookups. A lookup that has not finished by then goes as in the row above | same as the left column |

## Translating a sentence (`POST /v1/translations`)

The reader of Meng's subtitles on YouTube may ask the AI for a better translation of the sentence on screen. `translateSentence` answers in one JSON body. A server that has the route lists `TRANSLATION_FEATURE` in `api.features`; an older one answers `404`.

- **What comes in.** The sentence, at most `LIMITS.sentence` characters, the sentences around it, the title of the video, and a new id. The address of the video is not a field, so a body that carries it gets `422 invalid_request`.
- **What is kept.** Nothing but the ledger row. The server saves no lookup, and the device keeps the translation itself.
- **What it costs.** The prompt, the payers and their order, the counters and the weight are those of a passage lookup, 3 units by default, also for a sentence of one or two words. The answer has a lower cap than a passage's, `TRANSLATE_MAX_TOKENS`, since a sentence is short. A lookup of the admin page is a ledger row, so a translated sentence counts there as one.

The errors are those of "Quota lookups", as the status of the response: `in_progress` and `already_processed` for an id that ran, `project_quota_off`, and the codes of a full counter. After the AI was asked:

| Case | Response | Ledger |
|---|---|---|
| The AI translated | `200` | `completed`, in full |
| The AI refused, answered nothing, or was cut for length | `provider_refused` | `completed`, in full |
| A held key's vendor refused before it did any work | none yet: the next payer is asked | the row goes, as in a lookup |
| The call failed on Meng's quota, or ran past `TRANSLATE_DEADLINE_MS`, before the AI wrote anything | the code of `failureOf` | the row goes, and every counter gets its units back |
| The same, after the AI had started to answer (`wrote`) | the same | `aborted`, in full |
| A held key's call failed after it was sent | the same | `aborted`, with the cost it may have had |
| The caller left | nobody reads it. The call to the AI is cancelled | `aborted`, in full |
| The server is stopping | `503 shutting_down`. A translation that runs has the same 30 seconds as a lookup | unchanged |

## Pushing drafts (`POST /v1/drafts`)

This is the path for a signed-in BYOK lookup, for every draft created as a guest, and for a quota lookup whose outcome the device does not know. `commitDraft` handles each draft in ascending id order, with the whole batch in one transaction:

| The server sees | Verdict | Writes |
|---|---|---|
| The vault already has this id, as a lookup | `saved`, with that lookup | nothing |
| The vault already has this id, as a tombstone | `saved`, with the tombstone. The device deletes the draft | nothing |
| The ledger row for the id is still `reserved` | `in_progress`. A quota lookup for this id is running and will save its real result itself | nothing |
| The draft has no answer, and the vault already has an answer for that exact place, among the 250 lookups with the newest rev at that place that `related` returns | `replayed`, with the old lookup. The device deletes the draft | nothing |
| The vault has no room for this lookup | `rejected` with `vault_full`. The draft stays on the device, and the user can send it again after deleting some data | nothing |
| Anything else | `saved`, with the new lookup, and the lemma if it was just created | the lookup, and a ledger row per the table below |

The third row prevents one case of data loss. The client loses its connection during a quota lookup, assumes that the lookup failed, and sends an empty draft that arrives before the server saves the real answer. The check and the insert run in one transaction, as the gate of `POST /v1/lookups` does, so no interleaving lets both go ahead.

| Ledger row of the id | Receipt of the lookup | Ledger |
|---|---|---|
| exists, closed | copied from that row, payer included | unchanged |
| absent, the draft is `explained` | payer `byok`. The provider, the model, and the token counts come from the draft. The server computes the cost | inserts a `byok` row with 0 units. A model that the server does not know is recorded as `other`. Once an identity has recorded 2,000 `byok` rows in a day, the server inserts no more, and the lookup is still saved |
| absent, the draft is `reused` or `none` | no receipt | writes nothing |

The first row is how a draft looked up with guest quota keeps its true payer after sign-in. The server does not check whether that ledger row belongs to the caller, because a lookup id has 74 random bits and the receipt is for display only.

For an `explained` draft, the server parses `raw` again with `parseAnswer` and ignores the parsed copy that the device holds. The canonical record has only one source. For a `reused` draft, the server accepts the answer that the device copied. `from` is only for tracing the origin and does not need to exist in this vault.

## Usage reports (`POST /v1/usage`)

A guest's BYOK lookup does not go through the server. When `reportUsage` is on, the extension reports the lookup with a `UsageReport`, which holds the provider, the model, and four token counts. The report has no content and no lookup id.

The server writes no ledger row for a report. `recordGuestUsage` adds the report to one row of the `usage_daily` table, keyed by the date on the server's clock, the provider, and the model. Models whose price the server does not know are counted together under the name `other`. `LIMITS` caps the length of the model name and the value of each token count. So the number of rows that this route creates per day does not depend on the number of requests, even though anyone can get a guest token.

A sum cannot be deduplicated, so the device never sends a report twice. `usage.take` takes the reports out of the queue and deletes them in one transaction, before the send. If the request fails, those reports are lost. These numbers estimate usage and are not a money ledger, so undercounting a few lookups is an acceptable cost.

A signed-in user's BYOK lookup does not take this path. Its draft carries its own token counts, and `commitDraft` writes a `byok` row to the ledger.

## Reports (`POST /v1/reports`)

The extension's report page ("Báo lỗi hoặc góp ý") sends what the user wrote, an address to answer if they want one, up to `REPORT_LIMITS.images` screenshots they chose themselves, and `details`: the attached information, one line per item, exactly as the page showed it under "what will be sent". The server adds nothing but the time and who sent it (`senderOf`), and keeps the report for `REPORT_LIMITS.keepDays` days. The page never sends a key, the history or the vault, and the codec has no field that could hold them apart from free text the user can read before sending.

- **Images.** Base64 inside the JSON body, so `@meng/wire` stays the only place that knows the wire. That is why this one route reads a body up to `BATCH.reportBytes`. The body is read only after the token and the `report` bucket passed, and only two bodies at a time: a third report waits with `503 capacity_exhausted`, because reading a body of `BATCH.reportBytes` takes a few times that in memory. Every body spends its size from `report_bytes`; only a report the server kept counts in `report`, so a send that failed does not use up the reports of a school behind one address. `fileReport` checks the first bytes of each image against its claimed type and refuses the rest with `invalid_request`. An image leaves the server only to the admin page, as base64 inside JSON, one image a call, never at a URL that a browser would open as an image of the server's origin; the operator can also write them to files with `meng reports <id> <folder>`.
- **Size.** `fileReport` purges expired reports. The reports with screenshots of one UTC day weigh at most `REPORT_LIMITS.dayImageBytes` together: past it, a report with images gets `503 capacity_exhausted` until the next day, and a report without images still goes through. When the reports weigh `REPORT_LIMITS.storeBytes`, the oldest go to make room, so the disk of the vaults never fills and a flood never blocks reports for weeks.
- **Deleting.** The receipt's `id` is the code the page shows (`M-` and six characters). The sender can delete the report with it, through the same token. The check that the caller sent it runs in the same `Store.write` as the delete.
- **Feature.** `RemoteConfig.api.features` lists `reports`. A server without the route answers `404 not_found`, which the extension's `report` turns into `server_too_old`, and the page offers the support email instead.

## Held keys (`POST /v1/held-key`)

The design is in [design.md](../design.md) section 3.6. The route checks in this order, and each refusal leaves the caller's earlier key as it was:

| Check | Refusal |
|---|---|
| The operator takes new keys (`MENG_HELD_KEYS` is `open`) | `403 held_keys_closed` |
| The vendor and model are in `offers`, the cap is one of `HELD_KEY.caps`, and the text is one string with no spaces and no admin key or subscription token (`heldSecretProblem`) | `422 invalid_request`, with a message that never repeats the text |
| The server holds fewer than `MENG_HELD_KEYS_MAX` keys, or the caller already has one | `409 held_keys_full` |
| The vendor takes the key. The question costs nothing: it lists one model | `422 held_key_rejected`, or `502 provider_unavailable` when the vendor did not answer |

Then the server seals the key, opens the ciphertext once to be sure it can, checks once more that the session still lives, and writes the row. The count is checked again inside that write, and so is `fingerprint`: a key that another account keeps here is `409 held_key_taken`. The vendor has already said by then that the key works, so the answer tells nothing to someone who only guesses. The body carries `mine: true`: the sender says the key is theirs and has a spend limit at the vendor.

`HeldKeyView.state` is `ready`, `paused` (`pausedBy` says by whom), `resting` (with `trouble` and `restUntil`), `capped` until the UTC month ends or the cap grows, `day_full` until the UTC day ends, or `stopped` while the operator pauses every key. It is an open list.

## Groups

The design is in [design.md](../design.md) section 3.7. Every route that writes answers with the `GroupStatus` after it.

| Route | Refusals |
|---|---|
| `POST /v1/group` | `409 no_held_key`; `409 leads_group`; `409 in_other_group`; `403 group_blocked` while the operator's pause of a group of this person stands; `422 invalid_request` for a name that `cleanName` refuses or a limit that is no choice of `GROUP` |
| the other routes of the lead | `404 not_found` when the caller leads no group, or has no such member |
| `POST /v1/group/join` | `410 invite_expired`; `409 leads_group`; `409 in_other_group` unless `leave` is true, which leaves that group in the same write; `409 group_full` |
| `POST /v1/group/use` | `404 not_found` when the caller is in no group |

`LedGroup.state` and `JoinedGroup.state` are `ready`, `paused`, or `resting` while the lead's key cannot pay. It is an open list.

## Sync (`GET /v1/sync`)

The cursor is an opaque string that wraps a `rev`. The server returns the entities with a larger `rev`, in ascending `rev` order. A null cursor means from the start. `limit` is at most 500. The last page (`more` is false) carries `head`, which holds the head rev of the vault and the fingerprint of each entity family, read in the same snapshot as that page.

The server never tells the client to delete its replica. The device compares `head` with its own replica, and when they differ it pulls again from the start and then sends back what the server lacks ([design.md](../design.md) section 3.3, [flows.md](flows.md) "Sync"). A cursor whose `rev` is larger than the head rev of the vault is not an error. The server returns an empty page with `head`, and the device sees that the server rolled back.

## Export and import

The export file is NDJSON. The first line is an `ExportHeader`, and each following line is an `ImportEntity`, which is an entity without its `rev` and without index keys. The server generates both on import.

**Export from the server.** `GET /v1/vault/export` returns one `ExportPage` at a time. The server walks each table by its primary key, not by `rev`. So an entity edited during the export still has only one line in the file, and the file never holds two copies of the same key. `exportFile` in `@meng/client` fetches each page and joins the pages into the file.

**Export from the extension.** The extension uses the same `exportFile` function on the device's store, with no network. Each page is one transaction, and the export walks by key over the union of the replica, the drafts, and the device-only entries. So a draft that the server accepts between two pages still has exactly one line in the file. A guest's file also includes their ignore rules and their dictionary entries. Paging has one more reason. Messages between the contexts of the extension can carry only JSON, not a stream.

**Import.** `POST /v1/vault/import` takes three sources under the same rule (`mergeImported`): a file that the user picks, the device-only entries, and the rows that the device sends back after the server rolled back. `importFile` reads the file and splits it into batches with `chunk`.

The import rule only adds what the vault lacks, with two exceptions. A dictionary entry replaces the old one when `replacesEntry` allows it, that is, when it was fetched later, loses no source, and has different content. The device uses that same function when it writes `local`, when it merges `local` with the replica, and when it copies the version that the server returns. A word replaces the word that the vault holds when the vault holds it at `learning` and the incoming word is not at `learning`, because `learning` is also the status that the server sets when it creates a lemma for a lookup on its own. The server clamps the `fetchedAt` of an incoming entry to its own clock, so a device whose clock runs fast cannot lock an entry. An entity that would take the vault over its size cap receives `vault_full`. Two kinds of entity receive `invalid_request`, whatever the vault holds under that key. The first is a word-mode lookup whose `text` has no letter or digit, or whose `lemma` is not empty and fails `isLemmaKey`. The second is a word whose lemma fails `isLemmaKey`. Import writes nothing to the change log, writes no ledger row, does not run `decideRecall`, and does not inherit a lemma from another lookup. So for a set of entities in which no two items share a key, the result depends only on that set and on the vault at that moment. That holds while the vault is under its size cap. When a batch hits `vault_full`, which rows get in depends on the order. `ImportResult.entities` returns the version that the vault holds under each key, so that the device copies it into the replica.

The import path and the draft push path are two separate contracts. A draft carries raw text and goes through the ledger and the reuse rule. An imported entity does none of these.

## Accounts

The backend is an OAuth authorization server for its own two clients, `extension` and `web`. Users sign in with Google.

| Endpoint | Job |
|---|---|
| `GET /oauth/authorize?client=…` → Google → `GET /oauth/idp/google/callback` | Google sign-in, then `findOrCreateUser`. For the `extension` client, PKCE is required, and the code goes back to the extension's redirect. A `redirect_uri` of the shape `https://<32 letters a-p>.chromiumapp.org/…` whose id `MENG_EXTENSION_IDS` lacks gets a `302` back to that address with `error=extension_not_allowed` (and `state`, when given) and nothing else, so the extension can tell its user that this server does not accept that copy; any other `redirect_uri` is refused with `invalid_request`. With `ui=vi` or `ui=en`, the window shows two Meng pages in that language instead of bare redirects: the authorize step answers `200` with a page that moves on to Google by itself after a moment, and the callback answers `200` with a page that moves on to the extension's redirect, which closes the window. Both pages run no script (a meta refresh, with a link as fallback) and load their font and bird from `/oauth/` of the webapp's files. The `web` client has no PKCE and no `redirect_uri`, because the webapp is always at `publicUrl`. A request with a different Host header gets one `302` to `publicUrl`, with the `moved` parameter, and no cookie is set. The first step sets a `__Host-meng-login` cookie that holds a nonce valid for 10 minutes, and puts that nonce in `state`. The callback refuses (`invalid_request`) when `state` does not match the cookie or the cookie is missing, and that sign-in attempt can no longer be used. Then the callback creates a `web` session, sets the session cookie, deletes the nonce cookie, and redirects with `302` to the `/` page of `publicUrl`. If the user declines at Google, the callback only deletes the nonce cookie and returns to `/`, with no session |
| `POST /oauth/token` | three jobs, chosen by `TokenRequest`: exchange an authorization code with PKCE for a session secret and an access token, exchange that secret for a new access token, or issue a guest token. `TokenResponse` carries the session id, so that the device stores the id next to the secret. An error is a `MengError`, as on every other route. Exchanging a secret that the server no longer holds receives `session_expired` |
| `POST /oauth/revoke` | revokes the session in use. Both the extension and the webapp call it on sign-out. When the call uses the cookie, the response also deletes the `__Host-meng` cookie |

| Token type | Held by | Lives for | The server checks it by | Revocation |
|---|---|---|---|---|
| Access token | the extension, in memory | 15 minutes | its signature, then the account row; the held key and group routes also read the grant | it expires. Deleting the account breaks it at once, and revoking the session breaks it at once on those routes |
| Session secret | the extension in `chrome.storage.local`, the webapp in the `__Host-meng` cookie | until it is revoked, or until 180 days without use | its SHA-256 hash in `grants` | `POST /oauth/revoke`, `DELETE /v1/grants/{id}`, or deleting the account. For the webapp, revocation takes effect at the next request |
| Guest token | the extension in `chrome.storage.local` | it never expires | its signature | changing `MENG_SIGNING_KEY` revokes every guest token and every access token |

The session secret is a random string, not a JWT. The server keeps only its hash. Each token type has its own `typ` claim or its own format, so the server never accepts the secret as a Bearer token. Only the client that created a session can use it. The secret of an `extension` session does not authenticate in a cookie, and the secret of a `web` session cannot be exchanged for an access token.

"Using" a session means that the server writes its `lastUsedAt`. For the extension, that happens at every access-token exchange. For the webapp, it happens at the first request of each UTC day. `GET /v1/grants` shows this value, so that the user can spot an unknown or forgotten session.

**Expired session.** The server returns `session_expired` when the secret no longer matches any row in `grants`. That happens when the session was revoked, when it went unused for more than 180 days, when the account was deleted, or when the server just rolled back to a backup older than that session. The extension does not sign out when it receives this code. It keeps the data on the device as it is and invites the user to sign in again ([design.md](../design.md) section 3.3). The webapp goes to the sign-in page. Any other failure of `GET /v1/me` says nothing about the session, so the webapp offers to try again and not to sign in.

The `extension` client must use a redirect `https://<id>.chromiumapp.org/` whose `id` is in `ServerConfig.extensionIds`. The list comes from `MENG_EXTENSION_IDS` and has no default (`DEFAULT_EXTENSION_IDS` is empty), so a self-hoster sets it, and the server does not start without it. The webapp is always at `publicUrl`.

The `state` check at the callback stops one person from sending their own callback link to someone else, who would then sign in to the sender's account by accident and add their data to it.

**Guests.** A guest token is a stateless JWT whose `sub` is the guest id. Issuing a guest token writes no row. A guest who clears the extension's data, or who signs in and then signs out, becomes a new guest with a new lifetime count of units. The share of each network, the daily cap of the whole guest pool, the monthly cap of the project, and the `guest_grant` bucket limit the damage.

**Deleting the account.** `POST /v1/me/delete` deletes the vault, the change log, every session, the identity, and the account row. Three things stay, under `QuotaKey`, a one-way hash of the Google identity: the ledger, the budget counters, and the number of accounts that the identity has deleted. None of the three holds content. When the same Google account signs in again, it gets a new account, with a new `UserId` and an empty vault, and its quota for the day stays as it was before the deletion. An extension that still holds the replica of the old account cannot send it back into the new account.

## AI clients

A signed-in user connects their own AI (Claude, ChatGPT, or any MCP client) to their vault. The AI calls MCP at `/mcp` with a token from a second OAuth flow made for AI clients. That flow follows the standards the clients expect, not the shapes of `/v1`, so its JSON lives in `@meng/wire/agent`, and its routes, in `apps/server/src/agent.ts`, are outside the `Routes` table. Every path is in `AGENT_PATHS`.

| Endpoint | Job |
|---|---|
| `GET /.well-known/oauth-protected-resource/mcp` (and without `/mcp`) | RFC 9728 metadata: the resource is `<publicUrl>/mcp`, its one authorization server is `publicUrl` |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata: the three endpoints below, `S256` only, public clients only (`none`) |
| `POST /oauth/agent/register` | RFC 7591 registration. It writes no row: the `client_id` carries the client's name and redirect URIs, signed with `MENG_SIGNING_KEY`. A redirect URI is `https`, or `http` on a loopback host. Control and format characters are dropped from the name. Answers `201` |
| `GET /oauth/agent/authorize` | checks the `client_id` signature and the redirect URI, then the rest. A fault is a JSON `400`, an OAuth error, and never a redirect: anyone can register a redirect URI, so redirecting on error would make the server an open redirector. PKCE with `S256` is required. `resource`, when given, must be `<publicUrl>/mcp`. `scope` picks from `AGENT_SCOPES`, which holds 'vault.read' alone; an unknown scope is dropped. Then it sets the `__Host-meng-login` cookie and shows the bridge page on the way to Google, in the language of `Accept-Language` |
| `GET /oauth/idp/google/callback` | the same callback as the other clients. For an AI client it checks the login cookie, finds or creates the account, and answers the consent page with a `__Host-meng-consent` cookie. The page's heading names the host the answer goes to; the name the client registered with comes second, marked as its own claim, because anyone can register as "Claude" |
| `POST /oauth/agent/consent` | the consent page's form. It needs `Origin` equal to `publicUrl` and the consent cookie. "Allow" goes back to the AI with a code valid for 60 seconds; "Deny" goes back with `error=access_denied` |
| `POST /oauth/agent/token` | form-encoded, as RFC 6749 says. Bodies of these routes and of `/mcp` are cut at 64 KiB as they arrive. Exchanges a code (with the verifier, the same `client_id` and `redirect_uri`) or a refresh token for an access token of one hour and a new refresh token. The refresh token is a session secret of a grant with client 'mcp'. It works once: each exchange stores the next one. A refresh needs the `client_id` the grant was made for. Errors are OAuth errors, such as `invalid_grant` |
| `POST /mcp` | MCP over Streamable HTTP, stateless, answered with JSON and never a stream. Methods: `initialize`, `ping`, `tools/list`, `tools/call`; a notification gets `202`. With no valid token it answers `401` with `WWW-Authenticate: Bearer resource_metadata="…"`. A request that carries an `Origin` other than `publicUrl` is refused |

**The token.** An AI client's access token is a JWT with `typ` 'agent'. `authenticate` refuses it, so it opens no `/v1` route, and `/mcp` takes no other token. At every call `/mcp` also reads the grant, so revoking it in the webapp stops the AI at its next call, not at the token's expiry. The grant's `lastUsedAt` moves once a day, and 180 days without use end it, as for the other sessions. `GET /v1/grants` lists it with `agent`, the name the AI registered with and the host it returns to.

**The tools.** `TOOLS` has three, all read-only. `list_words`, `get_word` and `list_lookups` read through the `LibraryReads` of `Store.read`, at most `TOOL_PAGE` rows a call. A word reaches the AI without its status, because the screens do not show status until review exists. A page reaches the AI as its title and its host only, never its full URL, because an address can name a private document. A fault in a tool's input, an unknown word or an unknown tool is a tool result with `isError`, which the AI reads; an unknown method is a JSON-RPC error. Every call spends the `read` bucket of its grant, not of the account, so a busy AI never slows the user's extension. The metadata, registration, token and unauthenticated `/mcp` calls come from the AI's own servers, which many users share, so they spend the `agent` bucket of the address, not `anonymous`; the authorize and consent steps run in the user's browser and spend `anonymous`.

## The admin page (`#/admin` of the webapp)

The owner of an instance sees who uses it and how, and what people reported, without a terminal. The page reads the admin routes and nothing else. Only an account that `GET /v1/me` marks `admin` gets the link and the page; for anyone else `#/admin` is an unknown address like any other and opens the words.

- **What it shows.** A row that does not follow the range (`AdminAllTime`): the registered accounts, with those new this month; an estimate of the extension installs, the extension sessions used in the last `EXTENSION_ACTIVE_DAYS` days plus the guest tokens seen this month, next to a link to the numbers of the Chrome Web Store; and the guests who looked up on Meng's quota, ever, with their lookups. Each says whether it is exact or an estimate. Then, for today, this week or this month, three steps in the order people go through them: opened Meng (`AdminOverview.seen`), looked up, and the lookups, each split between accounts and guests with a bar in the colours of the chart, with the share that looked up and the lookups per person between the steps, and a fold that says how each is counted. Under them, what Meng's key cost in the period and the month's budget. A bar per hour of today, or per day of the week or the month, the days to come left empty, splits lookups between accounts and guests, and its tooltip adds the people, the guests on their own key, the people seen that day and the cost. A row per account gives its email, when it joined and was last used, its live sessions per client, its lookups with a bar per hour or day, today's quota, the lookups its vault keeps and its cost. Every email, in that table and in a report's reply address, shows hidden as `n***@g***.com` (`maskEmail`) until the owner presses "Hiện email", and each load starts hidden again, so the page can be shown to others.
- **What it never shows.** What anyone looked up: no text, sentence, page or answer reaches the admin routes, only counts. A report holds only what its sender chose to send, and it never says which account sent it. What a report holds reaches the page as text: React escapes it, the reply link is a `mailto:` link with the address encoded, and an image becomes a Blob of an image type only.
- **Reports.** A second tab, `#/admin/reports`, lists the reports newest first: the code, the kind, when, whether an account or a guest sent it (only when the sender left "Tài khoản" in the attached information, `SENDER_DETAIL`), the start of the message (`ADMIN_EXCERPT` code points, cut by the store), how many images and whether the sender wants a reply. `#/admin/reports/M-XXXXXX` opens one beside the list: the whole message, the address to reply to, each attached detail under the label the report page showed, and the images, each read on its own call only when the report opens. The page can copy the report as text. It deletes nothing: a report goes when its sender deletes it or after `REPORT_LIMITS.keepDays` days.
- **Days.** UTC days, like the daily quota and `meng stats`, so the numbers agree with what limits people. A week is the ISO week, Monday to Sunday, and a month the calendar month, the periods of `activity`, so the people who opened Meng in a week or a month are each counted once (`periodOfRange`). The line under the title says when the period started, in local time.
- **Sources.** Lookups, people and cost come from `ledger` (`AdminReads`), so they are exact across restarts, and cover signed-in users on either payer and guests on Meng's quota. Guests on their own key come from `usage_daily`, per day only. "Opened Meng" comes from `activity` plus what `ActivityCounter` has not written yet (`ActivityCounter.pending`), and is never below the people who looked up, since the counting started after the ledger. The all-time row reads `users`, `grants` and the guest rows of `ledger` (`AdminReads.allTime`), and the guests seen this month from `activity`.
- **Limits.** A lookup is a `ledger` row whatever its outcome, so one that was aborted or is still reserved counts as asked. Each call scans the `ledger` rows of its window without a cache, and SQLite blocks the server meanwhile: about 35 ms for a day and under a second for 30 days with 300,000 rows and 3,000 accounts in a test, so a busier instance needs daily totals first. A new `MENG_SIGNING_KEY` changes every fingerprint of the current periods, so the people seen before it count twice in those periods. The admin right follows the email an account had when it was created.
