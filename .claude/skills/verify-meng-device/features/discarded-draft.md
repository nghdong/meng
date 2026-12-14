# Discarded draft

The guest discards a lookup while its answer still streams. `Meng.discard` deletes the draft in one transaction. The stream keeps going and ends, and its late result is dropped: `drafts.finish` only completes an `open` draft that still exists, so the draft never comes back. `settled` carries `error=not_found`.

A discard before the draft is on disk wins too. `createMeng` marks the lookup when `Meng.discard` is called. The lookup checks the mark just before `drafts.open` and writes nothing, or just after it and deletes the draft it wrote. Either way it never calls the provider.

## Sub-features

- `discard-streaming`: discard at the first streamed section; afterwards `drafts 0`, `pageMarks … 0 marks`, `history 0 items`.
- `discard-settled-error`: the lookup's `settled` has `error=not_found`.
- `discard-before-open`: a discard right after `lookup` is called, or just before `reads.recall` or `drafts.open`, leaves `drafts 0` and `requests to the provider: 0`.
- `discard-replay`: a lookup of a place already looked up would replay the earlier lookup. Discarded while it runs, it settles with its own id and `error=not_found`, not as the replay, and the earlier lookup keeps its draft.

## How to get to it (user POV)

- Look up a word, and press "discard" in the popup before the answer finishes.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **Discard late.** `bin/drive.sh "$MENG_EVIDENCE/l6-discard-late.txt" discard-late`. Expect `discarded <id> while its lookup streams`, a `settled <same id> … error=not_found`, then `drafts 0`, `pageMarks … 0 marks`, `history 0 items`.
- **Discard before the draft.** `bin/drive.sh "$MENG_EVIDENCE/l6-discard-late.txt" discard-late --discard-at reads.recall`, then the same with `--discard-at start` and `--discard-at drafts.open`. Expect `discarded <id> before main:reads.recall` (or `right after lookup was called`, or `before main:drafts.open`), `settled <same id> … result=none … error=not_found`, `drafts 0`, `pageMarks … 0 marks`, `history 0 items`, `requests to the provider: 0`, `usage rows 0`.
- **Discard a replay.** `bin/drive.sh "$MENG_EVIDENCE/l6-discard-late.txt" discard-replay`. Expect `discarded <second id> right after lookup was called`, `settled <second id> … recalled=none error=not_found`, `ok the discarded second lookup settles as itself with not_found`, then `drafts 1` (the first lookup), `history 1 items`, `requests to the provider: 1`.

## Gotchas

- `discard-late` spaces the provider's chunks by 20 ms so the discard lands mid-stream. With `--delay-ms 0` the discard can land after the stream ends, but the lookup still has its last store steps to run, so `settled` still has `error=not_found` and the drive ends at `drafts 0`. Only a discard called after `settled` gives `error=none`, and by then the lookup was no longer running.
- `usage rows 1` is right for a discard mid-stream: the provider answered and charged the key, so the usage report stays. A discard before the draft has `usage rows 0`, since the provider was never called.
- With `--discard-at drafts.open` the draft is written and then deleted, so `onChange` names the page twice. With `start` or `reads.recall` it names the page never.
- The `settled` item is built in memory from the lookup's result, since the disk has no row for it.
