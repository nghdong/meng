# Export and import files

The webapp's "Dữ liệu" screen (`#/data`) downloads the whole vault as one NDJSON file, imports such a file back in batches, and deletes the account after a confirm step. The extension's Options page exports everything on the device (saved lookups, drafts, entries only on the device) through the background alone, so it works with the server down. When the replica has not been pulled in full, the file's header says `complete: false` and Options says the file may be missing rows.

## Sub-features

- `web-export` downloads `meng-export-<yyyy-mm-dd>.ndjson`: line 1 is the `ExportHeader` (`format`, `exportedAt`, `complete`), each later line one `ImportEntity` (`type` `lookup`, `word`, `dictionary` or `ignore`). `[data-meng-export-done]` names the file.
- `web-delete-account` posts `POST /v1/me/delete` after "Xoá vĩnh viễn" and lands on sign-in. The old cookie then answers `401` on `GET /v1/me`.
- `web-sign-in-again` signs the same Google identity in again onto a new, empty vault.
- `web-import` reads the chosen file and shows `[data-meng-import-result]` with `data-meng-sent`, `data-meng-added`, `data-meng-rejected`.
- `web-round-trip`: after export, delete, sign in again and import, the word list matches the one before.
- `ext-export-drafts`: a guest export holds the draft of a lookup and the dictionary entry the device fetched for it.
- `ext-export-incomplete`: an export while the first pull runs has `complete: false` and shows `[data-meng-export-incomplete]`.
- `ext-export-offline`: with the server stopped, the export still downloads.

## How to get to it (user POV)

- Webapp: click "Dữ liệu" in the header. "Xuất file" downloads; the file field under "Nhập file" imports on choosing; "Xoá tài khoản" asks, then "Xoá vĩnh viễn" deletes.
- Extension: open the Options page and click "Xuất file".

## Driving it with agent-browser

Preconditions:

- `B=.claude/skills/verify-meng-web/bin`, `BASE=http://localhost:<port>`, `ID=$(cat .claude/skills/verify-meng-web/ext/id.txt)`, `MENG_EVIDENCE` set, e.g. `/tmp/meng-evidence/export-import`.
- `words() { curl -s "$BASE/v1/words?sort=alpha&limit=500" -H "cookie: __Host-meng=$1" | jq -c '[.next, (.items[] | [.word.lemma, .word.status, .lookups, .spots])]'; }` prints one page of the word list without `rev`, which import reassigns. The default seed has 300 lemmas, so one page holds them all and `.next` is `null`.

Webapp round trip, on a default launch (`$B/launch.sh <port>`):

- **Before.** `S=$($B/open.sh <port> a)`, `$B/sign-in.sh $S`, `C1=$($B/cookie.sh $S)`, `words $C1 >"$MENG_EVIDENCE/words-before.json"`. `$B/ab.sh $S click '[data-meng-sort-option="alpha"]'`, wait 1000 ms, record `get attr '[data-meng-word]' data-meng-word`.
- **Export.** `$B/ab.sh $S click '[data-meng-account]'`, `click '[data-meng-account-menu] [data-meng-nav="data"]'`, `wait '[data-meng-screen="data"]'`, `$B/ab.sh $S download '[data-meng-export]' "$MENG_EVIDENCE/web-export.ndjson"`, `wait '[data-meng-export-done]'`. Record `head -1 "$MENG_EVIDENCE/web-export.ndjson" | jq -c .`: `format` is `1`, `complete` is `true`. Record `tail -n +2 "$MENG_EVIDENCE/web-export.ndjson" | jq -r .type | sort | uniq -c`: four types, and a `lookup` count a little under `lookups` in the run folder's `seed.json`, because about 1% of the seed's lookups are erased and a tombstone is not exported.
- **Delete.** `$B/ab.sh $S click '[data-meng-delete-account]'`, `wait '[data-meng-delete-confirm]'`, `$B/shot.sh $S data-delete-confirm.png`, `click '[data-meng-delete-confirm]'`, `wait '[data-meng-screen="sign-in"]'`. Record `curl -s -w '\n%{http_code}\n' $BASE/v1/me -H "cookie: __Host-meng=$C1"`: `401`.
- **Sign in again.** `$B/sign-in.sh $S`, `C2=$($B/cookie.sh $S)`. `C2` differs from `C1`, and `words $C2` prints `[null]`: the new vault is empty.
- **Import.** `$B/ab.sh $S open "$BASE/#/data"`, `wait '[data-meng-screen="data"]'`, `$B/ab.sh $S upload '[data-meng-import-file]' "$MENG_EVIDENCE/web-export.ndjson"`, `wait '[data-meng-import-result]'`. Record `get attr '[data-meng-import-result]' data-meng-sent` (the line count minus 1), `data-meng-rejected` (`0`) and `data-meng-added`. `$B/shot.sh $S data-import.png`.
- **Matches.** `words $C2 >"$MENG_EVIDENCE/words-after.json"`, then `$B/record.sh "$MENG_EVIDENCE/round-trip.txt" diff "$MENG_EVIDENCE/words-before.json" "$MENG_EVIDENCE/words-after.json"` exits 0. In the browser, `click '[data-meng-nav="words"]'`, `wait '[data-meng-sort]'`, `click '[data-meng-sort-option="alpha"]'`, wait 1000 ms: the first `[data-meng-word]` is the one recorded before. `$B/shot.sh $S data-words-after.png`.

Extension export with drafts and local entries, guest, on a default launch:

- **Draft.** `E=$($B/ext-open.sh <port> a)`, then the lookup steps of [extension-underline.md](./extension-underline.md) on `story.html` up to `data-meng-state="settled"`. Do not sign in: the lookup stays a draft.
- **Export.** `$B/ab.sh $E tab new chrome-extension://$ID/options.html`, `wait '[data-meng-options]'`, `$B/ab.sh $E download '[data-meng-export]' "$MENG_EVIDENCE/ext-export.ndjson"`, `wait '[data-meng-export-done]'`, `$B/shot.sh $E l3-extension.png`.
- **Both.** Record `tail -n +2 "$MENG_EVIDENCE/ext-export.ndjson" | jq -c 'select(.type == "lookup") | [.value.text, .value.lemma]'`: one line, `["resilient",null]`: a draft is exported with the lemma `null`. Record `tail -n +2 … | jq -c 'select(.type == "dictionary") | .value.wordKey'`: the entry the fake dictionary gave for the word.

Extension export before the first pull, on a heavy launch (`$B/launch.sh <port> --lookups 52000 --lemmas 300`):

- **Pull running.** `E=$($B/ext-open.sh <port> a)`, `tab new chrome-extension://$ID/options.html`, `wait '[data-meng-session="none"]'`, `click '[data-meng-sign-in]'`. `account.signIn` resolves only after its first sync, so the export below runs while that pull is still writing pages.
- **Export.** About 4 s after the sign-in click (`sleep 4`: right at the click the replica is still empty and the file holds only the header), `$B/ab.sh $E download '[data-meng-export]' "$MENG_EVIDENCE/ext-incomplete.ndjson"`, after `click '[data-meng-fold="advanced"]'`; then `wait '[data-meng-export-incomplete]'` and `$B/shot.sh $E l4-incomplete.png --full` (the note sits below the fold). Record `head -1 "$MENG_EVIDENCE/ext-incomplete.ndjson" | jq .complete`: `false`. Gate on that header and the note only. The file can already hold every row: on 24/11/2026 the exports at 2 s and 4 s each took about 11 s and held all 51,973 lookups, the same as the complete file.
- **After.** `wait '[data-meng-session="active"]'`, `click '[data-meng-fold="account"]'`, `click '[data-meng-sync]'`, `wait '[data-meng-replica="complete"]'`, `click '[data-meng-fold="advanced"]'`, export again to `ext-complete.ndjson`: `complete` is `true` and `[data-meng-export-incomplete]` is gone (`get count` prints `0`).

Extension export with the server down, on a default launch:

- **Signed in and pulled.** `E=$($B/ext-open.sh <port> a)`, Options as above, `click '[data-meng-sign-in]'`, `wait '[data-meng-session="active"]'`, `click '[data-meng-fold="account"]'`, `click '[data-meng-sync]'`, `wait '[data-meng-replica="complete"]'`, `click '[data-meng-fold="advanced"]'`.
- **Stop the server.** `kill -TERM $(cat /tmp/meng-verify-web/<port>/server.pid)`, then record `curl -s -o /dev/null -w '%{http_code}\n' $BASE/healthz`: `000`.
- **Export.** `$B/ab.sh $E download '[data-meng-export]' "$MENG_EVIDENCE/ext-offline.ndjson"`, `wait '[data-meng-export-done]'`, `$B/shot.sh $E l8-offline.png`. Record the header (`complete` `true`) and `tail -n +2 … | jq -r .type | sort | uniq -c`: the same `lookup` count as a webapp export of the same seed, a little under `lookups` in `seed.json`.

## Gotchas

- `download` clicks the button and waits for the browser's download event. The file is built only after every `exportPage` answers, so a big vault takes a few seconds before the download starts.
- The import field imports as soon as a file is chosen. `upload` sets the file, which fires `change`; there is no second button.
- Each import batch is one `write` (60 a minute per account), and a batch holds at most 200 entities. An import costs the file's line count minus 1, divided by 200 and rounded up, in writes; the delete is one more.
- `added` counts what the merge inserted. A file's `word` line whose lemma an earlier `lookup` line already created may not count as added, so gate on `rejected` and on the word list, not on `added` equal to `sent`.
- The delete does not clear the `__Host-meng` cookie. A reload right after it sends the dead secret, and the sign-in screen may show an error note. Sign in from the screen the delete landed on.
- Options reads `pending` only when it loads or after one of its own actions, so `data-meng-replica` can be stale. The export's `complete` comes from the pages themselves, not from that attribute.
- The incomplete lane races the first pull. If its header prints `true`, the pull finished before the click: report the precondition as failed with the seed used, and rerun with a bigger `--lookups`. Never report it as verified from the complete file.
- After the server stops, `doctor.sh` fails and fixture pages no longer load, but Options and the export still work. After `kill -TERM` the lane server logs `meng stopped`, and within 3 s its process is gone and both ports, `<port>` and the fake dictionary's `<port>+1`, are free. `cleanup.sh` then finds no process to stop.
