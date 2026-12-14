# Server down on the first run

The extension starts for the first time while the Meng server is unreachable, or reachable but never answering. `createMeng` returns at once, the first lookup creates the database, and the guest BYOK lookup settles, saves its draft and marks the page, all without a single completed request to Meng (Test 19).

## Sub-features

- `first-run-down`: nothing listens at `backendUrl`; the lookup settles and the draft, pageMarks and history all show.
- `first-run-hang`: `backendUrl` accepts connections and never answers; the lookup still settles.
- `create-fast`: `createMeng` returns before any store or network step finishes.

## How to get to it (user POV)

- Install the extension with Wi-Fi off, or with `backendUrl` set to a server that is down, set a key, and look up a word.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Down.** `bin/drive.sh "$MENG_EVIDENCE/l2-server-down.txt" byok-guest --server down --first-run`. Expect `server down at …`, `settled … result=explained`, `drafts 1`, `pageMarks … 1 marks`, `history 1 items`, `requests to meng: attempted=0 completed=0`.
- **Hang.** `bin/drive.sh "$MENG_EVIDENCE/l3-server-hang.txt" byok-guest --server hang --first-run`. Expect `createMeng returned in <ms> ms, after 0 finished store or network steps` with `<ms>` under 5, and `settled … result=explained`.

## Gotchas

- `attempted=0` is the stronger claim: flow D does not even try Meng. The lookup only queues its usage report (`usage rows 1`); usage leaves at `sync`, which `byok-guest` never calls ([guest-usage.md](./guest-usage.md)).
- Export of the draft (the last clause of Test 19) is `bin/export.sh`, which exports with the network gone ([export.md](./export.md)).
