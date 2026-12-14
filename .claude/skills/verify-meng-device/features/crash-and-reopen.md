# Crash after explain, and the reopen

The browser kills the service worker in the middle of a lookup. Whatever the last committed step wrote is what the next start finds: right after the open draft, an `open` draft with its capture; right after the ready draft, the `ready` draft with its answer (Test 13).

## Sub-features

- `crash-explain-done`: killed right after `drafts.finish`, the step that follows the provider's last event; the reopened store holds `draft=ready result=explained` with the answer.
- `crash-open`: killed right after `drafts.open`; the reopened store holds `draft=open result=none` with the capture, and the provider was never called.
- `crash-any`: any step name from SKILL.md works, for example `ai.send` or `local.put`.

## How to get to it (user POV)

- Look up a word and close the browser at the moment the answer finishes, or before it starts.

## Driving it with drive.ts

Preconditions:

- Doctor ok.

- **After explain.** `bin/drive.sh "$MENG_EVIDENCE/l4-crash.txt" byok-guest --crash-after explain-done`. Expect `crashed after main:drafts.finish`, no `settled` line, then `drafts 1` with `draft=ready result=explained answer="nghĩa của ran"` and `usage rows 0`.
- **After open.** `bin/drive.sh "$MENG_EVIDENCE/l5-open-draft.txt" byok-guest --crash-after drafts.open`. Expect `crashed after main:drafts.open`, `drafts 1` with `draft=open result=none`, `pageMarks … 1 marks` with `meaning=none`, and `requests to the provider: 0`.

## Gotchas

- A crash between the provider's last event (`ai.next`) and `drafts.finish` leaves an `open` draft. That window is one transaction long. The sweep turns an `open` draft older than 15 minutes into `ready` with `interrupted` at the next store open or `sync` (`drafts.sweep`); drive it with `--sweep-after` ([quota-guest.md](./quota-guest.md), lane 6). The reopen here uses `openIdbStore` directly, so no sweep runs.
- The dictionary branch runs beside the main branch, so `dictionary calls` and the `local` rows after a crash depend on timing. The explorer covers the orders up to each scenario's preemption bound.
- The crash keeps the old connection from writing again: drive.ts closes it before it reopens.
