# Meng

[docs/design.md](docs/design.md) is the system design. It holds the scope (section 0), the three rules (section 1), the packages, the data model and the invariants.
The endpoints are in `docs/design/api.md`, the flows in `docs/design/flows.md`, the reasons in `docs/design/decisions.md`, and the list of tests in `docs/design/tests.md`.
The signatures of the ports are real `.ts` files in each package, and design.md has a table that points to them. Read the relevant part before you change anything.
That design is the scope of v1. Section 0 lists what v1 does not build, among them review scheduling, MCP and the core running in the extension. Do not build them unless asked.
For UI (`@meng/ui`, shadcn on Base UI), read [AGENTS.md](AGENTS.md) before you write a component.

## Commands

```bash
bun install
bun run check            # eslint (with import boundaries) · root tsc · typecheck of each package · self-test of the checkers · docs match the code
bun run test             # bun test on packages/*/test, apps/*/test and tests
```

Everything in the repo is English: code, identifiers, comments, docs, commit messages and the instructions of the prompt. A comment that says what the code does is deleted, not translated.
What the user sees may be Vietnamese. The interface comes in two languages, English and Vietnamese, chosen by the user: every string of the webapp and the extension lives in the catalog `MESSAGES` of `@meng/ui/i18n`, under the same key in both languages. Do not write a user-facing string inline in a component; add a key to both languages instead.
Meng serves Vietnamese readers, so the AI answer is always Vietnamese, whatever the interface language. `buildPrompt` asks for a Vietnamese answer under the Vietnamese labels of `packages/prompt/src/labels.ts`, which `parseAnswer` reads back. Vietnamese text asked in English (`sayOf`) gets its English, with everything about that English in Vietnamese. Do not tie the prompt to the interface language. Test data may be Vietnamese.
## Verify with the dev user

`bun run dev` starts a local Meng at `http://localhost:8787/` with a dev user, so a change can be checked by hand without a real Google account or a paid AI call.

- It builds the webapp and the extension, seeds the vault of `tester@example.test` and 24 reports for the admin page once into `.dev/data` (`--fresh` seeds again), and runs `tests/server/serve.ts` with the fake Google and the fake AI provider.
- Sign in by clicking "Sign in with Google" (the fake Google asks nothing), or open `/oauth/authorize?client=web&login_hint=tester` directly. Any other `login_hint=<name>` signs in as `<name>@example.test` with an empty vault.
- `tester@example.test` is the admin of the dev server (`MENG_ADMIN_EMAILS`), so `http://localhost:8787/#/admin` shows the admin page. Any other account gets `not_found` there.
- For curl, `.claude/skills/verify-meng-server/bin/sign-in.sh 8787 tester` prints an access token.
- The extension is built into `.dev/ext` against this server. Load it unpacked; its pinned id is allowed to sign in.
- AI answers come from the fake provider by default and cost nothing. Pass `--anthropic` with a real `ANTHROPIC_API_KEY` only when the change touches the prompt or how answers are read, and ask the user for the key.
- `bun run dev --worst` is the same server with the worst case a screen must hold: a vault of 52,000 lookups, one word looked up 50,000 times, 500 lookups on `/fixtures/worst.html`, 600 reports as long as they can be, and a fake AI and fake dictionaries that answer long, with markdown and a word that cannot break. It keeps its own vault in `.dev/data-worst`. Check a change to a list, a card or a row against it.
- The dev server refuses to start with `NODE_ENV=production` or a `MENG_PUBLIC_URL` that is not localhost. The fakes live in `tests/`, which the Docker image never copies.
- For screenshots and recorded proof, the skills `verify-meng-web`, `verify-meng-server` and `verify-meng-device` drive the same server.
- To drive the dev server with agent-browser, use the helpers of `verify-meng-web` (`bin/ab.sh`, `bin/shot.sh`). Its `bin/ext-open.sh 8787 <name>` loads the dev extension once `/tmp/meng-verify-web/8787/ext` links to `.dev/ext` and `/tmp/meng-verify-web/8787/sessions` exists. The cloud container has agent-browser and Chromium.

Run `bun run check` and `bun run test` before you report done. Both must pass with no warnings.
A package's unit tests live in `packages/<package>/test/` and import only what that package may import. A test that needs both stores or the whole server lives in `tests/` at the root.
In `bun run check`, `tools/check-docs.ts` fails when a document names, in backticks, a name that is not in the code. When you rename a type or a function, fix the docs in the same change.
`tools/check-tools.ts` runs before it and plants each kind of fault that the checkers promise to catch. When you change `tools/boundaries.ts` or `tools/check-docs.ts`, add a probe for your change there.

## Measure performance

`bun tests/perf/run.ts` opens real pages with the extension loaded in Chrome (the lane server, the fake AI) and measures page load, underlines, the M dot, the cards, the side panel, Meng PDF, pages full of frames, a YouTube watch page with Meng's subtitles, memory, bundle sizes and the first sync. `--ref ext-v<x.y.z>` measures a release instead of this tree, and `bun tests/perf/compare.ts` puts two runs side by side. Read [tests/perf/README.md](tests/perf/README.md) first.
A change to the content script, the marks or a page of the extension should not make a metric worse or push one over its budget. Run it before and after such a change, on an idle machine.

## Constraints and proposals

In the design, a line marked "Constraint" is a hard rule. Do not deviate from it.
A line marked "Proposal" may be kept, changed or replaced, with the reason recorded in `docs/design/decisions.md`.

## Three rules (design.md section 1)

1. Application code talks only to `Meng` or `MengLibrary` (client), or to `Vault`, `runLookup` and `translateSentence` (server).
   Server routes also read through `Store.read` and `pullPage`.
   Five groups of routes write directly with one `Store.write`, because they do not touch the vault: accounts and sessions (`Tx.accounts`), the held key routes (`Tx.held`), the group routes (`Tx.groups`), `POST /v1/usage` (`recordGuestUsage`), and the report routes (`fileReport`, `withdrawReport`). Outside the routes, `serve` writes the active people counts the same way (`App.flushActivity`).
   Every write rule of the vault runs on the server, inside `Store.write`. The function passed to `Store.write` is synchronous code. It has no `await` and returns no Promise.
   The device keeps the replica, the drafts and the change queue through `DeviceStore`. Each method of `DeviceStore` is one IndexedDB transaction, and the check "is the device session still this account" runs inside that transaction, not at the caller.
   No file outside `store-sqlite` writes SQL. No file outside `store-idb` opens IndexedDB.
   No file outside `@meng/wire` knows the shape of the JSON on the wire.
   No route or read method returns a list without a cap. Every list comes in pages of at most `BATCH.page` rows.
2. Add a fact that can change (word status, hidden, and so on) as a new branch of
   `ChangeBody` in `@meng/domain`. Let the compiler lead you to the two other places
   (`reduceChange`, the codec of `@meng/wire`). Keep both an exhaustive `switch`.
   Do not add a `default` branch or a type cast to get around the exhaustiveness error.
   For a list of type `Open` (payer sources, error codes, word statuses, and so on), the code that READS it must work with an unknown value.
   A new entity type (`Entity.type`) must open a new family (`EntityFamily`), because an old client compares only the fingerprints of the families it knows.
3. Add a table, column or index on the server as a new element at the end of `MIGRATIONS` in `store-sqlite`.
   Never edit a released migration. On the device, `store-idb` only adds object stores and indexes.
   Never delete a synced entity. Leave a tombstone. The device sends back every row the server lacks, so a row that disappears without a trace comes back.
   On the device, only `session.endSignOut` deletes the replica. The one exception is a replica left on a device with no session. It belongs to no account and no read sees it, so the next `session.signIn` deletes it in the same transaction that sets the session. An expired session, a divergence from the server and a row the server refused are never reasons to delete, because the replica may be the only copy left.
   After a restore, the device sends no change to bring the server back to the copy the device held before. The one exception is `lookup.erase`.

`tools/boundaries.ts` enforces the import boundaries. A lint error names the rule that failed.
