# Guest usage reports

A guest who looks up with their own key reports the token counts of each answered lookup to `POST /v1/usage` as `{ entries }`, up to 100 `UsageReport` a request.
The server adds the batch, in one `Store.write` through `recordGuestUsage`, into one `usage_daily` row per server day, provider and model, and answers `204` with no body. It writes no ledger row.
A model the server has no price for is counted under `other`.

## Sub-features

- `usage-added`: two reports for `claude-haiku-5-5` and one for an unknown model answer `204`. `usage_daily` then has a `claude-haiku-5-5` row with `lookups 2` and an `other` row with `lookups 1`. The ledger is unchanged.
- `usage-refused`: a report with a field `UsageReport` does not have answers `422 invalid_request`. A batch with no token answers `401 unauthenticated`, one with a user's access token `403 forbidden`, and one of 101 entries `413 too_large`. None adds anything.

## How to get to it (user POV)

- As a guest with your own key, look up words. The extension's sync sends the reports.

## Driving it with curl

Preconditions:

- A fresh run on `<port>`, doctor ok. `TOKEN=$(bin/guest.sh <port>)`.

- **Add.** Run
  `curl -s -w '%{http_code}\n' -X POST $BASE/v1/usage -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"entries":[{"provider":"anthropic","model":"claude-haiku-5-5","usage":{"input":40,"output":12,"cacheRead":0,"cacheWrite":0}},{"provider":"anthropic","model":"claude-haiku-5-5","usage":{"input":60,"output":12,"cacheRead":0,"cacheWrite":0}},{"provider":"anthropic","model":"made-up-model","usage":{"input":5,"output":12,"cacheRead":0,"cacheWrite":0}}]}'`.
  It prints `204` and nothing else.
- **Read the counter.** Run `sqlite3 -readonly -header -column "$(sed -n 's/^meng data //p' /tmp/meng-verify/<port>/server.log)" 'SELECT day, provider, model, lookups, input_tokens FROM usage_daily'`. Expect `claude-haiku-5-5 2 100` and `other 1 5` for today's UTC day.
- **No ledger row.** `bin/ledger.sh <port>` prints no row for this.
- **Refused.** The same request with `"lookupId":"x"` added to an entry answers `422` with code `invalid_request`. Without the `authorization` header it answers `401` with code `unauthenticated`. With `$ACCESS` from `bin/sign-in.sh` it answers `403` with code `forbidden`. A batch of 101 entries answers `413` with code `too_large`. The counter is unchanged after all four.

## Gotchas

- The counter adds and cannot deduplicate, so the same request sent twice counts twice. The device never resends; the server does not check.
- `usage_daily` has no payer column; a guest's reports are what `Store.read.usage` reports as payer `byok`, next to the ledger's rows. `meng usage` prints them as their own `byok` rows with cost `-`.
- The guest token costs a `guest_grant` request (5 an hour per address). Reuse it for every step.
