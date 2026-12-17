# Extension lookup and underline

A person selects a word on a web page, presses the M button (or Alt+M), and a popup shows the dictionary entry, then the AI explanation as it streams. The page underlines that place only, and Meng does not look for the word's other places. A word looked up in several places is one card in the side panel, which says how many times and steps between those places. The underline comes back after a reload, read from the device alone, and it stays whatever the word's status, also after the status changes on the server and the extension pulls.

## Sub-features

- `ext-lookup` from a selection: the bubble `meng-root[data-meng-bubble="shown"]`, then the popup `data-meng-state` going `loading` to `settled`.
- `ext-underline-reload`: after `reload`, the popup host shows `data-meng-marks` and `data-meng-underlined` again with no lookup. A guest lookup is a draft and draws dotted; a saved one draws the style's line.
- `ext-word-twice-panel`: hovering the same word in another sentence shows nothing, and Meng does not look for it there. Look the word up in a second sentence: the side panel still has one row for it (`[data-meng-word]` with `data-meng-lookups` `2`), its head says `[data-meng-times="2"]` ("2 lần"), and the open row has `[data-meng-find-bar]` with `data-meng-find-position` `1/2`; the arrows go to the other looked-up place and the row shows that lookup (`data-meng-shown`).
- `ext-underline-late`: on a page whose text arrives after it opened, the underline comes back without a lookup, a click or a reload.
- `ext-underline-changed`: on `changed.html`, a page whose text differs between visits, a small edit near a looked-up place keeps its underline, and a place whose text is gone is not drawn anywhere else: the side panel lists it under "no longer found on the page".
- `ext-sign-in` from Options through `chrome.identity.launchWebAuthFlow` and the fake Google. Sign-in runs the first sync before it resolves, so `[data-meng-replica="complete"]` already shows when the session turns `active`.
- `ext-redraw-after-pull`: the word is set `known` on the server (no screen sets it now), the extension syncs and redraws, and the place stays underlined.

## How to get to it (user POV)

- Open any http(s) page, select a word, click M. Sign in from the extension's Options page.

## Driving it with agent-browser

Preconditions:

- `E=$($B/ext-open.sh <port> a)` and `$B/doctor.sh <port> $E` prints `doctor: ok … worker=…`. `ID=$(cat .claude/skills/verify-meng-web/ext/id.txt)`.

- **Look up.** `$B/ab.sh $E dblclick '#word'`, `wait 'meng-root[data-meng-bubble="shown"]' --state attached`, `click 'meng-root[data-meng-root="bubble"]'`, `wait 'meng-root[data-meng-state="settled"]' --state attached`. `get attr 'meng-root[data-meng-root="popup"]' data-meng-underlined` prints `1` on `story.html` and `data-meng-marks` prints `2` (the place, and the other "resilient", found but not drawn). `$B/shot.sh $E <name>.png`.
- **Another sentence.** Click an empty spot to clear the popup, then `mouse move` onto the second "resilient" (its box from a `Range` in `eval`) and move again by a few pixels: `data-meng-popup` stays `closed`. Look that one up too (select it, then the bubble): `data-meng-underlined` prints `2`, and the side panel lists one "resilient" row with `data-meng-times` `2`.
- **Reload.** `$B/ab.sh $E reload`, `wait 'meng-root[data-meng-underlined="1"]' --state attached`, then the screenshot. The underline comes from `pageMarks`, which reads only the device store. The fixture page itself comes from the lane server, so the server cannot be down for this reload.
- **Late text.** Open `$BASE/fixtures/late.html` (its text arrives 3 s after load), look up `#word` as above, then `reload`. Until the text arrives there is no `meng-root` at all (it attaches with the first place found); `wait 'meng-root[data-meng-underlined="1"]' --state attached` returns about 3.5 s after the load. `late.html?tick` also changes text ten times a second, forever: the underline appears about 3 s after the text, and it must stay.
- **Changed page.** Open `$BASE/fixtures/changed.html`, look up `#word`, then `drag '#from' '#to'`, wait for the bubble and click it for a passage lookup: `data-meng-marks` prints `2`. `open "$BASE/fixtures/changed.html#tweaked"` then `reload`: still `2`. `open …#rewritten` then `reload`: the passage's place is gone and is not drawn anywhere else. To see the side panel, click that underline with `mouse move <x> <y>`, `mouse down`, `mouse up`, click "Chi tiết" the same way, then `bun $B/cdp.mjs <cdp port> shot panel.html <out.png>` (the port is in `<run>/cdp-<session>`); the passage is under the fold "Không còn thấy trên trang" (`[data-meng-fold="missing"]`, closed until clicked). A tab of `panel.html` opened with `tab new` follows the active tab, so it shows its own tab, and a screenshot of a hidden tab hangs.
- **Sign in.** `$B/ab.sh $E tab new chrome-extension://$ID/options.html`, `wait '[data-meng-session="none"]'`, `click '[data-meng-sign-in]'`, `wait '[data-meng-session="active"]'`, `click '[data-meng-fold="account"]'`, `click '[data-meng-sync]'`, `wait '[data-meng-replica="complete"]'`. The replica reads `complete` before the sync click too, so this wait does not prove that click pulled anything.
- **Lemma.** The fake provider answers every word with the lemma `run`, so the looked-up word is the lemma `run` on the server.
- **Set known.** No screen changes a status, so send the change from a webapp session of the same account (the fake Google signs in `tester` when there is no hint): `W=$($B/open.sh <port> web)`, `$B/sign-in.sh $W`, then `$B/ab.sh $W eval "fetch('/v1/changes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({changes:[{id:'0190a0b0-0000-7abc-9000-'+String(Date.now()).slice(-12),at:Date.now(),kind:'word.status',lemma:'run',status:'known'}]})}).then(r=>r.text())"` answers `applied`. A change id must be a UUIDv7; this one comes from the clock so a rerun is a new change.
- **Next pull.** Back on the extension session, `tab t2` (Options, the account row still open), `click '[data-meng-sync]'`, `tab t1`, wait 2000 ms. `data-meng-underlined` and `data-meng-marks` still print `1`: a `known` word is underlined like any other.

## Gotchas

- `meng-root` has no box. A plain `wait` on it waits for visibility and times out after 25 s; use `--state attached`.
- Pressing Alt+M right after `dblclick` can beat the content script's selection handler, which runs on a zero-delay timer after `mouseup`. Wait for the bubble first, or click it.
- The popup lives in a closed shadow root. Read state from the host's `data-meng-*` attributes and prove what it shows with a screenshot.
- `page_marks` starts a background sync only when the last pull is older than 30 s. Click "Đồng bộ" in Options for a pull now.
