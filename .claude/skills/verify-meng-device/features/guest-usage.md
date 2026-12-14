# Guest usage reports and switchBackend

A guest who looks up with their own key queues one usage report per answered lookup.
The first report queued while the device has no guest origin records `backendUrl` as that origin, so the report stays with that backend.
`Meng.sync` takes up to 100 reports, deleting them in the same transaction, and sends them to `POST /v1/usage` with the guest token. With an empty queue it sends nothing and asks for no token.
A request that fails loses its reports, and the device never sends them again. The server counts what reached it, and nothing else.
`Meng.switchBackend`, when `backendUrl` is no longer the guest's origin (`DeviceSecrets.origin`), drops the unsent reports, the stored RemoteConfig and the guest token, records `backendUrl` as the guest's origin, and keeps every draft.

## Sub-features

- `usage-lost`: three reports, a failed `POST /v1/usage`, then a live one. The store holds 0 reports after the failed sync. The second sync sends nothing. The server counted 0.
- `switch-backend`: a BYOK report and a quota lookup's token and draft; after `switchBackend`, `guest token none, usage rows 0, RemoteConfig none, drafts 2`.

## How to get to it (user POV)

- As a guest with a key, look up words. The extension syncs in the background.
- In settings, change the server address.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **A lost batch.** `bin/drive.sh "$MENG_EVIDENCE/usage-lost.txt" usage-lost`.
  - Expect `usage rows 3 before the sync`.
  - Then `sync while usage fails: pulled=0 pushed=0 reachable=false` and `usage rows 0 after the failed sync`.
  - Then `sync again, with usage live: pulled=0 pushed=0 reachable=true`.
  - Then `server counted 0 guest BYOK lookups today; POST /v1/usage reached the server 0 times`, and `usage requests 1 [502]`.
- **Switch the backend.** `bin/drive.sh "$MENG_EVIDENCE/switch-backend.txt" switch-backend`.
  - Expect `before switchBackend: guest token yes (…), usage rows 1, RemoteConfig held`.
  - Then `after switchBackend: guest token none, usage rows 0, RemoteConfig none, drafts 2`, and `drafts 2` in the reopened store.
  - Then `guest origin after switchBackend: <the address after "prefs: backendUrl is now">`: the switch recorded the new origin even with no token held.

## Gotchas

- The RemoteConfig the drive starts with is a stand-in seeded in memory, not one fetched from the server: `Meng.config()` would fetch `GET /v1/config`, and no drive.ts scenario calls it (`bin/export.sh` does, [export.md](./export.md)). Only "held" or "none" is printed.
- The 502 comes from the server's front, so `reached the server 0 times` is the real App's count: the failed batch never reached `recordGuestUsage`.
- A sync with no guest token to be had (token request failed) keeps the reports for the next sync. Only a request that left with a token loses its batch.
- `switchBackend` with `backendUrl` still on the guest's recorded origin drops nothing, even when no token is held. `tests/device/usage.test.ts` covers that, A then B then A, and a token or a BYOK report that arrives after the switch; the drive always moves the origin once.
