# Quota lookup stream

A client sends a capture to `POST /v1/lookups` and reads `text/event-stream`: `section` events while the AI answers, then exactly one `done` carrying the outcome. The server records one ledger row per lookup id.

## Sub-features

- `lookup-stream` streams sections and one `done` with SSE headers.
- `lookup-saved` saves the lookup for a signed-in user and returns its entities in `done`.
- `lookup-in-progress` refuses the same id while it streams with `409 in_progress`, before any stream.
- `lookup-replay` answers a guest's finished id with `409 already_processed`. A signed-in user's finished id, or a fresh id on the same word in the same place, answers `200` with `done` `replayed`.
- `lookup-guest-gone` cancels the provider call when a guest hangs up, and closes the row `aborted` with full units.

## How to get to it (user POV)

- The extension sends a lookup when the user selects a word or a passage and has no key of their own.

## Driving it with curl

Preconditions:

- A run on `<port>`, doctor ok. For `lookup-guest-gone` and `lookup-in-progress`, launch with `--delay-ms 500`.
- A guest token from `bin/guest.sh <port>` or an access token from `bin/sign-in.sh`.

- **Stream.** Run `bin/body.sh ran > /tmp/meng-verify/<port>/body.json` then `bin/lookup.sh <port> $TOKEN /tmp/meng-verify/<port>/body.json`. It prints `event: section` lines, one `event: done` whose outcome kind is `answered`, then `http 200`. `curl -sN -D - …` shows `content-type: text/event-stream; charset=utf-8`, `cache-control: no-cache, no-transform` and `x-accel-buffering: no`.
- **Ledger.** Run `bin/ledger.sh <port> <id>`. The row reads outcome `completed`, payer `anonymous_pool` for a guest or `personal_quota` for a user, contract `word@1`, units `1` for a word, and output tokens `12`.
- **Saved.** Signed in, send `bin/body.sh walked` (a text no earlier lookup of that user used). `done` reads `{"kind":"answered",…,"entities":[{"type":"word",…},{"type":"lookup",…}]}`: the new word with status `learning`, and the lookup. A guest's `done` has `"entities":null`.
- **Replay.** As a guest, send the same body again. It answers `409` with code `already_processed`, and `server.log` has no new `fake-provider call` line. As the signed-in user, the same body answers `http 200` with `done` `{"kind":"replayed","by":"<id>","entities":[<the lookup>]}` and no provider call.
- **Guest hangs up.** On a `--delay-ms 500` run, run `LOOKUP_CURL='--max-time 1' bin/lookup.sh <port> $TOKEN <body>`. It prints a section or two, `http 200`, then `curl exit 28`. Within a second `server.log` shows `fake-provider call <n> aborted`, and `bin/ledger.sh <port> <id>` reads outcome `aborted`, units `1`.
- **In progress.** On a `--delay-ms 500` run, start one lookup in the background and send the same body at once. The second answers `409 in_progress`.

## Gotchas

- `done` is the last event. A transcript that ends without `event: done` is a failure, not a slow server.
- The guest lifetime is 10 units on the lane. After that the gate answers inside `done` with `anonymous_limit_reached`, still with `http 200`.
- A signed-in user who hangs up does not cancel the call: the answer is saved, and the row reads `completed`.
- A signed-in user who looks up the same text twice, even with a fresh id from `bin/body.sh`, gets `replayed` with no provider call and no ledger row. Give each signed-in lookup its own word.
- The lookup bucket is 20 a minute per principal, whatever the gate answers.
