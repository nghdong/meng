# Sign-in through the fake Google

A person opens the webapp, sees the sign-in screen, clicks "Đăng nhập bằng Google", and comes back to `/` signed in, on the list of their words. The browser holds the session as the HttpOnly cookie `__Host-meng`; the webapp never sees the secret.

## Sub-features

- `web-signed-out` shows `[data-meng-screen="sign-in"]` with no error note when no cookie is set.
- `web-sign-in` sets `__Host-meng-login` (the nonce), goes through `/oauth/authorize?client=web` and the callback, sets `__Host-meng`, and lands on `[data-meng-screen="words"]` with `tester@example.test` in the header.
- `web-cookie` makes the cookie a real session: `GET /v1/me` with it answers the user.
- `web-lost-session` sends any screen back to sign-in with `[data-meng-error="session_expired"]` once the server refuses the cookie.

## How to get to it (user POV)

- Open `http://localhost:<port>/` in a browser with no Meng cookie.
- Click "Đăng nhập bằng Google".

## Driving it with agent-browser

Preconditions:

- A run on `<port>`, doctor ok.

- **Open.** `S=$($B/open.sh <port> a)`. Then `$B/ab.sh $S get count '[data-meng-screen="sign-in"]'` prints `1` and `$B/ab.sh $S get count '[data-meng-error]'` prints `0`.
- **Sign in.** `$B/sign-in.sh $S` prints `http://localhost:<port>/`. `$B/ab.sh $S get count '[data-meng-screen="words"]'` prints `1`, and `$B/ab.sh $S get count '[data-meng-word]'` prints `50`, the first page.
- **Cookie.** `$B/ab.sh $S cookies get --json | jq '.data.cookies[] | {name, httpOnly, secure, sameSite}'` shows only `__Host-meng`, `httpOnly: true`, `secure: true`, `sameSite: "Lax"`. The login nonce cookie is gone.
- **Me.** `curl -s $BASE/v1/me -H "cookie: __Host-meng=$($B/cookie.sh $S)"` answers `{"principal":{"kind":"user","email":"tester@example.test"},…}`.
- **Evidence.** `$B/shot.sh $S sign-in.png` after the word list shows.

## Gotchas

- The page must be on `http://localhost:<port>/`. On `127.0.0.1` the callback still redirects to `localhost`, so the nonce cookie set on the other host is missing and the callback refuses with `invalid_request`.
- Each sign-in costs about seven `anonymous` requests out of 60 a minute per address: authorize, callback, `/`, the two assets, `favicon.ico`, and the refused `GET /v1/me` before sign-in.
- The webapp reads `GET /v1/me` once at load. A refused cookie only shows when the next request runs: reload or click a nav link.
- Every sign-in from a fresh profile makes a new `web` session row for the same account `tester`.
