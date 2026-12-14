# Sign-in through the fake Google

The extension signs in with `GET /oauth/authorize`, Google, the callback, and `POST /oauth/token` with PKCE. It gets a 15-minute access token and a grant secret. The secret buys new access tokens until it is revoked, left unused for 180 days, or its account is deleted.
The webapp signs in with `client=web` instead: no PKCE, and the grant secret lands in the `__Host-meng` cookie.

## Sub-features

- `signin-pkce` signs in and returns `access_token`, `refresh_token` (the grant secret), `user` and `grant`.
- `signin-refresh` exchanges the secret for a new access token.
- `signin-kinds` refuses the secret as a Bearer token (`401 unauthenticated`) and an access token as a secret (`401 session_expired`).
- `signin-revoke` revokes the grant: the next exchange answers `session_expired`.
- `signin-delete` deletes the account: its access token and its secret both answer `401`.
- `signin-web` signs the webapp in with a cookie session. A write with the cookie needs `Origin` equal to `MENG_PUBLIC_URL`, and revoke clears the cookie.

## How to get to it (user POV)

- The user chooses sign in with Google in the extension, or on the webapp.

## Driving it with curl

Preconditions:

- A run on `<port>`, doctor ok. The fake Google has no page: `login_hint` is the identity.

- **Sign in.** Run `bin/sign-in.sh <port> alice > /tmp/meng-verify/<port>/alice.json`. It holds an `access_token`, a `refresh_token` starting `mgs_`, and a `grant`. Set `ACCESS=$(jq -r .access_token …)` and `SECRET=$(jq -r .refresh_token …)`.
- **Me.** `curl -s $BASE/v1/me -H "authorization: Bearer $ACCESS"` shows `{"principal":{"kind":"user","email":"alice@example.test"},"funds":[{"owner":"personal","used":0,"limit":30,…}]}`.
- **Refresh.** `curl -s -X POST $BASE/oauth/token -H 'content-type: application/json' -d "{\"grant_type\":\"refresh_token\",\"refresh_token\":\"$SECRET\"}"` returns a new `access_token` and `refresh_token: null`.
- **Kinds.** `curl -s -w '\n%{http_code}\n' $BASE/v1/me -H "authorization: Bearer $SECRET"` answers `401 unauthenticated`. The refresh call with `$ACCESS` as the secret answers `401 session_expired`.
- **Revoke.** `curl -s -w '%{http_code}\n' -X POST $BASE/oauth/revoke -H "authorization: Bearer $ACCESS"` answers `204`. The refresh call with `$SECRET` then answers `session_expired`.
- **Delete.** Sign in as `bob`, then `curl -s -w '%{http_code}\n' -X POST $BASE/v1/me/delete -H "authorization: Bearer $BOB_ACCESS" -H 'content-type: application/json' -d '{"confirm":"delete"}'` answers `204`. `GET /v1/me` with that access token and the refresh call with that secret both answer `401`.
- **Web.** `curl -s -D - -o /dev/null "$BASE/oauth/authorize?client=web&login_hint=carol"` answers `302` to the same path at `http://localhost:<port>` with `moved=1` and no cookie, because `$BASE` is not the host of `publicUrl`. With `-H "host: localhost:<port>"` it answers `302` to the callback and sets `__Host-meng-login=<nonce>`. Send the path and query of that `location` to `$BASE` with `-H "cookie: __Host-meng-login=<nonce>"`: `302` to `http://localhost:<port>/` and `set-cookie: __Host-meng=mgs_…; …; Max-Age=15552000`. `GET /v1/me` with `-H "cookie: __Host-meng=<secret>"` shows `carol@example.test`. `POST /oauth/revoke` with the cookie and no `Origin` answers `403 forbidden`; with `-H "origin: http://localhost:<port>"` it answers `204` and `set-cookie: __Host-meng=; …; Max-Age=0`. `GET /v1/me` with the old cookie then answers `401 session_expired`.

## Gotchas

- An access token stays valid for its 15 minutes after a revoke: it is checked by signature and account row, not by grant. The secret is what dies.
- Each sign-in costs three `anonymous` requests (authorize, callback, token).
- The callback code is single use and lives 60 seconds.
- Signing in as the same subject after a delete makes a new account with a new `user` id.
- The lane's `MENG_PUBLIC_URL` is `http://localhost:<port>`, not `127.0.0.1`. Use that exact origin in the `Origin` header.
