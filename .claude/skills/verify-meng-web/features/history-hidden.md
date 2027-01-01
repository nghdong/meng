# History, erasing a lookup, and old hidden lookups

The history screen lists every live lookup, newest first, 50 at a time, passages included. Each row has "Bỏ", which asks first and erases the lookup for good. Nothing hides a lookup any more. Lookups an older version hid stay out unless "Hiện mục đã ẩn" is on; then they show with an "Đã ẩn" badge and a "Hiện lại" button. The switch shows only while the account still holds a hidden lookup.

## Sub-features

- `history-page` shows 50 `[data-meng-lookup]` rows, newest first.
- `history-erase` erases a row with "Bỏ": the question opens under the bin with focus on Huỷ (Enter keeps the row), a click on its "Bỏ" erases, and the row leaves the list, which stays where it was scrolled.
- `history-erase-cancel` keeps the row when the confirmation is cancelled (Escape).
- `history-hidden-switch` shows the switch only for an account with a hidden lookup (the default seed has some).
- `history-hidden-on` adds hidden rows when the switch is on.
- `history-unhide` brings a hidden row back with "Hiện lại".

## How to get to it (user POV)

- Click "Lịch sử" in the header.

## Driving it with agent-browser

Preconditions:

- A signed-in session `$S`. The default seed hides about 3% of lookups, unevenly: the newest 50 hold none and the newest 200 hold two.

- **Open.** `$B/ab.sh $S click '[data-meng-nav="history"]'`, `wait '[data-meng-screen="history"] [data-meng-lookup]'`. `get attr '[data-meng-hidden-switch]' aria-checked` prints `false`, and `get count '[data-meng-hidden="true"]'` prints `0`.
- **Erase one.** `ID=$($B/ab.sh $S get attr '[data-meng-lookup]' data-meng-lookup)`, `click "[data-meng-lookup-toggle=\"$ID\"]"` to open the row, `click "[data-meng-erase=\"$ID\"]"`, `wait "[data-meng-erase-dialog=\"$ID\"]"`, `click "[data-meng-erase-dialog=\"$ID\"] [data-slot=confirm-yes]"`, wait 1500 ms. `get count "[data-meng-lookup=\"$ID\"]"` prints `0`.
- **Switch on.** `$B/ab.sh $S click '[data-meng-hidden-switch]'`, wait 1500 ms. `aria-checked` prints `true`, and `get count '[data-meng-hidden="true"]'` is at least `1` once the list is scrolled to the seed's hidden rows.
- **Evidence.** `$B/shot.sh $S history-erase.png` with the confirmation open.

## Gotchas

- An erased row never comes back, on any device. Use a fresh seed (`bun run dev --fresh`) afterwards if a lane needs it.
- Each switch flip reads the list again from the start, one `read` request.
- The row ids are UUIDv7, so the newest row has the greatest id.
