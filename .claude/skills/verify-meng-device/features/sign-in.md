# Sign in and attach the guest drafts

A guest signs in with Google. `Meng.account.signIn` reads `backendUrl` once, opens the sign-in window (`AuthDriver.authorize`) on that origin's `GET /oauth/authorize` with PKCE, and exchanges the code at the same origin, even when `backendUrl` changes while the window is open.
Then `session.signIn` runs one transaction. With no session on the device it sets the session, clears a leftover replica, relabels every `guest` draft to the account and drops the queued usage reports. With an expired session of the same account on the same origin it records the new grant and clears `expired`. Anything else returns false: the client revokes the grant it just got and `signIn` resolves `{ status: 'refused' }`.
Only after that does the secret go into the secrets record, with its origin, replacing the guest token. Then one `sync`, which sweeps and sends the attached drafts to `POST /v1/drafts` with the access token of the code exchange ([byok-signed-in.md](./byok-signed-in.md)).
The attached drafts show in `history` and `pageMarks` right after the `session.signIn` transaction, before its sync, and `onChange` fires with `all`. The sign-in sync pulls first (one `GET /v1/sync` on an empty vault), then sends them, and they show as saved.

## Sub-features

- Case one: guest drafts become the account's, the usage queue empties, an old replica goes.
- A guest lookup (BYOK or quota) that is still running at sign-in finishes the relabelled draft. Its BYOK usage report is not queued.
- The origin pin: a second server named by `backendUrl` mid-sign-in sees no request.
- Case three: a device signed in as one account refuses another, and revokes the new grant.

## How to get to it (user POV)

- As a guest with some lookups on the device, press "Sign in" and pick a Google account.
- To see case three, sign in again with another Google account without signing out.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Relabel.** `bin/drive.sh "$MENG_EVIDENCE/sign-in.txt" sign-in --guest-drafts 3`.
  - Expect `before sign-in: session none, draft owners [guest guest guest], usage rows 3, replica lookups 0`.
  - Then `drafts push 1: 200 …` from the sign-in sync, `signIn as alice: signed_in`, and `after sign-in: draft owners [], guest drafts 0, usage rows 0, replica lookups 3`: the sync saved every attached draft. To see them under the account before the push, use `--crash-after session.signIn`.
  - Then `after sign-in: history 3 items` (`at=server`: the sign-in sync saved them) and `pageMarks 3 marks`, `onChange since signIn was called: all | https://example.com/story | all`, `pulls 1`: the sign-in sync pulls before it pushes.
- **Crash between the transaction and the secret.** `--crash-after session.signIn`: `signIn as alice: crashed`, then `reopened the store … session user=…` and every draft `owner=<that user>`. The secrets record holds no grant.
- **A lookup across sign-in.** `--guest-drafts 1 --running`, with `--payer byok` or `--payer quota`: `signIn as alice while lookup <id> streams: signed_in`, then that lookup's `settled … result=explained`, and `drafts 0`: its draft was sent under the account right after it finished.
- **Origin pin.** `--switch-during --requests`: `while the sign-in window is open: backendUrl is now <second>`, then `second server access log: 0 requests`.
- **Another account.** `--then-as bob`: `signIn again, as bob: refused`, `device data unchanged by the second sign-in: yes; secrets unchanged: yes`, `revoke requests 1 [204]`.
- **Old replica.** `--guest-drafts 1 --old-replica --dump`: `before sign-in: … replica lookups 1`, then `dump lookups 1 rows` holding the guest draft that the sign-in sync saved, not the seeded `swam` row.

## Gotchas

- The fake Google has no page: `login_hint` is the account (`--as`), and the window is a chain of 302s that `tests/fakes/auth-driver.ts` follows until it reaches the extension's `chromiumapp.org` address.
- Case two (an expired session of the same account) has no flag here. `session.recover` now runs at every store open and marks a session `expired` when the secrets record holds no grant, or another account's ([sign-out.md](./sign-out.md), lane 9). So after a crash between `session.signIn` and the secret, the next wake marks the session expired, and a second `signIn` as the same account takes case two.
- A new BYOK lookup after sign-in is flow B: drive it with `byok-signed-in`. A new quota lookup after sign-in is flow A: drive it with `quota-signed-in`. `--running` starts its lookup as a guest, so its `drafts.open` runs before the sign-in, and its draft is sent right after it finishes.
- `--old-replica` writes the row with `seedReplica` from `@meng/store-idb`: no `DeviceStore` method writes a replica row without a session.
