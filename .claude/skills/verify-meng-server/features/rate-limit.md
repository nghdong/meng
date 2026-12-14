# Rate-limit bucket

Every request goes through exactly one bucket of `RATE_LIMITS` in `apps/server/src/app.ts`. A bucket refuses the request one past its cap with `429 rate_limited` and a `retryAt` at the end of its clock-aligned minute or hour. `anonymous`, `guest_grant` and `usage` count by client address; the rest count by principal.

## Sub-features

- `bucket-anonymous` 60 a minute per address over `GET /v1/config`, `GET /v1/budget`, `GET /healthz` and the `/oauth` steps, and over every request refused before its own bucket: no token or a bad one, a deleted account's token, a guest token on a user route, an old `Meng-Client` (`426`), a bad public body, an unknown route (`404`).
- `bucket-guest-grant` 5 guest tokens an hour per address.
- `bucket-lookup` 20 lookups a minute per principal.
- `bucket-read` 120 reads a minute per principal, `bucket-search` 20 a minute for a GET with `search`.
- `bucket-write` 60 writes a minute per principal.
- `bucket-usage` 30 `POST /v1/usage` a minute per address, even across guest tokens.
- `address-hops` with `MENG_TRUSTED_PROXY_HOPS=1`, the client-written part of `X-Forwarded-For` does not change the bucket.
- `address-v6` two IPv6 addresses in one /64 share a bucket.

## How to get to it (user POV)

- A client that retries in a loop, or many clients behind one address.

## Driving it with curl

Preconditions:

- A run launched with `MENG_TRUSTED_PROXY_HOPS=1 bin/launch.sh <port>`, doctor ok. Drive each bucket from its own `X-Forwarded-For` address, so the `/healthz` polls of launch and the request of doctor, which count against `127.0.0.1`, do not shift the count.
- Start each count with at least 25 seconds left in the clock minute.

- **Anonymous.** Send 60 `curl -s -o /dev/null -w '%{http_code}\n' $BASE/v1/config -H 'x-forwarded-for: 203.0.113.1'`: sixty `200`. The 61st answers `429 rate_limited` with `retryAt` at the next minute, and so do `GET /v1/budget`, `GET /healthz` and a `refresh_token` grant to `POST /oauth/token` from that address. A guest grant from that address still answers `200`: it spends `guest_grant`, not `anonymous`.
- **Refused at the door.** From `-H 'x-forwarded-for: 203.0.113.3'`, send 60 requests that mix `GET /v1/me` with no token, `POST /v1/lookups` with a forged Bearer token, `GET /v1/config` with `-H 'meng-client: extension/0.0.0'` on a run launched with `MENG_MIN_EXTENSION=1.0.0`, and `GET /v1/nothing`. They answer `401`, `426` and `404`. The 61st of any kind answers `429`, and so does `GET /v1/config` from that address.
- **Guest grant.** Run `bin/guest.sh <port> -H 'x-forwarded-for: 203.0.113.2'` six times. The sixth prints the `rate_limited` error.
- **Lookup.** With one guest token, send 21 lookups with fresh bodies. Twenty print `http 200`, the 21st `http 429`.
- **Read and search.** With `$ACCESS`, send 120 `GET /v1/me` then one more: `429`. Send 21 `GET /v1/words?search=ru&sort=recent`: twenty `200`, then `429`.
- **Write.** With `$ACCESS`, send 61 `POST /v1/changes` with `{"changes":[]}`: sixty `200`, then `429`.
- **Usage.** Collect 31 tokens with `bin/guest.sh <port> -H "x-forwarded-for: 198.51.100.$n"`, five per address. Then send 31 `POST /v1/usage` with `{"entries":[]}`, a different token each time, all with `-H 'x-forwarded-for: 203.0.113.9'`. Thirty answer `204`, the 31st `429`.
- **Hops.** Send 61 `GET /v1/config` with `-H "x-forwarded-for: 10.9.$n.1, 203.0.113.5"`, changing the forged first entry each time. The 61st answers `429`. One more with `-H 'x-forwarded-for: 203.0.113.6'` answers `200`.
- **IPv6.** Send alternately `x-forwarded-for: 2001:db8:1:2::1` and `x-forwarded-for: 2001:db8:1:2:abcd::7`. The 61st answers `429`. `x-forwarded-for: 2001:db8:1:3::1` answers `200`.

## Gotchas

- The lane server listens on 127.0.0.1 only, so the socket address is always `127.0.0.1`. Distinct addresses need `MENG_TRUSTED_PROXY_HOPS=1` and an `X-Forwarded-For` written by curl, which stands in for the trusted proxy.
- `GET /v1/words` needs `sort`. Without it the request still spends the `search` bucket, then answers `422 invalid_request`.
- Windows are aligned to the clock. A loop that crosses a minute boundary starts a new window and the count looks wrong.
