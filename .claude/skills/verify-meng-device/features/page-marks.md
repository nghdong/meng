# pageMarks

The content script asks `Meng.pageMarks(page)` for what to underline. It reads the device store in one transaction and returns one mark per place on that page, built from the guest's drafts, with no network call. The marks are capped at the 500 newest places, and `ignoredBy` at 500 rules (law 1): on a page with more than 500 places, the oldest are not underlined. Each lookup that writes a draft of the page fires `onChange` with that page's `PageKey`, so the content script knows to redraw.

## Sub-features

- `marks-two`: two lookups on one page give two marks, each with its own meaning.
- `marks-notice`: `onChange` names the page key after each draft write.
- `marks-dump`: `--dump` shows the two drafts, the two `local` dictionary rows, two usage rows and `keysVersion`.

## How to get to it (user POV)

- Look up two words on one page, then reload it: both stay underlined.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Two marks.** `bin/drive.sh "$MENG_EVIDENCE/l7-marks.txt" marks --dump`. Expect `pageMarks https://example.com/story 2 marks` listing `"ran"` and `"walked"` with `pending=true` and their own meanings, and `onChange 6 notices: https://example.com/story | all | https://example.com/story | https://example.com/story | all | https://example.com/story`: for each lookup `drafts.open` names the page, the dictionary entry's `local.put` sends `all`, and `drafts.finish` names the page again, ending `(page key https://example.com/story)`.

## Gotchas

- Marks from drafts have `pending=true`, and `lemma` and `status` null.
- The page key drops the fragment and tracking parameters: `https://example.com/story?utm_source=x#top` gives the same key.
- 500 drafts on one page is the perf budget case (p99 under 50 ms). drive.ts does not seed that many; `bun tests/device/perf.ts` does, and prints `PASS` or `FAIL` for createMeng, lookup and pageMarks against their budgets. Record it with `bin/record.sh`.
