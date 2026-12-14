# Guest BYOK lookup

A guest who set their own Anthropic key looks up a word. `Meng.lookup` streams a `dictionary` event, the answer's sections, then `settled` with a `ready` draft whose `result` is `explained` and whose receipt says `payer: byok`. Nothing goes to the Meng server. The only request leaves for the provider and carries the key the device holds. With `reportUsage` on, one usage report waits in the `usage` store for `sync` to send.

## Sub-features

- `byok-answer`: the draft ends `ready` with `result=explained` and the answer of its own word.
- `byok-no-meng`: zero requests to the Meng origin, one to the provider, carrying the device key.
- `byok-usage`: `usage rows 1` with `--report-usage on`, `0` with `off`.
- `byok-replay`: the same place looked up again comes back as `recalled=replay` with no new draft and no second provider call.
- `byok-ai-off`: with `aiForWords` off a word lookup finishes `result=none aiError=none`, and the `dictionary` event still comes.

## How to get to it (user POV)

- Options page: pick "my own key", paste an Anthropic key, stay signed out. Then select a word on any page.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Answer.** `bin/drive.sh "$MENG_EVIDENCE/byok.txt" byok-guest`. Expect `settled … draft=ready result=explained answer="nghĩa của ran"` and the same draft under `drafts 1` after the reopen.
- **What leaves.** `bin/drive.sh "$MENG_EVIDENCE/l8-no-content.txt" byok-guest --report-usage off --requests`. Expect exactly one `request POST http://127.0.0.1:<provider port>/v1/messages x-api-key=the device key`, `requests to meng: attempted=0 completed=0`, `requests elsewhere: 0`, `usage rows 0`.
- **Replay.** `bin/drive.sh "$MENG_EVIDENCE/l9-recall.txt" recall`. Expect the second `settled` to carry the first id with `recalled=replay`, both `ok` lines, and `drafts 1`.
- **AI off.** `bin/drive.sh "$MENG_EVIDENCE/l10-ai-off.txt" byok-guest --ai-for-words off`. Expect `event dictionary entry="dịch ran"`, `settled … result=none answer=none aiError=none`, `requests to the provider: 0`.

## Gotchas

- `result` is read from the item: no answer is `none`, an answer with a receipt is `explained`, an answer without one is `reused`.
- `usage rows` counts the queue on the device only. `sync` sends it ([guest-usage.md](./guest-usage.md)).
- `onChange` also fires `all` for the dictionary entry written to `local`; that is not the page notice.
- A BYOK lookup with a signed-in session is flow B: see [byok-signed-in.md](./byok-signed-in.md).
