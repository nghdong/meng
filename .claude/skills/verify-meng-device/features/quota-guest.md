# Guest quota lookup

A guest with no key of its own looks up on the project quota (flow C).
The device asks `POST /oauth/token` once for a guest token pinned to that origin. It writes the draft `open`, then sends `POST /v1/lookups` and reads the SSE stream.
Every `done` row and every reply outside the stream ends one of two ways:
- The draft becomes `ready` with the answer or the code.
- The outcome is unknown (offline, the stream cut, a proxy page, `in_progress`). The draft stays `open` and `settled` says why. A later sweep turns an `open` draft older than 15 minutes into `ready` with `interrupted`.
A guest has no vault: the server closes one ledger row and writes no lookup row.

## Sub-features

- `quota-answered`: `event section` lines, then `settled … draft=ready result=explained answer="chạy"`, with `token requests 1 [200]` and `lookup requests 1 [200]`.
- `quota-ledger`: `bin/ledger.sh` on the kept database shows one `guest anonymous_pool … completed 1` row and `lookup rows: 0`.
- `quota-limit`: the eleventh lookup on the default lifetime of 10 units settles `draft=ready result=none aiError=anonymous_limit_reached`.
- `quota-new-key`: after the server's signing key changes, the next lookup gets one 401, one new token and one resend: `token requests 2`, `lookup requests 3 [200 401 200]`, and it settles explained.
- `quota-known-codes`: `already_processed`, `shutting_down` and `client_too_old` each settle `draft=ready result=none` with that code.
- `quota-unknown`: `in_progress`, a 502 HTML page and a cut stream each settle `draft=open` with `error=in_progress` or `error=offline`. No resend: `lookup requests 1`.
- `quota-sweep`: a draft left `open` reads `draft=ready … aiError=interrupted` after the device opens 16 minutes later.
- `quota-discard`: a quota lookup discarded at any point settles `error=not_found` and leaves `drafts 0`.

## How to get to it (user POV)

- Install the extension, do not sign in, do not add a key, and look up a word.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Answered.** `bin/drive.sh "$MENG_EVIDENCE/quota-guest.txt" quota-guest --keep-db "$MENG_EVIDENCE/quota-guest.sqlite"`, then `bin/record.sh "$MENG_EVIDENCE/quota-guest.txt" .claude/skills/verify-meng-device/bin/ledger.sh "$MENG_EVIDENCE/quota-guest.sqlite"`.
  - Expect the `event section` lines and `settled … draft=ready result=explained`.
  - Expect `drafts 1` and `guest token yes (for http://127.0.0.1:<port>)`.
  - Expect one ledger row with `completed`, then `lookup rows: 0`.
- **Units used up.** `quota-guest --lookups 11`. Expect ten `result=explained` and one `aiError=anonymous_limit_reached`, with `token requests 1`.
- **New signing key.** `quota-guest --reply new-key`. Expect `rotated the server signing key`, `token requests 2 [200 200]`, `lookup requests 3 [200 401 200]`, and two `settled … result=explained`.
- **Known codes.** `quota-guest --reply already-processed`, `quota-guest --reply shutting-down`, `quota-guest --client-version 0.9.0`. Each `settled … draft=ready result=none` with `error=already_processed`, `error=shutting_down`, `error=client_too_old`.
- **Unknown outcome.** `quota-guest --reply in-progress`, `quota-guest --reply html-502`, `quota-guest --reply cut`. Each `settled … draft=open` with `error=in_progress`, `error=offline`, `error=offline`, and `lookup requests 1`.
- **Sweep.** `quota-guest --reply cut --sweep-after 16`. Expect `settled … draft=open … error=offline`, then `drafts before the sweep: open`, then `drafts 1` with `draft=ready result=none … aiError=interrupted`. With `--sweep-after 15` the draft stays `open`: the cut-off is strictly older than 15 minutes.
- **Discard.** `discard-late --payer quota`, and with `--discard-at fetch`, `--discard-at fetch.read`, `--discard-at drafts.finish`. Each prints `ok the discarded lookup settles with not_found` and ends `drafts 0`.

## Gotchas

- The server's fake provider answers every word with the same `ran` answer (`chạy`), so `answer=` does not name the looked-up word on this path. The BYOK path's fake Anthropic does.
- `--client-version 0.9.0` is refused at the token request, before any lookup: `token requests 1 [426]`, `lookup requests 0`. That is still `client_too_old`, and the AI was not called.
- `in-progress` is staged by the front: it starts a copy of the same request, holds the provider until the device's own request has its 409, then lets the copy finish. The ledger then has the copy's row, not one for the device's request.
- The guest lifetime counts by guest token: the gate's key is `g_<sub of the token>` (`packages/core/src/billing.ts`). A second device, or a device whose token was dropped, gets a new token and 10 new units on the same address. The pool (`MENG_GUEST_POOL_UNITS_PER_DAY`) counts every guest together. What counts by address is the `guest_grant` rate bucket (60 tokens an hour) and the share of the pool one network may take (`MENG_GUEST_NETWORK_PERCENT`, `apps/server/src/guests.ts`). Each drive has its own server, so every count starts fresh.
- `--sweep-after` opens a second `createMeng` on the same factory with only its clock moved. The first instance's connection is closed first.
