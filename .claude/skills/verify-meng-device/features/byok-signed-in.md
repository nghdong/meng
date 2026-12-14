# Look up signed in, with your own key

A signed-in device looks up with its own key (flow B). The lookup streams from the provider and finishes its draft as `ready`, exactly as a guest's does, and `settled` comes from that draft without waiting for Meng.
Right after `settled`, the device sends the account's `ready` drafts to `POST /v1/drafts` with an access token. The token comes from the sign-in itself, or from exchanging the grant's secret (`refresh_token`) at the origin recorded with that secret. The secret has to match the session's account and origin.
The server runs `commitDraft` per draft: a `saved` or `replayed` verdict drops the draft and copies the returned lookups into the replica, `rejected` parks it on the device, and `in_progress` keeps it `ready`.
`sync` on a signed-in device sweeps and then runs the same push (step 2 of flows.md, "Sync"). It reads at most 500 `ready` drafts, in id order, and sends them in requests of at most 50.

## Sub-features

- The draft carries provider, model and token counts. The key never goes to Meng (Constraint 4). The server writes one `byok` ledger row with 0 units (Constraint 5).
- Drafts go only to the origin of the session's grant, never to a `backendUrl` changed later (Constraint 15).
- The strike rules of api.md, "Verdicts for what the device sends":
  - A failed send from `sync` adds a strike when it is a `500`, a final code for the whole request, or a body that is not Meng's.
  - The fifth strike parks the draft as `rejected` with that code.
  - The network, `401`, `426`, `429` and `503` add no strike and stop the round.
  - The send right after a lookup never strikes.
- `Meng.resend` puts a parked draft back to `ready` and syncs.
- Guest drafts attached at sign-in go in the sign-in's own sync, exactly once whatever step the device crashes at.

## How to get to it (user POV)

- Sign in, keep "Use my own key" on in Options, and select a word. The mark shows at once. History shows the lookup as saved after the push.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Saved.** `bin/drive.sh "$MENG_EVIDENCE/byok-signed-in.txt" byok-signed-in --guest-drafts 0`. Expect `drafts push 1: 200 … "status":"saved"`, `after the send right after the lookup: draft none`, and `vault lookups 1 …`. Then `<id> receipt=byok ledger=byok units=0 completed`, `byok ledger rows today: claude-haiku-5-5=1`, `drafts 0`, and the mark `pending=false`. For the raw sqlite rows, add `--keep-db <file>` and run `bin/ledger.sh <file>`.
- **Network down, then up (lane 2).** `--drafts-replies offline,offline`. Expect `pageMarks before any sync: <id> pending=true meaning="…"`, then `sync round 1: … reachable=false` with `attempts=0`, then `sync round 2: … pushed=1` and `vault lookups 1`.
- **Crash during the push (lane 3).** `--guest-drafts 5 --lookups 0 --crash-after <step>` for `drafts.ready`, `fetch /v1/drafts` and `drafts.settle`. Expect `signIn as alice: crashed`, `crashed after …: a new Meng on the same device and secrets syncs`, and `vault lookups 5, distinct 5, each sent draft once: yes`.
- **in_progress (lane 4).** `--reserved`. Expect `"status":"in_progress"` on every push, `vault lookups 0`, and the draft `status=ready attempts=0`.
- **replayed (lane 5).** `--replayed`. A second device signed in as the same account, with AI for words off, looks up the same place. Its sign-in sync has already pulled the first lookup, so the place replays from its replica: expect `second device: lookup <id> at the same place settled <first id> at=server …`, `second device: drafts 0`, its pageMarks showing the first id `pending=false`, and `drafts pushes 1`. No push carries `"status":"replayed"`: no drive reaches the server's `replayed` verdict for a draft any more.
- **Vault full (lane 6).** `--vault-bytes 1`. Expect `"status":"rejected","code":"vault_full"`, then the draft `status=rejected attempts=0 error=vault_full` after the sync.
- **Strikes (lane 7).** `--drafts-replies 500,500,500,500,500,429,429,429,500`. The first `500` is the send right after the lookup and leaves `attempts=0`. Then attempts go 1 to 4, stay at 4 through the three `429`, and the last `500` gives `status=rejected attempts=5 error=internal`. The extra round sends nothing.
- **Resend (lane 8).** `--drafts-replies 500,500,500,500,500,500 --resend`. Expect `status=rejected attempts=5`, then `resend <id>: 1 pushes, draft none` and `vault lookups 1`.
- **No key (lane 9).** `--guest-drafts 2 --requests`. Expect `requests to meng carrying the device key anywhere (URL, header, body): 0`, and `requests to the provider: 3, carrying the device key: 3`.
- **Batches (lane 10).** `--guest-drafts 120 --lookups 0`. Expect `drafts push 1: 200, vault lookups after it 50`, then `100` and `120`, and `saved in id order: yes`.

## Gotchas

- `--drafts-replies` fakes the reply on the device side of `fetch`, like a proxy in front of Meng. The body is HTML, never Meng's JSON. Each entry answers one `POST /v1/drafts`, in order.
- `byok-signed-in` always uses the key. The signed-in quota path (flow A) is `quota-signed-in` ([quota-signed-in.md](./quota-signed-in.md)).
- `sync` pulls before it pushes. A failed send in a `sync` round counts only when that round's pull reached its last page.
- With more than 50 guest drafts the server runs without rate limits, so 120 lookups fit in a minute.
