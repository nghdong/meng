---
name: verify-meng-web
description: Drive the Meng webapp (apps/web, served at / by the lane server) and the Meng extension (apps/extension, loaded unpacked) in a real Chrome through agent-browser, signed in through the fake Google over a seeded vault, and capture screenshots plus console logs as proof. Use to verify a webapp, web-session or extension change live, to run the webapp and extension lanes (word list, word detail with no status, word detail on a heavy word, history with hidden lookups, revoking a session, the Origin check, an extension lookup and its underline after reload, a PDF viewer lookup, the Meng 2 look, the dictionary fallback, the page_marks probe), to run the file lanes (webapp export, delete the account, sign in again and import; extension export with drafts, before the first pull, and with the server down), or whenever a claim about what the webapp or the extension shows needs evidence beyond unit tests.
---

# Verify the Meng webapp and extension

The first surface is the webapp in `apps/web`: hash routes `#/words`, `#/words/<lemma>`, `#/history`, `#/sessions`, `#/data`, all on `/`.
The second is the extension in `apps/extension`: its content script on the fixture pages the server serves at `/fixtures/`, and its pages `options.html`, `viewer.html` (the PDF viewer) and, in the lane build only, `probe.html`.
The lane server `tests/server/serve.ts` runs the real `createApp` over a real SQLite file and serves `apps/web/dist` at `/`. Only the AI provider and Google are fakes.
`tests/reads/seed.ts` fills the vault of the fake Google's default identity `tester` before the server starts, so sign-in lands on a full word list.
It never calls Anthropic or Google: the extension's three dictionary sources point at `tests/fakes/dictionary.ts`, on `<port>+1`.

All helpers live in `.claude/skills/verify-meng-web/bin/`. Paths below are from the repo root. Each run owns one port; two runs on two ports share nothing.

## Launch

```sh
.claude/skills/verify-meng-web/bin/launch.sh 18787
S=$(.claude/skills/verify-meng-web/bin/open.sh 18787 a)
.claude/skills/verify-meng-web/bin/sign-in.sh "$S"
```

- `launch.sh <port> [seed args]` refuses a port a run already owns or another process holds, and the fake dictionary's port `<port>+1` too. It runs `bun run --filter @meng/web build`, builds the extension into `<run>/ext` (`bun apps/extension/build.ts --backend http://localhost:<port> --dictionary http://localhost:<port+1> --key ext/key.b64 --probe`), copies `fixtures/` into the served folder, seeds `/tmp/meng-verify-web/<port>/data/meng.sqlite` with `bun tests/reads/seed.ts` (default `--lookups 2000 --lemmas 300`), then starts `bun tests/server/serve.ts --port <port> --dir <run>/data` in the background. It starts the server with `MENG_EXTENSION_IDS` set to the pinned id in `ext/id.txt`, so the extension can sign in. It returns once `GET http://localhost:<port>/healthz` answers `200` and prints the run folder (`server.pid`, `server.log`, `seed.json`, `sessions`, `ext/`, `web/`, `data/`, and one `cdp-<session>` per extension session).
- The page_marks probe needs a page with many lookups: add `--page http://localhost:<port>/fixtures/probe --on-page 500` to the seed args. The URL need not exist; only the extension's replica reads it.
- A heavy word: `launch.sh 18787 --lookups 52000 --lemmas 300 --big 50000` gives the lemma `big` exactly 50,000 live, unhidden word lookups. `--big` must not exceed `--lookups`. The seed takes about 5 s.
- `open.sh <port> <name>` opens `http://localhost:<port>/` in a new agent-browser session named `w<port>-<name>`, waits for a `[data-meng-screen]`, records the name in the run's `sessions` file, and prints it. Each session is its own fresh profile: agent-browser starts Chrome headless on a temporary `--user-data-dir`, so two names are two browsers with separate cookies.
- `sign-in.sh <session>` clicks `[data-meng-sign-in]` on the sign-in screen and waits for `[data-meng-screen="words"]`. The fake Google has no page and always signs in as `tester@example.test`.
- `ext-open.sh <port> <name> [path]` opens a fresh profile with the run's extension loaded, on `http://localhost:<port><path>` (default `/fixtures/story.html`), and prints the session name `e<port>-<name>`. Set `MENG_HEADED=1` to watch it.
- Always use `http://localhost:<port>/`, never `127.0.0.1`. The server's `publicUrl` is `http://localhost:<port>`; the sign-in callback, the nonce cookie and the `Origin` check all compare against it.
- The server loads `apps/web/dist` into memory at start-up. A rebuild needs a new launch.

## Doctor

```sh
.claude/skills/verify-meng-web/bin/doctor.sh 18787 "$S"
```

Read-only. It checks that the pid in `server.pid` is alive and holds the listening socket, that `GET /healthz` answers `200`, and that `GET /` answers `200` with `content-security-policy: script-src 'self'` and the webapp's `index.html`. Given a session, it also checks that the page is on `http://localhost:<port>/` and shows exactly one `[data-meng-web]` root, and prints the current `data-meng-screen`.
It prints `doctor: ok pid=… port=… db=… session=… screen=…`. Given an extension session (`e<port>-<name>`), it instead checks over CDP that the session runs the service worker `chrome-extension://<pinned id>/background.js`, and prints `worker=… url=…`. Run it before the first drive and after any failed one.

### Loading the extension

- Google Chrome 137 and later ignore `--load-extension`, so `agent-browser --extension <folder>` starts Chrome 158 here without Meng: `cdp.mjs <port> targets` lists no Meng worker. Measured on 24/11/2026.
- `ext-open.sh` therefore starts the session with `--args --enable-unsafe-extension-debugging`, then loads `<run>/ext` with the CDP call `Extensions.loadUnpacked` (`bin/cdp.mjs <cdp port> load <folder>`). It checks the id against `ext/id.txt`. The key in `ext/key.b64` is a public key; it only pins the id.
- Calling `cdp.mjs load` again on the same folder reloads the extension in place, and `chrome.storage` and IndexedDB stay.
- Headless works for every feature here, `chrome.identity.launchWebAuthFlow` included, because the fake Google redirects without a page.

## Drive

Every browser step is `bin/ab.sh <session> <agent-browser command>`. It passes `--session` and `--executable-path` for the system Google Chrome (override with `MENG_CHROME`).
Use `wait`, `click`, `select`, `fill`, `reload`, `get count|attr|text|url`, `snapshot -i`, `cookies get --json` and `network requests`. Do not build steps on `agent-browser eval`: the command guard of this machine refuses any command line containing that word.

Pick the screen by `data-meng-screen` and controls by their `data-meng-*` hooks:

| Hook | Where | What |
|---|---|---|
| `[data-meng-web]` | root | the webapp root, always present |
| `[data-meng-screen="sign-in\|words\|word\|history\|ai\|sessions\|data\|admin"]` | each screen | the screen shown. `admin` (`#/admin`) answers only `tester`, the admin of the dev server |
| `[data-meng-range-option="day\|week\|month"]`, `[data-meng-bucket="<n>"]`, `[data-meng-person]` | admin | the period, a bar of the chart (hover for its tooltip `[data-meng-tip]`), a row of the people table |
| `[data-meng-sign-in]` | sign-in | "Đăng nhập bằng Google" |
| `[data-meng-nav="words\|history"]` | header | the two tabs |
| `[data-meng-account]`, `[data-meng-account-menu] [data-meng-nav="ai\|sessions\|data\|admin"]` | header | the round account button, and the menu it opens: "Kết nối AI", "Phiên đăng nhập", "Dữ liệu của bạn", and "Quản trị" (`admin`) for an admin only. Click `[data-meng-account]` before a menu item, or open `#/ai`, `#/sessions`, `#/data` directly |
| `[data-meng-locale-option="vi\|en"]` | header, sign-in | the VI / EN switch |
| `[data-meng-search]`, `[data-meng-sort="<value>"]`, `[data-meng-sort-option="recent\|most_looked\|alpha"]` | words | search box (sent 400 ms after typing stops); the sort switch, which names the current value, and its three buttons. Sort with `click '[data-meng-sort-option="alpha"]'` |
| `[data-meng-word="<lemma>"]` | words | one row, a link to `#/words/<lemma>` |
| `[data-meng-lemma="<lemma>"]` | word | on the word screen's section |
| `[data-meng-dictionary="<form>"]` | word | one dictionary entry |
| `[data-meng-lookup="<id>"]`, `[data-meng-lookup-toggle="<id>"]` | word, history | one lookup row, and its head, which opens and shuts it in place. The row's actions show only while it is open |
| `[data-meng-erase="<id>"]`, `[data-meng-erase-dialog="<id>"] [data-slot=confirm-yes]` | word, history | the bin "Bỏ lượt tra này" at the foot of an open row (click `[data-meng-lookup-toggle="<id>"]` first), and "Bỏ" in the question that opens under it (focus starts on Huỷ, so Enter keeps the lookup) |
| `[data-meng-unhide="<id>"]`, `[data-meng-hidden="true\|false"]` | word, history | "Hiện lại" at the foot of an open row, only on a lookup an older version hid; each row carries `data-meng-hidden` |
| `[data-meng-hidden-switch]` | history | "Hiện mục đã ẩn", shown only while the account holds a hidden lookup; read it with `get attr … aria-checked` |
| `[data-meng-grant="<id>"][data-meng-current="true\|false"]` | sessions | one session row |
| `[data-meng-revoke="<id>"]`, `[data-meng-sign-out]` | sessions | "Thu hồi" on every other row, "Đăng xuất" on the row of this session |
| `[data-meng-export]`, `[data-meng-export-done="<file name>"]` | data | "Tải về", and the note naming the downloaded file |
| `[data-meng-import-file]` | data | the hidden file field behind "Chọn file"; `upload` sets it, and choosing a file imports it at once |
| `[data-meng-import-result]` with `data-meng-sent`, `data-meng-added`, `data-meng-rejected` | data | the counts `importFile` returned |
| `[data-meng-delete-account]`, `[data-meng-delete-confirming]`, `[data-meng-delete-confirm]`, `[data-meng-delete-cancel]` | data | "Xoá tài khoản", the confirmation dialog, "Xoá vĩnh viễn", "Huỷ" |
| `[data-meng-more]`, `[data-meng-retry]` | lists | "Xem thêm", "Thử lại" |
| `[data-meng-error="<code>"]` | anywhere | an error note with its `MengError` code |
| `[data-meng-empty="words\|no-match\|history\|word-missing\|trouble"]` | lists | the bird and a few words where a list is empty or could not load |

- `get attr '<selector>' <name>` reads the first match, for example `get attr '[data-meng-word]' data-meng-word` is the first row's lemma.
- `download '<selector>' <file>` clicks a control and saves the download it starts; `upload '<selector>' <file>` sets a file field.
- `network requests --filter /v1/` lists what the webapp asked for; `network request <id> --json` shows a request body but not the response body.
- For a `curl` against the routes as this browser, take the session secret with `bin/cookie.sh <session>` and send it as `-H "cookie: __Host-meng=…"`. A non-GET request with the cookie also needs `-H 'origin: http://localhost:<port>'`.
- Errors are JSON `{"error":{"code":…,"message":…}}` with the HTTP status of `ERRORS` in `packages/domain/src/model.ts`.

Extension hooks. The content script draws in closed shadow roots, so its state is on the host elements:

| Hook | Where | What |
|---|---|---|
| `meng-root[data-meng-root="bubble"][data-meng-bubble="shown"]` | page | the M button after a selection; `click` it to look up |
| `meng-root[data-meng-root="popup"]` | page | `data-meng-popup` `open\|closed`, `data-meng-state` `loading\|settled\|error\|mark`, `data-meng-tab` the tab shown (empty when none), `data-meng-error` the code of a failed lookup, `data-meng-marks` looked-up places found on the page, `data-meng-underlined` how many of them are underlined (the same count: a `known` word is underlined like any other) |
| `[data-meng-options]` with `data-meng-session="none\|active\|expired"`, `data-meng-replica="<state>"` and `data-meng-hero="<kind>"` (`loading` until `account.me` answers) | `options.html` | Options. The status card's red button carries `data-meng-cta="<kind>"`, and `[data-meng-sign-in]` when it signs in; `[data-meng-tile="free"] [data-meng-left]` is the count it shows. For an account with an AI at Meng or a group, `[data-meng-lanes="<the lane that pays>"]` takes the place of the tiles, with one `[data-meng-lane="device\|held\|group\|meng"][data-meng-lane-state="<state>"]` each, and `[data-meng-group]` or `[data-meng-group-removed]` is its row below |
| `[data-meng-payer]` | the lookup card, in its shadow root | the one line after Meng changed the payer by itself. Who paid is the second line of the tooltip of `[data-meng-source="ai"]` |
| `[data-meng-fold="quick\|account\|advanced\|help"]`, `[data-meng-zone="video"]`, `[data-meng-page="home\|video"]` | `options.html` | the rows that open in place, one at a time, and `options.html#<name>` (or `#keys`) opens one on load; `#lookup` scrolls to the "Hay chỉnh" switches (`[data-meng-snap]`, `[data-meng-hover-lookup]` (off by default; on, it shows the fold `dot` with `[data-meng-dot="aside\|rest\|size\|fade"]` and `[data-meng-dot-reset]`), `[data-meng-ai-words]`, `[data-meng-video-on]`), always shown. The video row and `#video` open the YouTube page (`[data-meng-video-page]`, `[data-meng-back]`). Open `account` before `[data-meng-sync]` and `[data-meng-sign-out]`, `advanced` before the export and `[data-meng-report]`. Key rows (`[data-meng-key-row]` and its buttons) carry the key's id: the provider name for the first key of a provider, `<provider>-2` and so on after |
| `[data-meng-add-key]`, `[data-meng-pick="google\|anthropic"]`, `[data-meng-key-input]`, `[data-meng-key-save]`, `[data-meng-key-error="empty\|rejected"]`, `[data-meng-key-row="<provider>"][data-meng-bad]` | `options.html` | the key editor inside the status card; saving checks the key with its vendor first. While free lookups are left and no key is saved, `[data-meng-add-key]` sits in the slim `[data-meng-tile="more"]` line instead of a key tile; a first key shows `[data-meng-key-steps="<provider>"]` |
| `[data-meng-export]`, `[data-meng-export-done="<file name>"]`, `[data-meng-export-incomplete]` | `options.html` | "Xuất file", the note naming the downloaded file, and the warning that the file may be missing rows (inside `advanced`) |
| `[data-meng-sign-out-dialog="<n>"]`, `[data-meng-sign-out-keep]`, `[data-meng-sign-out-discard]` | `options.html` | the question sign-out asks when lookups are not sent yet |
| `[data-meng-viewer][data-meng-pages="<n>"][data-meng-fingerprint]`, `[data-meng-pdf-file]`, `[data-meng-pdf-url]`, `[data-meng-pdf-open]`, `[data-meng-pdf-page="<i>"][data-meng-ready] .textLayer span`, `[data-meng-page-input]`, `[data-meng-zoom]`, `[data-meng-find]`, `[data-meng-sidebar]`, `[data-meng-pdf-tabs]` | `viewer.html` | the PDF viewer |
| `[data-meng-probe][data-meng-probe-done]` with `data-meng-probe-first`, `-p50`, `-p99`, `-max`, `-marks` | `probe.html?url=<page>&n=100` | the page_marks probe |

- Extension pages are `chrome-extension://$(cat .claude/skills/verify-meng-web/ext/id.txt)/<page>`. Open them with `ab.sh <session> open …` or `tab new …`; `tab list` and `tab t<n>` switch.
- An element with no box (`meng-root`, the probe root) needs `wait '<selector>' --state attached`; a plain `wait` waits for it to be visible and times out.

The feature recipes are in [features/README.md](features/README.md). Read the index, then the feature file.

## Evidence

- Evidence goes in `$MENG_EVIDENCE`, default `/tmp/meng-evidence/verify-meng-web/`. For a PR run set `MENG_EVIDENCE=/tmp/meng-evidence/<pr>`, for example `/tmp/meng-evidence/pr-38`.
- `bin/shot.sh <session> <name>.png [--full]` saves the screenshot and `<name>.png.console.txt` beside it, with the page URL, the console log, the page errors and every request to the server with its status. A relative name lands in `$MENG_EVIDENCE`. Keep the file even when the console part is empty: an empty log is part of the proof. A refused fetch (a `401`, a `403`) is not a console message here; it shows in the requests part.
- `bin/record.sh <file> <command> [args]` appends a command line, its output and its exit code to a transcript. Use it for every `curl` and every `get` that decides a pass.
- Prove the user path: clicks on the webapp's own controls, the server's real routes and the real cookie. The fakes stand in only where the server already has a boundary (`ProviderAdapter`, `IdentityProvider`).
- Capture the action and the state after it, and the state after a reload when the claim is that something persists. A badge drawn from the change response is not proof of what the server holds.
- Screenshots come from the system Google Chrome. The Chromium bundled with agent-browser 0.43 (Chrome 148) never answers `Page.captureScreenshot` here: `agent-browser screenshot` and a raw CDP call both hang, and the CLI reports "Resource temporarily unavailable (os error 35)". If the system Chrome is missing, fall back to `ab.sh <session> pdf <file>.pdf` and `sips -s format png <file>.pdf --out <file>.png`, and say so in the report.
- Cleanup copies `server.log` to `$MENG_EVIDENCE/server-<port>.log`.

## Cleanup

```sh
.claude/skills/verify-meng-web/bin/cleanup.sh 18787
```

It closes every session listed in the run's `sessions` file, sends SIGTERM to the pid in `server.pid` only, waits up to 10 s, then SIGKILL. It copies the server log into the evidence folder and deletes `/tmp/meng-verify-web/<port>`. It never deletes `$MENG_EVIDENCE`. Run it after every failed attempt too.
Never kill by process name and never run `agent-browser close --all`: other agents on this machine run their own sessions.

## Helpers

| Script | Use |
|---|---|
| `bin/launch.sh <port> [seed args]` | build the webapp, seed the vault, start the server, wait for `/healthz` |
| `bin/open.sh <port> <name>` | open `/` in a fresh browser session, print its name |
| `bin/sign-in.sh <session>` | sign in through the fake Google, land on the word list |
| `bin/doctor.sh <port> [session]` | is this instance ours, serving the webapp, and is the page on its root or the extension worker running |
| `bin/ext-open.sh <port> <name> [path]` | open a fresh profile with the extension loaded, on a fixture page |
| `bun bin/cdp.mjs <cdp port> load <dir>\|targets\|shot <url-part> <file>` | the CDP calls agent-browser has no command for; the port is in `<run>/cdp-<session>` |
| `bin/ab.sh <session> <command> [args]` | agent-browser on that session with the system Chrome |
| `bin/shot.sh <session> <file.png> [--full]` | screenshot plus console log |
| `bin/cookie.sh <session>` | print the session's `__Host-meng` secret |
| `bin/record.sh <file> <command> [args]` | append a command and its output to evidence |
| `bin/cleanup.sh <port>` | close the sessions, stop the server, keep the evidence |

Run them directly or through `perl -e 'alarm N; exec @ARGV'`. That wrapper exits 0 without a word when the script is not executable, so keep the `x` bit.
They need `bun`, `curl`, `jq`, `lsof`, `agent-browser` and Google Chrome at `/Applications/Google Chrome.app` on `PATH` or in `MENG_CHROME`.
