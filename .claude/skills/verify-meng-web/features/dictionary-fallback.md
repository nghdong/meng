# Dictionary fallback

The extension asks the dictionary sources in the order of `RemoteConfig.dictionary` and skips disabled ones. When one is blocked, as Google blocks the unofficial endpoints, the next one answers and the popup still shows an entry.

## Sub-features

- `dict-order`: `google_gtx`, then `google_dict`, then `free_dictionary`, as the bundled config and `GET /v1/config` order them.
- `dict-fallback`: a source answering 429 hands over to the next.

## How to get to it (user POV)

- Any lookup of a word whose entry is not on the device yet.

## Driving it with agent-browser

Preconditions:

- An extension session `$E` on `story.html`. The fake sources listen on `http://localhost:<port+1>`; each request logs `dictionary <source> <word> <status>` in `<run>/server.log`.

- **Block.** `$B/record.sh "$MENG_EVIDENCE/<name>.txt" curl -s -X POST http://localhost:<port+1>/block/google_gtx` prints `{"blocked":["google_gtx"]}`.
- **Look up a word not seen before.** `dblclick '#other'` ("shrugged"), then the bubble and popup steps. Under the headword `shrugged`, the popup's translation line reads `shrugged (google_dict)`. No hook names the source, so the screenshot is the proof.
- **Log.** `grep '^dictionary' <run>/server.log` shows `dictionary block google_gtx`, then `google_gtx shrugged 429`, then `google_dict shrugged 200`. Record it.

## Gotchas

- A word whose entry is already on the device does not call any source. Use a word this profile has not looked up.
- The fake's translation names the source that answered, so the screenshot alone shows which one it was.
