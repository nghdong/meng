# Guest token

A client with no account asks `POST /oauth/token` for a guest token. The token is a JWT that never expires, the server writes no row for it, and it reaches only the routes api.md marks "guest".

## Sub-features

- `guest-issue` issues a token for `grant_type` `urn:meng:grant:guest`.
- `guest-me` shows the guest principal and its funds on `GET /v1/me`.
- `guest-fence` refuses a guest on a user-only route with `401 unauthenticated`.
- `guest-not-secret` refuses a guest token used as a grant secret with `session_expired`.

## How to get to it (user POV)

- The extension asks for a guest token on first use, before any sign-in.

## Driving it with curl

Preconditions:

- A fresh run on `<port>`, doctor ok.

- **Issue.** Run `bin/guest.sh <port>`. It prints a token of three dot-separated parts.
- **Me.** Run `curl -s $BASE/v1/me -H "authorization: Bearer $TOKEN"`. The body has `"principal":{"kind":"guest"}` and a `funds` list with the guest lifetime fund.
- **Fence.** Run `curl -s -w '\n%{http_code}\n' -X POST $BASE/v1/me/delete -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"confirm":"delete"}'`. It answers `401` with code `unauthenticated`.
- **Not a secret.** Run `curl -s -X POST $BASE/oauth/token -H 'content-type: application/json' -d "{\"grant_type\":\"refresh_token\",\"refresh_token\":\"$TOKEN\"}"`. It answers code `session_expired`.

## Gotchas

- Five guest tokens an hour per address. The sixth answers `429 rate_limited` with `retryAt` at the next hour.
- Every lane run signs with the same `MENG_SIGNING_KEY`, so a guest token from another run still answers `200`. Only a run with another key answers `401 unauthenticated`.
