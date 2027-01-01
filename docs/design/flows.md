# Meng flows

> Part of the [v1 design](../design.md). Function and type names in this file are the real names in the code.

## Two axes, one flow on the device

The user makes two independent choices. One is who explains the text. The other is whether to sign in. `Meng.lookup` is one function for all four combinations.

| Combination | Who calls the AI | Where the lookup ends up | Requests that carry content to Meng |
|---|---|---|---|
| A. Signed in, quota (default) | the server, with the user's key held at Meng if there is one ([design.md](../design.md) section 3.6), then the key of their group's lead (section 3.7), otherwise the project key | the vault, saved by `POST /v1/lookups` itself | 1 |
| B. Signed in, BYOK | the device, with the user's key | the vault, through `POST /v1/drafts` | 1 |
| C. Guest, quota | the server, with the project key | a draft on the device. The server saves nothing | 1 |
| D. Guest, BYOK | the device, with the user's key | a draft on the device | 0 |

The steps of `Meng.lookup`, for every combination:

1. `deriveKeys(capture)`.
2. In word mode, look for the dictionary entry on the device. If there is none, or the lookup carries `force`, call `DictionaryPort` and write the result as a device-only entry. The fetched entry is written only when `replacesEntry` lets it replace the current entry. A refetch while a source is blocked does not replace a more complete entry. Emit the `dictionary` event. This step runs in parallel with the later steps, and it runs even when the lookup is reused.
3. Run `decideRecall` on `reads.recall(keys)`, which returns candidates from the replica and from the finished drafts of the current owner. A draft that is still `open` is not a candidate, because its lookup is still running or died partway.
   - If the decision is to return the old lookup, emit `settled` with that lookup. No draft is created, and the flow stops here.
   - If the decision is to reuse the answer, create a draft and finish it at once with the result `reused`, with the answer copied in. Go to step 6.
4. `drafts.open(capture)` writes the `open` draft and assigns its owner, in one transaction. From here on, the lookup is on disk.
5. Explain, as `DevicePrefs` says:
   - If the AI is not used for this lookup (a word lookup while `aiForWords` is off, or no BYOK on a server without quota), finish the draft with `none`.
   - With BYOK, call `explain` from `@meng/providers` with the user's keys, in the order of `DevicePrefs.byok`, skipping a provider with no saved key. Emit each `section`. When the stream finishes, finish the draft with `explained`. A key that fails before the provider streamed any text hands the lookup to the next key, and the device emits `fallback`, which the popup shows as a key icon with a dot on its first line. A key that fails after text arrived, or the last key, finishes the draft with `none` and its error code, and emits `fallback` with `to` null, for which the popup names the keys in one sentence and offers to look up again without the device's keys (`payer: 'quota'`, a button that names who would pay) or to fix a key.
   - With quota, call `POST /v1/lookups`. Emit each `section`. Handle `done` as the table below says. If the device session carries the `expired` flag, the device does not call the server, and the draft finishes with `none` and the error `session_expired`.
6. If the user is signed in and the draft is still on the device, send that draft alone through `POST /v1/drafts` at once. If the send fails, the next sync sends it again.
7. If the user is a guest, the lookup used BYOK, and `reportUsage` is on, queue a `UsageReport`.
8. Emit `settled` with the current state of the lookup (`HistoryItem`). The lookup is either on the server or still a draft.

| `done` from `POST /v1/lookups` | What the device does |
|---|---|
| `answered`, the server saved it | `drafts.finish` finishes the draft, then `replica.adopt` copies the entities into the replica. These are two transactions, in exactly that order. The copy deletes the draft |
| `answered`, the server did not save it (guest) | finish the draft with `explained` |
| `unanswered` | finish the draft with `none` and the error code. Copy the entities if there are any |
| `reused`, `replayed` | copy the entities and delete the draft of this lookup |
| no `done`, because the server returned an error instead of a stream, or the stream broke | follow the table "Responses outside the stream" in [api.md](api.md). If the device knows for certain that the AI was not called, finish the draft with `none`. Otherwise the `open` draft stays |

The first row finishes the draft before the copy. If the device session changed during the wait (the user just signed out), the store refuses the copy and the draft stays with the full answer, instead of becoming an empty draft. A crash between the two transactions also leaves a draft with the full answer, and the next sync deletes it when the lookup arrives.

After the last event the background posts one `PayerNote` on the same port and closes it: who paid, and a line when the server changed the payer since the account's last lookup.
Closing the popup does not cancel the lookup. The background keeps reading the stream and writes the result.

## A. Signed in, quota lookup

```mermaid
sequenceDiagram
  participant C as Content
  participant B as Background (Meng)
  participant S as Server
  participant L as Ledger and vault (SQLite)
  participant AI as AI provider
  C->>B: Capture (id = new UUIDv7)
  B->>B: decideRecall on the replica and drafts → none
  B->>B: drafts.open: 'open' draft, owner = account
  B->>S: POST /v1/lookups { capture }
  S->>L: openGate, ONE transaction: check id, decideRecall, check ledger, reserve
  S->>AI: stream(prompt built by the server)
  AI-->>S: text…
  S-->>B: section…
  AI-->>S: stream finishes, with usage
  S->>L: closeGate, ONE transaction: save lookup, lemma, close ledger row
  S-->>B: done { answered, entities }
  B->>B: finish draft, copy entities, delete draft → onChange
  B-->>C: settled · marks_changed
```

- **Reuse on the server** stops a second AI call when the replica of the device doing the lookup is stale. If another device already looked up the word, the gate returns `replayed` or `reused`, calls no AI, and spends no quota. With `replayed`, nothing is saved under the new id. With `reused`, the gate saves a lookup under the new id that copies the old answer, with `reusedFrom` pointing at the old lookup. In both cases the device deletes its draft. The gate considers only the candidates that `related` returns, which are the 250 lookups with the newest rev at the same place and the 250 lookups with the newest rev for the same word or the same passage. If the old lookup falls outside that window, the gate calls the AI and spends quota, as design.md section 3.1 says.
- **A key held at Meng pays first.** `openGate` reserves on it when its owner has one that is in use and under its cap. If the vendor refuses it before doing any work, `leaveHeldLane` removes that ledger row and `takeLane` reserves on the next payer, the group's key and then the project's quota, in one transaction, and the same stream goes on. The device sees one lookup and, in the receipt, who paid.
- **No step depends on the client staying alive.** If the client disconnects, the server reads the stream to the end and saves the result, and the result reaches the client through sync.
- **The client thinks the lookup failed while the server is still running it** (a proxy returns 504 before the stream opens). The `open` draft stays. The next pull brings back the real lookup and deletes the draft. If the draft becomes `ready` and is sent first, the server returns `in_progress` while the quota lookup is still running, or returns the saved lookup.

## B and D. BYOK lookup

```mermaid
sequenceDiagram
  participant B as Background (Meng)
  participant D as drafts (IndexedDB)
  participant AI as AI provider
  participant S as Server
  B->>D: drafts.open: 'open' draft
  B->>AI: stream(prompt built with @meng/prompt, the user's key)
  AI-->>B: text… then stream finishes, with usage
  B->>D: drafts.finish: 'ready', result 'explained'
  alt B: signed in
    B->>S: POST /v1/drafts [draft]
    S->>S: commitDraft: lookup + 'byok' ledger row, one transaction
    S-->>B: { verdicts: [saved], entities }
    B->>D: drafts.settle: copy entities, delete draft
  else D: guest
    B->>B: queue a UsageReport (provider, model, token counts)
  end
```

- The key lives in `chrome.storage.local`, and only the background reads it, through `PrefsDriver`.
- **Combination B.** The server parses the raw text again with its own contracts, so the canonical record has one source. If the send fails, the draft stays, the underline still shows from the draft, and the next sync sends it again. This path does not go through the server's reuse rule. A word just looked up on another device, which the replica does not have yet, costs one AI call on the user's own key.
- **Combination D.** No request carries content. The usage report goes out when the device is online and has a guest token. Until then the report stays in the queue, and the lookup does not depend on it. This combination runs to the end when the server does not answer or hangs, even on the first run. `createMeng` does not wait for the network, `explain` needs no Meng token, and `config()` returns the bundled copy. `client_too_old` does not block combination D.

## C. Guest, quota lookup

```mermaid
sequenceDiagram
  participant B as Background (Meng)
  participant D as drafts (IndexedDB)
  participant S as Server
  participant L as Ledger (SQLite)
  participant AI as AI provider
  B->>D: drafts.open: 'open' draft, owner = guest
  B->>S: POST /oauth/token (ask for a guest token), when the device holds no token
  S-->>B: guest token
  B->>S: POST /v1/lookups { capture }
  S->>L: openGate: check ledger, reserve on the counters of the guest, the guest group, the project
  S->>AI: stream
  AI-->>S: text… then stream finishes
  S-->>B: section…
  S->>L: closeGate: close ledger row. Save NO content
  S-->>B: done { answered, explained, entities: null }
  B->>D: drafts.finish: 'ready', result 'explained'
```

- `done` carries both the raw text and the server's parsed version. The device shows the parsed version, so an old extension still shows the right answer for a contract it does not know yet.
- When the guest runs out of units, the server returns `anonymous_limit_reached`. The popup shows the dictionary and invites the user to sign in or use their own key. The draft is still saved, with no answer.
- If the server rejects the guest token (`401`), the device asks for a new token and sends again, once. The server rejects a guest token when the operator changes the signing key.
- If the client disconnects mid-stream, the server cancels the AI call and closes the ledger row as `aborted`, charged in full. The device keeps an `open` draft, which later becomes `ready` with the error `interrupted`.

## Sign-in

1. `AuthDriver.authorize` opens the sign-in window and returns an authorization code. The Chrome driver asks for the Meng pages around Google's own page (`ui`, the interface language) and writes the step it is at (`google`, then `connecting` once it has the code) to `chrome.storage.session`, so the side panel and the options page can say what is happening. A window that ends without a code fails with `sign_in_cancelled` (closed, or declined at Google), `extension_not_allowed` (the server does not accept this extension's id; the error carries the id), `offline` (the page could not load) or `sign_in_failed`. One sign-in window at a time: a second click from any surface waits for the first.
2. `POST /oauth/token` exchanges the code for the session secret, the session id, an access token, and the `UserId`. The request goes to the origin this sign-in started with, even if `backendUrl` changes while the Google window is open.
3. `session.signIn(user, origin, grant)` runs in one transaction and has three cases:
   - The device has no device session. Set the device session, delete the old replica if one is left, attach every `guest` draft to the account, and drop the pending usage reports.
   - The device has a device session with the `expired` flag, for this same account on this same origin. Write the new session and clear the `expired` flag. Nothing else changes.
   - Any other case. The device session belongs to another account or another origin, or the device session is signing out. Return false. The client revokes the session it just received. The UI tells the user to sign out the account on the device first, and invites them to export the device's data to a file before they do.
4. Write the session secret to `chrome.storage.local`, together with the origin and the id of that session.
5. Run one sync.

From step 3 on, the guest's drafts belong to the account. They show in underlines and history at once, without waiting for a pull, and the sync sends them after its own pull. A guest lookup still running at that moment is attached too. Its result finishes the same draft, which now has the new owner.

A crash between step 3 and step 4 leaves a device session with no secret. The next start-up sets the `expired` flag on it ("Start-up" below), and the user signs in again to continue.

The second case of step 3 is the way back after a session expires. It works even when the server lost the account in a restore, because `userIdOf` gives back the same old `UserId`, so the device recognizes the account. An account that was deleted and created again has a new `UserId` and falls into the third case. A person who deleted and recreated their account after the backup point also lands in the third case after a restore. The server brings back the old account, while the device holds the new one. Their way out is to export a file from the extension, sign out, sign in, then import the file.

## Sync

One `sync()` run for a signed-in user. Only one run happens at a time. Every step carries the account it runs for, and does nothing once the device session no longer belongs to that account. If the device session carries the `expired` flag, the sync does not call the server.

```mermaid
sequenceDiagram
  participant D as Device store
  participant S as Server
  Note over D,S: 1. Pull
  D->>S: GET /v1/sync?cursor
  S-->>D: SyncPage (entities, cursor, more, head on the last page)
  D->>D: replica.adopt · repeat until more: false · replica.compare(head)
  Note over D,S: 2. Send 'ready' drafts (ascending id, batches of 50), only when no row is owed back
  D->>S: POST /v1/drafts
  S-->>D: verdicts, entities → drafts.settle
  Note over D,S: 3. Send device-only entries
  D->>S: POST /v1/vault/import
  S-->>D: entities → replica.adopt
  Note over D,S: 4. Send the change queue (in queue order, batches of 200), only when step 1 settled
  D->>S: POST /v1/changes
  S-->>D: results, entities → changes.settle
```

Before step 1, `drafts.sweep` turns `open` drafts older than 15 minutes into `ready`, except a draft whose lookup is still running on this `Meng`. For a guest, the sync does only two things: that sweep, and sending usage reports with the guest token. If the report queue is empty, a guest's sync does not ask for a token.

**Step 1, pull and compare.** The pull needs an access token. If the server returns `session_expired` when the device exchanges the secret for a token, the device calls `session.expire` and `secrets.clearGrant` for that exact session, then stops. Nothing on the device is deleted ("Expired session" below). Steps 2 to 4 of that run do not run, even when the answer arrives late, after a new sign-in has written a new secret.

`replica.compare` runs after the last page and returns one of four answers. The order of the checks, and the rule that stops when the fingerprints differ twice in a row, are in [design.md](../design.md) section 3.3.

| Result | Meaning | What the device does |
|---|---|---|
| `equal` | the replica matches `head`, or the device has stopped comparing fingerprints | go to step 2 |
| `offer` | rows from an old pull generation have not been sent back yet | send each batch of `replica.unconfirmed` through `POST /v1/vault/import`, then call `replica.confirm`. When no row is left to send back, pull on from the cursor and call `replica.compare` once more |
| `again` | the server rolled back, or the fingerprint of an entity family differs. `compare` has opened a new pull generation | pull again from the start, then do as for `offer` |
| `stop` | the device session changed | stop the sync |

Pulling again from the start deletes nothing, so underlines keep showing meanwhile. Two mechanisms bring what the device still holds back to the server:

- A row the new pull does not touch is a row the server lost. The device sends it back through the import path, and the server inserts it again with a new `rev`. A row that the server rejects, or that fails 5 times, is parked. It stays on the device and no longer blocks the comparison.
- What the user deleted does not come back. `replica.unconfirmed` queues a `lookup.erase` change again for each tombstone the server no longer holds. `replica.adopt` does the same when the server sends a live lookup for an id where the device holds a tombstone.

For a row the server still holds, the device takes the server's version, even when the device once held a newer one. The device sends no change to bring the server back to that version. The same goes for a row the device still owes when the server writes a new version under its key before the send-back. The server's version wins. There is one exception. The answer to the device's own lookup does not overwrite a word the device still owes ("After a server restore" below).

The device sends back words, dictionary entries, and ignore rules before lookups, and sends no lookup while it still owes a word that is not parked. Importing a lookup makes the server create its lemma at `learning`, and the import rule replaces only a word that is at `learning`.

Step 1 has "settled" when the comparison returns `equal`. It has also settled when every row to send back was accepted or parked, and the comparison after the send-back, in the same run, returns `equal`. A row still being retried (fewer than 5 failures) holds step 4 until the next run.

**Step 2, send drafts.** Like step 4, this step waits while the replica still has rows to send back (`owing`). When the server saves a draft, it creates the draft's lemma at `learning`, and the draft must not reach the server before a word the device still owes. The server runs `commitDraft` for each draft. The send order affects only the lemma that `assignLemma` inherits when the answer names no lemma, so the device sends in time order. The verdict for each draft, and what happens when the whole request fails, are in [api.md](api.md), "Verdicts for what the device sends".

**Step 3, device-only entries.** These are the dictionary entries the device fetched itself and the ignore rules set while signed out. The import path only adds what the account does not have, so a guest rule never overwrites a rule the account set, and this step does not wait for the pull to finish. Dictionary entries are the exception. A version fetched later replaces the version the server holds. `replica.adopt` copies the entities the server returns into the replica, and the entry with the same key in `local` is deleted.

**Step 4, change queue.** This step runs only when step 1 has settled, and it is the only place that sends changes. `Meng.change` writes the change to the queue, then calls `sync()`. If a run is already going, it runs one more round when it finishes. As a result, the changes of one device reach the server in the order the user made them, and no change arrives before the row it targets. The final send of a sign-out is the only exception. It sends without pulling. When the user sets an ignore rule, the device-only entry with the same key is deleted in the same transaction. The choice the user just made replaces the guest's old rule.

**Opening a page on another device.** Device A just looked up a word on page P. The user opens P on device B, with the same account.

```mermaid
sequenceDiagram
  participant C as Content of P (device B)
  participant B as Background (device B)
  participant S as Server
  C->>B: page_marks(P)
  B-->>C: marks from B's store (without A's lookup yet)
  B->>S: GET /v1/sync (last pull older than 30 seconds)
  S-->>B: A's lookup and word
  B->>B: replica.adopt → onChange([pageKey of P])
  B-->>C: marks_changed
  C->>B: page_marks(P)
  B-->>C: marks, with A's lookup
```

The delay is one request after the page finishes loading. If device B pulled in the last 30 seconds, the new underline waits for the next page open or for the 30-minute alarm. Changes made on the webapp reach the extension the same way. When the change is the status of a word, an ignore rule, or a dictionary entry, the notice is `all` and every open tab redraws.

## Sign-out

1. `session.beginSignOut()` sets the `leaving` flag and returns the leaving account with its session. From here on, new lookups have the owner `guest`, and a running sync stops at its next write.
2. The final send, as the leaving account, sends the account's `ready` drafts and the change queue, one try each. It does not pull and does not send device-only entries.
3. `session.endSignOut(user, leftover)` runs in one transaction:
   - The account still has drafts in any state, or changes in the queue, and the call does not say what to do with them. The transaction clears the `leaving` flag, attaches the `guest` drafts created since step 1 to the account, and returns the count of each kind. The draft count includes the drafts just attached, so a later `discard` deletes exactly the number reported. The device stays signed in, and the UI asks the user.
   - With `keep`, the account's drafts and device-only entries become the guest's. With `discard`, they are deleted. Device-only entries the guest wrote since step 1 (the dictionary entries of guest lookups, and the ignore rules the guest set) belong to the guest, like the drafts of those lookups, so `discard` leaves them. A dictionary entry from a lookup of the leaving account that returns after step 1 belongs to the account, and `discard` deletes it. If that lookup returns after step 3, when the draft is already deleted, the entry is not written. With either choice, the change queue is dropped, and the replica and the device session are deleted.
   - If nothing is waiting and the call says nothing, act as `discard`.
4. If the stored secret still belongs to the session just left, exchange that secret for an access token at the origin stored with it (or use the token the device holds for that same session), call `POST /oauth/revoke` at the same origin, then call `secrets.clearGrant` for that session. Last, delete the guest token. Another account may have signed in right after step 3. Its secret belongs to another session, so this step neither revokes nor deletes it. If the exchange or the revoke fails because the device is offline, the deletion still happens. That session expires by itself after 180 days unused.

If the transaction of step 3 fails, the device does the start-up work at once (clear the `leaving` flag, attach the `guest` drafts again), then reports the error. The device stays signed in, and the next sign-out can run without waiting for the service worker to wake again.

The count and the deletion are in one transaction, so no draft slips in between them. When a lookup starts before step 1 and returns after step 3, its result finishes the draft that now belongs to the guest, or is ignored if the user's choice deleted the draft.

## Expired session

The server returns `session_expired` when the device exchanges its secret for an access token and the server no longer holds that session. The device does two things:

1. `session.expire(user, grant)` sets the `expired` flag on the device session, if the device session still uses the session that was just rejected.
2. `secrets.clearGrant(grant)` drops the dead secret.

No other row changes. Drafts still belong to the account, the change queue still waits, and the replica still draws underlines. The UI invites the user to sign in again, and step 3 of "Sign-in" reconnects everything.

The device does not sign itself out here, because it does not know the reason. If the reason is that the server just rolled back to a backup, the replica on the device is the only copy left of what the server lost.

The user can still sign out while the device session carries the `expired` flag. Step 2 of "Sign-out" cannot send anything, so step 3 asks for `keep` or `discard` if drafts or changes remain. The UI also says that the replica will be deleted and that what the server does not have will be lost, and invites the user to export the device's data to a file first.

## After a server restore

The server rolls back to last night's backup. After the backup point, the user looked up L2 and L3, hid L1 (a lookup the backup holds), and erased one lookup.

1. The device exchanges its secret for an access token. If its session was created after the backup point, the server returns `session_expired`. The user signs in again, and the device session continues.
2. The pull ends with the server's `head`. `replica.compare` sees that the device confirmed a `rev` higher than that head rev, opens a new pull generation, and returns `again`. If someone wrote to the server in the meantime, its head rev is higher than every old `rev`, and the fingerprint mismatch does the same job.
3. The device pulls again from the start. The server sends L1 in its unhidden version, and `replica.adopt` accepts that version. The hide is lost.
4. The new pull does not touch L2, L3, or the tombstone. `replica.unconfirmed` returns L2 and L3 to send through `POST /v1/vault/import`, and queues a `lookup.erase` change for the tombstone.
5. The same sync pulls on from the cursor and calls `replica.compare` once more. The fingerprints on both sides match.
6. Step 4 of the sync sends that erase change, along with every change the user made that was not sent yet.

A word the user set to `known` after the backup point is a row the device owes, from the moment the first sync after the restore opens the new pull generation until the send-back reaches the server. If the user looks up that word again in that window:

- With their own key, the draft waits on the device, because step 2 sends nothing while rows are owed. The draft goes after the word.
- With quota, the server saves the lookup and creates the lemma at `learning`. That answer does not overwrite the word the device owes, and neither does the pull page that carries that same version. The device sends back `known`, the import rule replaces `learning`, and the server keeps `known`.
- If another device writes that word before the send-back, the pull page carries a different `rev`, so the server's version wins as for any other row. If the other device wrote before the lookup, the server already has the word, the answer carries no word, and the other device's version wins. The only exception is when the other device sets `learning` on the very word this lookup just created at `learning`. That write changes nothing on the server, so the `known` of this device wins over it (decisions.md).

Before the first sync after the restore, the device does not yet know which words it owes. A quota lookup in that gap copies the `learning` word the server just created over the `known` word, like any other write that reaches the server before the send-back (decisions.md).

The operator runs no command, and the user clicks nothing except the new sign-in in step 1. The lookups, words, dictionary entries, and ignore rules that the server no longer holds come back, and so do the erasures. An edit the server accepted after the backup point, on a row the backup still holds, does not come back, like the hide of L1 above. The full list of what a restore loses is in "Tradeoffs accepted" in [decisions.md](decisions.md).

## Start-up

Each time the service worker wakes, the first operation runs `session.recover` with the account, the origin, and the session of the stored secret:

| Device session | Secret in `chrome.storage.local` | What `recover` does |
|---|---|---|
| present, without the `leaving` flag | of that same account | writes the secret's `grant` into the device session when the secret has the same origin (decisions.md). It does nothing else |
| present, with the `leaving` flag | of that same account | clears the `leaving` flag, and attaches the `guest` drafts created during that unfinished sign-out to the account. The device stays signed in, and the user can sign out again |
| present | absent, or of another account | does the work of the row above if the `leaving` flag is set, then sets the `expired` flag. Nothing is deleted. If the secret belongs to another account, tells the client to delete it |
| absent | present | tells the client to delete the secret. A sign-out already finished its data part |
| absent | absent | does nothing |

The device session is the source of truth. The secret follows it.

## Offline

- `pageMarks` reads only IndexedDB, in one transaction. It reads the device session, the ignore rules, the lookups and drafts of the page, then the related lemmas and dictionary entries. Ignore rules and dictionary entries are merged from the replica and `local`. A draft whose `id` is already in the replica is skipped. `bestPerPlace` groups the lookups at the same place. The content script finds each `anchor` again with `findQuote` and draws with `CSS.highlights`. A place it cannot find with confidence is not drawn, and the side panel lists it as no longer found on the page. The content script reads the marks with `details: false`: with no surface forms, dictionary or word status. A word whose quote is not on the page as it was saved has the forms of its lemma asked for (`mark_forms`, kept by the background until the data changes, `keptForms`) and is placed again with them. A frame below the top gets its marks with the forms already in (`frame_start`, and `page_marks` with `forms`), since it finds few of the page's quotes as they were saved. A card asks for its word's dictionary as the pointer starts resting on the mark (`mark_dictionary`).
- Only the place that was looked up is underlined, and only an underlined place opens the popup on hover. Meng does not look for the other places of a looked-up word: `findPlaces` finds each lookup's own place, and `PageState` lists the lookups found, in page order. The side panel lists them in that order, one row per word with the word and its meaning (a passage has a row of its own, `placedRows`). A word looked up in more than one place shows "N lần" on its row, with a tooltip that explains it. A click on a row opens it in place, one row at a time, and sends `focus` for the word's first place, which scrolls to it and paints it with `meng-focus`; the popup's "Chi tiết" focuses the place and opens the panel, which opens that word's row on that lookup. The open row of a word looked up in more than one place has a stepper: up and down arrows and the position ("Chỗ 1/2"). Each arrow sends `focus` with the next lookup of the word, and the row shows that lookup's answer (`shownOf`). Lookups not on the page group by word the same way (`offPageRows`), and an open one lists the sentence of each, the newest three first and ten more for each "Xem thêm", so a word looked up hundreds of times keeps its actions in reach.
- The side panel's ⋯ menu starts with "Tắt gạch chân" and two choices: "Chỉ trang này", with the page title, sends `ignore.rule` with scope `page` and `pageKeyOf` of the page as its value; "Mọi trang trên <host>", with a line saying it covers the other articles of that website, sends scope `host` with the host name and `subdomains` false. A PDF has only the first choice, named "Trong file này". While a rule matches, the panel says at which level underlines are off and offers "Bật lại", which sends `ignored: false` for every rule `pageMarks` returned in `ignoredBy`; the lookups stay listed under a fold. A guest's rule applies at once from `local`; a signed-in user's rule applies once the sync that `Meng.change` starts gets it back.
- The trash icon in an open row asks first, in place under the icon (`ConfirmPopover`, focus on Huỷ so an Enter from habit keeps everything), then erases every lookup of that word on the page: it reads `Meng.history` filtered by the page and the text, calls `Meng.discard` for each, and runs `Meng.sync` so a saved lookup leaves the page at once. The panel offers no way to hide a lookup.
- The "Bỏ" of the lookup card does the same erase as the panel's trash: the content script sends `erase_word` with the lookup's id and page, the background reads the word from that lookup's mark and erases every lookup of it on the page, then runs `Meng.sync`. It asks in place, in a small question under the trash icon with focus on Huỷ and a soft red confirm that names how many lookups go when there is more than one; Esc closes the question before the card. A lookup still streaming is erased when it settles, by the id of the lookup it saved or replayed.
- A quota lookup while offline leaves the `open` draft, which later becomes `ready` with the error `interrupted`. In combination A, the next sync sends it up. In combination C, it stays on the device.
- A BYOK lookup while Meng is unreachable but the AI provider is reachable still runs, and the result stays in the draft.
- For a signed-in user, `Meng.change` puts the change in the queue and returns `queued`. The change goes out in the first sync whose pull step settles. The replica does not change until the server accepts the change. `Meng.pending()` tells the UI how many things are still waiting.
- A failed sync keeps the cursor, the drafts, and the queue unchanged.

## Discarding a draft, erasing a lookup

- **A draft** (`Meng.discard`). For a guest, delete the draft. For a signed-in user, delete the draft and queue a `lookup.erase` change for that id, in one transaction. The draft may have reached the server before the device got the response, and the erase change cleans up that case. If the change arrives first, the server writes a tombstone for an id it never had, and the draft that arrives later meets the tombstone. A quota lookup that is still streaming works the same way. `closeGate` meets the tombstone at the end of the stream and saves nothing.
- **A lookup that is still running.** The discard wins at every step. If the discard comes before the draft reaches disk, the lookup writes no draft and calls no AI. If the discard comes while `drafts.open` runs, the lookup deletes the draft it just wrote. If the discard comes after that, `drafts.finish` does not create the draft again. In every case, `settled` carries `not_found`.
- **A saved lookup** (`Meng.change` with `lookup.erase`). The server deletes the facts, the index keys, and the raw text, and leaves a tombstone. The tombstone reaches every device through sync, and each device deletes the content from its replica. The ledger row of that lookup stays, because it holds no content.
- **Many lookups on one page.** History can be filtered by page (`HistoryQuery.page`, `LookupQuery.page`). The user selects items and deletes them, and the UI sends one `discard` or one `lookup.erase` for each item. v1 has no "delete all" command.

## Webapp

```mermaid
sequenceDiagram
  participant W as Webapp (browser)
  participant S as Server
  participant G as Google
  W->>S: GET / → static files
  W->>S: GET /v1/me
  S-->>W: 401
  W->>S: GET /oauth/authorize?client=web
  S-->>W: set nonce cookie, redirect to Google (state = nonce)
  W->>G: sign in
  G-->>S: callback (code, state)
  S->>S: state matches cookie → create session → set session cookie
  S-->>W: redirect to /
  W->>S: GET /v1/words?sort=recent
  S-->>W: one page of WordSummary
  W->>S: POST /v1/changes [lookup.hidden]
  S-->>W: AppendResult → webapp redraws from entities
```

The v1 webapp has these screens: the word list, the detail of one word, the history by time (passages included, with a "Hiện mục đã ẩn" switch that shows only while the account still holds a lookup an older version hid), the sessions, the data page (export, import, delete the account), and, on a server that holds keys, the user's personal AI at Meng (`#/nhom/ai`): how Meng keeps the key, two steps to send it, then its state, spend and cap, with pause and delete. It erases lookups ("Bỏ", which asks first with "Bỏ" in focus, so Enter erases), shows again a hidden lookup, and revokes sessions. It does not show or change word status (decisions.md, open question 7). It does not look up words, and it has no screen that edits a lemma, hides a lookup or lists ignore rules ([design.md](../design.md) section 0).

## Export, import, leaving a server

**Export.** `exportFile` calls `exportPage` page by page, then joins the pages into one NDJSON file. On the webapp, each page is one `GET /v1/vault/export`. On the extension, each page is one transaction that reads everything on the device by key: the replica, the drafts, and the device-only entries. It needs no network. Drafts are exported as entities, with the parsed answer and an empty lemma. Export is the way out when the server no longer answers, and the way a guest keeps their data. If the replica has not finished pulling, the file records `complete: false`, and the UI says the file may be incomplete.

**Import.** A signed-in user picks a file. `importFile` reads it, splits it into batches that fit both 200 entities and 1 MiB, and sends each batch through `POST /v1/vault/import`. The server runs `mergeImported`, one transaction per batch:

- For `lookup` and `ignore`, the rule checks a lookup before it looks at the vault. A word-mode lookup whose `text` has no letter or digit, or whose `lemma` is not empty and fails `isLemmaKey` (such as "Dog" or " "), is rejected with `invalid_request`, whether the vault has nothing under that id, a lookup, or a tombstone. A lemma in the file is not normalized. After that check, if the vault already has that key (a tombstone included), it keeps its version. Otherwise it inserts the version in the file. A lookup keeps the `lemma` and `hidden` of the file. A word-mode lookup with an empty `lemma` (null or an empty string) gets the lemma from the answer by the rule of `assignLemma`, and when the answer has none, the surface form itself.
- For `dictionary`, insert the entry if it is missing. If it exists, the version in the file replaces it when `replacesEntry` allows, which means the file's version was fetched later, loses no source, and has different content.
- For `word`, a lemma that fails `isLemmaKey` is rejected with `invalid_request` before the vault is checked. If the word is missing, insert it. If it exists, take the `status` of the file only when the `status` on the server is still `learning` and the file's version differs.
- Each inserted lookup brings a `Word` at `learning` for its `lemma`, if that word does not exist yet.

Each rule gives the same result when applied a second time. For a file with no two rows under the same key, no rule depends on arrival order, and every file Meng exports is like that. If an import fails partway, the user imports the whole file again. There is no progress to remember.

**Moving to another server** (for example, from the project's server to a self-hosted one). Export a file, sign out, change `backendUrl`, sign in, and import the file.

**Removing the data from the server while keeping the extension.** Export a file, then delete the account. From then on, the user looks up as a guest. The exported file cannot be loaded back into the extension. Its destination is a server.
