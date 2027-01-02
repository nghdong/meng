# PDF viewer

The viewer is an extension page built on pdf.js's `PDFViewer`. A person opens a PDF from disk (picked or dropped), picks one of the PDFs open in other tabs, or pastes the URL of one; the pages near the view render as a canvas under pdf.js's text layer, and the text layer is the second `Surface`. The tools sit in a dock at the bottom centre (`[data-meng-dock]`, `open` or `mini`): sidebar, page number, find (Ctrl+F), the view menu named by the zoom level and the file menu. Scrolling down more than 100px collapses it to a page-number pill (`[data-meng-dock-mini]`), scrolling up brings it back. Meng reads the text of every page ahead, so a lookup on a page that is not rendered is still underlined (counted in `data-meng-underlined`) and the side panel can go to it. A lookup there works as on a web page, and the underline returns when the same file opens again, because the page key is the file's fingerprint.

## Sub-features

- `pdf-open-tab`: the empty screen and the dock's file menu (`[data-meng-open-menu]`) list the PDFs open in other tabs (`[data-meng-pdf-tabs] button`); the section is hidden when there are none.
- `pdf-tools`: `[data-meng-page-input]` (type a number, Enter), `[data-meng-zoom]` opens the view menu (its attribute holds the current value: `auto`, `page-fit`, `page-width` or a scale such as `1.5`) with `[data-meng-zoom-input]` (type a percent, Enter), the fits (`[data-meng-seg="page-fit"]`), `[data-meng-rotate]` and `[data-meng-split-switch]`. Ctrl+F turns the dock into `[data-meng-find]` with its count in `[data-meng-find-count]`. `[data-meng-sidebar-toggle]` opens `[data-meng-sidebar]` (closed by default) on the outline, or on the thumbnails (`[data-meng-thumb="<n>"]`) when the file has none.
- `pdf-far-page`: look up on page 250 of a long file, open the file again in a new tab: once `[data-meng-progress]` is gone, `meng-root[data-meng-underlined]` counts the page-250 lookup while only the first pages are rendered.
- `pdf-notes`: select text inside one page with the mouse, and only the M dot shows (`meng-root[data-meng-root="bubble"]`; `[data-meng-rest-dot]` for a number). Move the mouse onto it: `[data-meng-note-toolbar="selection"]` holds `[data-meng-note-lookup]`, `[data-meng-note-add]` and one `[data-meng-note-color]`. A click on the color highlights and the bar becomes `[data-meng-note-toolbar="highlight"]`, with the other colors and the bin. A mouse that let the selection go on the dot must leave it once first, and the first three selections of a profile open the bar by themselves (`pdfBar` in `chrome.storage.local`). Alt+H and Alt+N do it from the keyboard. A highlight is a `CSS.highlights` entry `meng-note-<color>`; one with a note gets a `[data-meng-note-bubble]` button at its end. `[data-meng-note-editor]` edits the color and the note (`textarea`), `[data-meng-note-delete]` removes it. The sidebar tab `[data-meng-notes-tab]` lists `[data-meng-note]` items. Open the same file in a new tab: they come back (stored in `chrome.storage.local` under `pdfNotes:<fingerprint>`).
- `pdf-split`: the switch "Split view" of the view menu (`[data-meng-split-switch]`) adds `[data-meng-pane="1"]` next to `[data-meng-pane="0"]`; click or scroll inside a pane to make it active (`[data-meng-pane-active]` marks its head), then the page input, zoom and find act on it. Scope text selectors by pane, such as `[data-meng-pane="1"] [data-meng-pdf-page="39"] .textLayer span`. `[data-meng-divider]` resizes (`[data-meng-split]` holds the ratio), `[data-meng-close-pane]` closes the second pane. The file opens again with the same split and pages.
- `pdf-open-file` with the file input, `pdf-open-url` with the URL field: the viewer takes the bytes from the content script of the tab showing that URL, and asks for no permission. With no such tab it shows `[data-meng-error]`.
- `pdf-lookup` on the text layer, with the same bubble and popup hooks as a web page.
- `pdf-reopen`: the same file opened again, by either path, draws its underlines from `pageMarks`.

## How to get to it (user POV)

- Side panel, the "Đọc PDF" button beside ⋯ (`[data-meng-open-reader="empty"]`; the first three times the panel opens a hint hangs under it, `[data-meng-pdf-hint]`), or `chrome-extension://<id>/viewer.html`. On a tab where Chrome's viewer shows a PDF the button turns red, "Mở file này", `[data-meng-open-reader="file"]`: it opens `viewer.html?file=<url>`, which reads that file from the tab.

## Driving it with agent-browser

Preconditions:

- A fresh extension session `$E` with no other lookups: `E=$($B/ext-open.sh <port> pdf)`, and `ID` as in extension-underline.md. The fake provider answers every word with the lemma `run`, so on a profile that already looked up "resilient" the reopen underlines 3 places, and after the webapp set `run` to `known` it underlines none. The fixture is `.claude/skills/verify-meng-web/fixtures/tidal.pdf`, served at `$BASE/fixtures/tidal.pdf`.

- **Open from disk.** `$B/ab.sh $E open chrome-extension://$ID/viewer.html`, `upload '[data-meng-pdf-file]' "$PWD/.claude/skills/verify-meng-web/fixtures/tidal.pdf"`, `wait '[data-meng-viewer][data-meng-pages="1"]'`. `get attr '[data-meng-viewer]' data-meng-fingerprint` prints the fingerprint.
- **Look up.** `dblclick '.textLayer span:nth-of-type(3)'` selects "harvest", then the bubble and popup steps of extension-underline.md.
- **No tab.** `open chrome-extension://$ID/viewer.html`, `click '[data-meng-pdf-paste]'`, `fill '[data-meng-pdf-url]' "$BASE/fixtures/tidal.pdf"`, `click '[data-meng-pdf-open]'`, `wait '[data-meng-error]'`. `get text '[data-meng-error]'` asks the person to open the URL in a tab first.
- **Reopen by URL.** `tab new "$BASE/fixtures/tidal.pdf"` (Chrome's own PDF viewer), `wait 2000`, `tab t1`, `click '[data-meng-pdf-open]'`, `wait 'meng-root[data-meng-underlined="1"]' --state attached`. The fingerprint matches the one from disk. Screenshot.

## Gotchas

- The server serves `.pdf` as `application/pdf`, so the tab shows Chrome's PDF viewer and Meng's content script runs in its top frame. Served as `application/octet-stream`, the tab downloads the file instead and the URL path has no tab to read from.
- `.textLayer span:nth-of-type(n)` is the n-th line of the fixture. A double-click lands in the middle of the line's box.
- Only the pages near the view have a `.textLayer`. To look up on page n, type n into `[data-meng-page-input]` and wait for `[data-meng-pdf-page="<n-1>"][data-meng-ready] .textLayer span`.
- The file input `[data-meng-pdf-file]` is hidden (the button "Open a file" clicks it); `upload` still works on it.
- The dock collapses after 3 seconds and on scroll: to click one of its buttons, click `[data-meng-dock-mini]` first, or press Tab.
