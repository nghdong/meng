# Meng webapp verification map

This folder is the maintained source for verifying what a person sees in the Meng webapp and the Meng extension. Read this index, then use the matching feature file as the recipe.

## Baseline preconditions

- A run launched with `bin/launch.sh <port>` on a port no other run owns. Its vault holds the seed of `tests/reads/seed.ts` for the account `tester`.
- A session opened with `bin/open.sh <port> <name>` (webapp) or `bin/ext-open.sh <port> <name>` (extension), and `bin/doctor.sh <port> <session>` prints `doctor: ok`.
- `MENG_EVIDENCE` names the evidence folder. Default `/tmp/meng-evidence/verify-meng-web`.
- Never drive a server or a browser session that this verification run did not start.

## Driving conventions

- `B=.claude/skills/verify-meng-web/bin`, `BASE=http://localhost:<port>`. Every browser action is one `$B/ab.sh <session> …` call on a `data-meng-*` hook from the table in `SKILL.md`, never on coordinates or tab order.
- After a click that changes the screen, `wait` for the hook of the state you expect before reading anything.
- Rate limits are per server process and per clock minute. Each page load costs four `anonymous` requests (`/`, one JS, one CSS, and the browser's `favicon.ico`, which gets the JSON 404; 60 a minute per address). Each list page and each `GET` costs one `read` (120 a minute per account), a `GET` with `search` costs one `search` (20 a minute), and each change, hide, revoke, import batch or account delete costs one `write` (60 a minute). All sessions of `tester` share the account buckets. A `rate_limited` mid-recipe is the bucket, not a bug: wait for the next minute.
- Treat every command as literal.

## Proof and skip reporting

- Save each screenshot with `bin/shot.sh <session> <file>.png`, which also writes the console log beside it.
- Record each deciding `get` or `curl` with `bin/record.sh "$MENG_EVIDENCE/<file>.txt" …`.
- A persistence claim reads the state again after `reload`.
- Report a path you could not reach with the command tried and the precondition that failed. Do not report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on the behavior the person sees. Then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with agent-browser`, `Gotchas`.

## Features

- [Sign-in through the fake Google](./sign-in.md): the sign-in screen, the cookie session, and landing on the word list.
- [Word list](./word-list.md): the paged list of words, with search and sort, and no status.
- [Word detail](./word-status.md): one word's page and its bounded lookups, with no status shown.
- [History and hidden lookups](./history-hidden.md): the lookup history, "Hiện mục đã ẩn", and hiding one lookup.
- [Sessions and revoke](./sessions.md): the session list, revoking another browser's session, signing out, and the `Origin` check on cookie requests.
- [Extension lookup and underline](./extension-underline.md): select a word on a page, look it up, the underline after a reload, the underline on a page whose text arrives late, and the underline that stays when the word's status changes.
- [PDF viewer](./pdf-viewer.md): open a PDF from disk or by URL, look up a word, and the underline when the file opens again.
- [The Meng 2 look](./meng-look.md): the calm popup and M button, the AI wait sparkle, and the extension pages in Allo with no style choice.
- [Dictionary fallback](./dictionary-fallback.md): a blocked dictionary source hands over to the next one.
- [page_marks probe](./page-marks-probe.md): 100 `page_marks` round trips on a page with 500 lookups.
- [Export and import files](./export-import.md): the webapp's data screen (export, delete the account, sign in again, import) and the extension's export from Options, before the first pull and with the server down.
