# page_marks probe

The plan's budget for `page_marks` is p99 50 ms on a page with 500 lookups, measured in the browser. `probe.html`, only in the lane build, sends the same `page_marks` request a content script sends, `n` times in a row, and writes the round-trip times on its root.

## Sub-features

- `probe-page-marks`: the first round trip (`data-meng-probe-first`), p50, p99 and max of `n` round trips, and how many marks the last one returned.

## How to get to it (user POV)

- Not a user feature. It measures what a person waits for each time a page opens.

## Driving it with agent-browser

Preconditions:

- A launch with `--lookups 2000 --lemmas 300 --page http://localhost:<port>/fixtures/probe --on-page 500`.
- An extension session `$E`, signed in and synced (extension-underline.md, "Sign in"), so the replica holds the 500 lookups.

- **Run.** `$B/ab.sh $E open "chrome-extension://$ID/probe.html?url=http%3A%2F%2Flocalhost%3A<port>%2Ffixtures%2Fprobe&n=100"`, `wait '[data-meng-probe-done]' --state attached`, `get text '[data-meng-probe]'`. Record the line, and the screenshot.
- **Budget.** Pass when `data-meng-probe-first` is at most 50. The background keeps a read of a page's marks for 3 s (`sharedMarks`), so only the first call reads the store, and p50 and p99 show the shared path.

## Gotchas

- `data-meng-probe-marks` is under 500: hidden and erased seed lookups do not draw, and `bestPerPlace` keeps one mark per place.
- The time is the message round trip plus the store read. It does not include drawing on a page.
- The first request of a run also starts a background sync when the last pull is older than 30 s. It shares the worker with the probe, so sync first.
