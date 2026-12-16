# Meng: what is true today (checked against the repo on main, 2026-12-12)

Use this sheet to judge whether a sentence on the landing page is true. Anything not listed here is NOT known to be true.

## Product
- Meng ("My English") is a Chrome extension for Vietnamese readers of English. It is on the Chrome Web Store (approved 2026-12-01). Chrome 120 or newer, desktop only. There is no mobile version, no Firefox or Safari version.
- It is free. There is no paid plan, no ads, no analytics or tracking tools.
- The repo is PRIVATE. Do not say "open source". The server image is public on Docker Hub (docker.io/nghdong/meng-server), so "self-host with one container" is true.

## Lookup
- The reader selects text on any http/https page (drag, or double-click a word). A small red "M" button appears next to the selection. Clicking M (or pressing Alt+M) opens a popup next to the text.
- The popup shows: the word, its phonetic, a quick Vietnamese translation and up to 3 senses from a dictionary (Google Translate, fallback Free Dictionary API). Then the AI answer streams in, in Vietnamese, in sections: "Nghĩa" (meaning in this exact sentence), "Từ gốc" (dictionary form), "Giải thích" (why it means that here, 1 or 2 sentences), "Dịch câu" (translation of the whole sentence).
- Selecting a sentence or a passage (up to 3000 characters) gives a Vietnamese translation ("Bản dịch"), streamed.
- Popup buttons: "Chi tiết" (opens the side panel), "Tra lại" (look up again), "Bỏ" (discard this lookup).
- The AI answer is always Vietnamese. The interface (buttons, labels) can be Vietnamese or English.
- Every lookup is saved automatically, with its sentence. No "save" button.
- When the reader comes back to a page, the place they looked up has a faint underline, which turns wavy red under the pointer. Hovering the underline shows the saved answer. Underlines and hover work offline. Only the looked-up place is underlined, not every occurrence of the word; the side panel lists the other occurrences and can jump to them.
- On pages that changed, Meng finds the place again; when unsure it does not underline.
- Side panel (Alt+M with no selection, or "Chi tiết"): lists the lookups on the open page, jump to each, discard a lookup, turn underlines off for this page or for every page of this host, open the PDF viewer, open Options.
- Word statuses (learning/known/skipped) are HIDDEN in the UI now. Do not mention them.

## PDF
- Meng has its own PDF viewer, named Meng PDF (pdf.js). Open a PDF that is open in another tab, a URL, a local file, or drop a file.
- Lookups and underlines work in it on every page.
- Viewer tools: page thumbnails, outline, zoom, rotate, find in file, highlight in 4 colours (yellow, green, blue, pink), notes on highlights, a notes list in the sidebar, split view (two panes on the same file, resizable).
- Highlights and notes are saved on that computer only (not synced).

## Free quota and own keys
- Free lookups on Meng's quota: a guest (not signed in) gets 30 lookups in total (lifetime trial). A signed-in user (Google sign-in) gets 1000 a day. There is also a shared monthly cap for the whole project (100000 units); when it is reached the free quota pauses, own keys still work.
- One word lookup = 1 unit. One passage translation = 3 units. A lookup on your own key = 0 units. A dictionary-only lookup (AI off) = 0 units.
- Free-quota lookups go: extension -> Meng server -> Anthropic (Claude). Meng's maker pays for them out of pocket.
- Own key (BYOK): the user pastes an Anthropic key and/or a Google Gemini key in Options. Keys are stored in the browser on that device only. Lookups go straight from the browser to Anthropic or Google, not through Meng's server.
- With two keys the user picks which to try first; when the first key fails Meng tries the other in the same lookup. When every key fails the popup offers "Sửa key" and "Dùng quota Meng".
- Google has a free tier for Gemini API keys (rate limited). With a free Gemini key, Google may use the looked-up content to improve its products. Anthropic keys are pay-as-you-go.
- "Giải thích từ bằng AI" switch: off = word lookups use the dictionary only (phonetic + Vietnamese meaning). Passages still use AI.
- Other options: interface language (Vietnamese/English), "select part of a word looks up the whole word", backend URL for a self-hosted server, sign in/out, sync, export.

## Account, data, webapp
- No account needed: a guest can look up, save, underline, hover, use the side panel, discard, and export a file. Guest lookups live on the device only; the server stores no looked-up text for a guest (only a random guest id and a usage counter).
- Sign in with Google: adds sync between devices, the webapp, grouping by dictionary form, import of a file. Lookups made before signing in are attached to the account.
- Webapp ("kho từ") at meng-app.nguyenhuydong.com, signed-in only: list of looked-up words (search, sort by most recent / most looked up / alphabetical), a page per word with the forms seen and every lookup with its sentence, a history of lookups with a discard button, sign-in sessions (revoke), data page (export file, import file, delete account).
- Export: one NDJSON file, from the extension Options (works offline) or from the webapp. The file can be imported into Meng on any server.
- Delete account: the vault, sessions and account are deleted. The server keeps only a hash of the Google identity and a count of deletions, so the free quota cannot be reset.
- Self-host: one Docker container, then set its address in Options.
- Privacy: nothing is sent unless the reader looks something up (matching underlines happens on the device). A lookup sends the selected text, its sentence and paragraph, the page title and URL.
- No lookups in the webapp, no review schedule or flashcards, no mobile app, no history screen inside the extension. Do not claim these.

## Links
- Chrome Web Store: https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh
- Webapp: https://meng-app.nguyenhuydong.com/
- Privacy policy: https://meng-app.nguyenhuydong.com/privacy.html
