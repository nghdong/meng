# Sessions and revoke

The sessions screen lists the account's live sign-ins, web and extension, with "Phiên này" on the current one. "Thu hồi" ends any of them; "Đăng xuất" ends this one. A browser whose session was revoked is refused on its next request and lands on the sign-in screen.

## Sub-features

- `sessions-list` shows one `[data-meng-grant]` per live grant of the account, and `[data-meng-current="true"]` on this browser's.
- `sessions-revoke-other` revokes another browser's grant; that browser's next request answers `401 session_expired` and it shows sign-in with `[data-meng-error="session_expired"]`.
- `sessions-revoke-self` revokes the current grant and goes to sign-in at once.
- `sessions-sign-out` posts `/oauth/revoke`, clears the cookie, and goes to sign-in.
- `sessions-origin` refuses a non-GET request that carries a live cookie but whose `Origin` is not `http://localhost:<port>`, or is missing, with `403 forbidden`, and the session stays live.

## How to get to it (user POV)

- Click the round account button at the right of the header, then "Phiên đăng nhập".

## Driving it with agent-browser

Preconditions:

- Two signed-in sessions of the same run: `A=$($B/open.sh <port> a)` and `X=$($B/open.sh <port> b)`, each through `$B/sign-in.sh`. Two names are two profiles with separate cookies.

- **B's id.** In `$X`, click `[data-meng-account]`, then `[data-meng-account-menu] [data-meng-nav="sessions"]`, `wait '[data-meng-current="true"]'`, then `G=$($B/ab.sh $X get attr '[data-meng-current="true"]' data-meng-grant)`. Keep `XC=$($B/cookie.sh $X)` for the curl check.
- **Origin check.** With `AC=$($B/cookie.sh $A)`, record `curl -s -w '\n%{http_code}\n' -X POST $BASE/oauth/revoke -H "cookie: __Host-meng=$AC" -H 'origin: http://evil.test'`, then the same without the `origin` header. Both answer `403` with `forbidden`. `curl -s -o /dev/null -w '%{http_code}\n' $BASE/v1/me -H "cookie: __Host-meng=$AC"` still answers `200`: the refused revoke ended nothing.
- **Revoke from A.** In `$A`, click `[data-meng-account]`, then `[data-meng-account-menu] [data-meng-nav="sessions"]`, `wait "[data-meng-grant=\"$G\"]"`, `click "[data-meng-revoke=\"$G\"]"`, wait 1500 ms. `get count "[data-meng-grant=\"$G\"]"` prints `0`, and A stays on `[data-meng-screen="sessions"]`.
- **B is refused.** In `$X`, click `[data-meng-nav="words"]`, `wait '[data-meng-screen="sign-in"]'`, then `get attr '[data-meng-error]' data-meng-error` prints `session_expired`. `curl -s -w '\n%{http_code}\n' $BASE/v1/me -H "cookie: __Host-meng=$XC"` answers `401` with `session_expired`.
- **Evidence.** `$B/shot.sh $A sessions-a.png` after the revoke, and `$B/shot.sh $X sessions-b.png` on B's sign-in screen.

## Gotchas

- Each fresh sign-in adds a grant, so the list grows with every profile and every curl sign-in on the same run. Pick rows by id, never by position.
- B's page keeps showing old data until it makes a request: the refusal appears on the next click or reload.
- `DELETE /v1/grants/{id}` answers `204` again on a repeat, so a double click is harmless.
- The liveness check runs before the `Origin` check, so a revoked cookie with a wrong `Origin` gets `401 session_expired`, not `403`. Run the Origin check on a live cookie.
