# Chrome Web Store submission

What the Chrome Web Store dashboard asks for, with the answers for this build. The Vietnamese listing text lives outside the repo, because it is product copy that the store holds.

## Build the upload

The usual way is the **Release extension** workflow in the Actions tab of GitHub (`.github/workflows/release-extension.yml`). Choose patch, minor or major, or type a version. It runs check and test, computes the version from the `ext-v*` tags, builds `--store` with that version, uploads the zip to the store, tags `ext-v<version>` and attaches the zip to a GitHub release. The upload stays a draft: open the dashboard, look at it and submit it for review. Setting the repository variable `CWS_AUTO_SUBMIT` to `true` makes the workflow submit it too. The store takes no new upload while an earlier version is still in review: wait for that review, or cancel it in the dashboard, before you run the workflow. Once it is submitted, the store watch workflow (`.github/workflows/store-watch.yml`) follows the review and writes the outcome on the first line of the release, see [After the store approves](../../deploy/gcp/README.md#after-the-store-approves).

Server first: run "Release server" and let it deploy before this one when this build calls a route or sends a field that is new, because the older server refuses what it does not know. Nothing checks this for you.

`manifest.json` is not edited for a release. Its `version` is a floor: the version already in the store when the tags began (0.2.0), and the release goes above both it and the last tag. By hand:

```bash
bun apps/extension/build.ts --store --version 0.2.1
cd apps/extension/dist-store && zip -r ../meng-store.zip . && cd -
```

`--store` builds with no `key` field, because the store refuses a manifest with one and assigns its own id. Do not load `dist-store` unpacked: Chrome then derives the id from the folder path, and the server refuses to sign it in (the extension then says "this server does not accept the copy of Meng you are using", with its id). To use the extension unpacked, build with no flag and load `dist`. The store refuses a version it has already seen.

A PR that changes the extension's permissions, host permissions, content scripts or default backend fails CI unless it also changes `apps/web/public/privacy.html` and this file (`bun tools/release.ts privacy`).

## Order of steps

1. Upload the zip as a new item and save it as a draft. The dashboard now shows the store id.
2. Add that id to `MENG_EXTENSION_IDS` in `deploy/gcp/compose.yaml`, next to the unpacked id (comma separated), and redeploy. Without it, Google sign-in from the store build fails, and the reviewer sees a broken sign-in.
3. Fill in the tabs below and submit for review. A content script on every site means an in-depth review, which can take from a few days to a few weeks.

## Store listing

- Category: Education. Language: Vietnamese.
- Icon: `assets/brand/app-icon/icon-128.png`, drawn from `packages/ui/src/assets/logos/app-icon.svg` (128 and 48) and `app-icon-small.svg` (32 and 16).
- Screenshots: 1 to 5, 1280x800 or 640x400, of the real extension: the lookup popup on an English article, the underline and its hover card, the side panel, the PDF viewer, and the options page in both languages. Since 0.2.0 they are framed in the Landing look of Meng 2 (cream, ink borders, hard shadows, Dela Gothic One titles).
- Small promo tile: 440x280.
- Homepage: https://meng.nguyenhuydong.com. Support: https://meng.nguyenhuydong.com/support (`apps/landing/support.html`).

## Privacy tab

**Single purpose.** Meng lets the user look up English words and passages on web pages and PDFs, shows the Vietnamese meaning, and saves the lookups so the user can review them and see saved words underlined on later pages.

**Permission justifications.**

| Permission | Justification |
|---|---|
| storage | Saves the user's settings and the session secret. |
| unlimitedStorage | Keeps the user's saved lookups in IndexedDB on the device, which is the only copy for a user who does not sign in. The browser must not evict it when disk space runs low. |
| sidePanel | Shows the full answer and the list of saved words in the side panel. |
| identity | Signs the user in with Google through chrome.identity.launchWebAuthFlow, to sync saved words between devices. |
| activeTab | When the user points at an image and presses the Alt+M shortcut, or picks "Read the text in this image" on an image's menu, Meng captures the visible part of that tab once (chrome.tabs.captureVisibleTab) and reads the text of that image on the device, so the user can look up words in images like page text. The capture never leaves the device and is dropped once read. |
| contextMenus | The "Read the text in this image" item on an image's right-click menu. |
| offscreen | A hidden document that runs the bundled Tesseract text reader (WebAssembly in a worker) on the captured picture, since a service worker cannot run that worker. |
| system.display | Opens the quick lookup window (the user's keyboard shortcut) where the user last put it. Meng uses only the sizes and places of the screens, and the signal that they changed: to tell one screen layout from another (a laptop alone, or with an external screen, each has its own place and size), and to check that at least half of the window would still be on a screen, else it opens over Chrome. The layout, the place and the size are stored on the device only; nothing about the screens is synced or sent anywhere. |
| scripting | After an update, Chrome leaves the old content scripts in the tabs that are already open, cut off from the extension, so looking a word up there fails until the user reloads. On install and on update Meng runs its own packaged content scripts (the same files, on the same pages, as in the manifest) in those tabs once, so it goes on working with no reload. No other code is run and nothing is read or sent by it. |
| alarms | Wakes the service worker to send queued changes to the server and pull updates, since a Manifest V3 service worker cannot keep timers. |
| Host permissions api.anthropic.com and generativelanguage.googleapis.com | Users who bring their own Anthropic or Google Gemini API key call the AI directly from the extension. |
| Host permissions translate.googleapis.com, clients5.google.com and api.dictionaryapi.dev | Fetch the quick Vietnamese translation of the selected word from Google Translate, with a second Google endpoint as the first fallback and the English definition from Free Dictionary API as the last. |
| Host permission meng-app.nguyenhuydong.com | The Meng server: AI lookups on the free quota, sign-in, and sync. |
| Host permissions for all http, https and file pages | The same pages the content script already runs on, needed by `chrome.scripting` to put a new version of that script into the tabs that are open when Meng is installed or updated. They also cover a self-hosted Meng server, whose address the user sets in Options. Meng makes no request to a page because of them, and still takes a picture of a tab only on the user's press (`activeTab`). |
| Content script on all http and https pages | The user can look up a word on any page they read, by double-clicking or selecting it. The script also underlines words the user saved. It sends nothing unless the user looks something up. It also runs in the frames of those pages, including `about:blank` and srcdoc frames that a matching page creates (`match_origin_as_fallback`, no new permission), so a word in an embedded article, a mail body or an editor can be looked up; a frame takes no text until the user selects some in it. In the page and its frames, the script also checks on the device which fields hold a password, to keep out of them; nothing of that check is saved or sent. |
| Content scripts on www.youtube.com (`youtube.js`, and `youtube-page.js` in the page's main world) | Meng subtitles: while the video's own captions are on (its CC button or the C key), Meng shows them as whole sentences the user can pause on and look words up in. Meng never turns captions on; while they are off it reads nothing of the video. The M button in the player opens Meng's settings panel (`video-panel.js`, loaded on first use). `youtube-page.js` runs in the main world because only there can a script ask the YouTube player which caption tracks the video has; it answers that one question with the list of tracks and does nothing else. The captions and the Vietnamese (the video's own Vietnamese captions, or YouTube's translation) are fetched from www.youtube.com by the page itself (same origin, no host permission) and joined into sentences on the device. Meng sends them nowhere by itself. Two things the user starts send a sentence: the AI button at the end of the Vietnamese line (`video-ai.js`, loaded when that line first shows) sends the sentence on screen, a few sentences around it and the video's title to the AI for a better translation, the way a lookup goes, without the video's address; and "Báo phụ đề sai" (report wrong subtitles) in the panel shows, then sends on the user's click, a report with the video's address and time and the sentence on screen in English and Vietnamese. Both scripts ship in the package. |
| Optional permission clipboardRead | Requested at run time only when the user turns on "Paste what I copied by itself" in Options. The quick lookup window (opened by its keyboard shortcut) then reads the clipboard once, at the moment the shortcut is pressed, so the copied word or sentence is looked up without a paste. Text that reads like a password, code or a link is neither shown nor sent. Without the permission the user pastes by hand. |

**The one box for host permissions.** The dashboard has one field for all of them, of about 1,000 characters:

```
Content script on all http/https/file pages (and their frames): the user looks up words on any page they read, by selecting them, and sees saved words underlined. It sends nothing unless the user looks something up. It checks on the device which fields hold a password, to keep out of them; nothing of that is saved or sent. Host access to the same pages: after an install or update, chrome.scripting puts the same packaged script into tabs already open, so no reload is needed; also a self-hosted Meng server the user sets. www.youtube.com: while the video's captions are on, Meng shows them as whole sentences; they stay on the device, except a sentence the user has AI translate or reports. youtube-page.js runs in the main world only to ask the player for its caption tracks. meng-app.nguyenhuydong.com: Meng server. api.anthropic.com, generativelanguage.googleapis.com: users' own AI keys. translate.googleapis.com, clients5.google.com, api.dictionaryapi.dev: translation, dictionary.
```

**Remote code.** No. Every script ships in the package, the build fails on a remote script (`refuseRemoteCode`), and the extension pages run under `script-src 'self' 'wasm-unsafe-eval'`. `'wasm-unsafe-eval'` lets the offscreen document compile the bundled Tesseract WebAssembly file (`ocr/tesseract-core-simd-lstm.wasm`); the English model ships too (`ocr/eng.traineddata.gz`), and the build rewrites Tesseract's default CDN addresses to the package's own `ocr/` folder and replaces the worker's two unused fallbacks that would build a function from text (`new Function`) with `globalThis` (`localOcr`), so no shipped file evaluates a string. `layers.js` is a web-accessible file of the package, at a per-session address (`use_dynamic_url`), that the content script loads with `import()` the first time the user reads an image. `video-panel.js` is the same on `https://www.youtube.com/*` only: the subtitle script loads it the first time the user opens Meng's settings on a video or moves the subtitle, or when it tells the user that a video has no English captions. `video-ai.js` is loaded there too, the first time the Vietnamese line under the subtitles shows.

**Data usage.** Tick these:

- Personally identifiable information: the email address, after Google sign-in.
- Authentication information: the Google sign-in token exchange and the session secret.
- Website content: the selected text, its sentence and paragraph, and the page title.
- Web history: the URL of the page where a lookup happened, saved with the lookup.

Reading text in images captures the visible tab only when the user asks (Alt+M or the image menu), reads it on the device and drops it: it is not collected. The text read in images where the user looked something up, with which parts of the image are light or dark, stays in `chrome.storage.local`, never sent, erased with the last lookup made in that image, after 90 days unused, past 200 pages, and at sign-out. A lookup in that text sends what any lookup sends, never the picture.

The PDF viewer's highlights, notes, reading position and list of recent files (file names, the URLs of web files, the handles of local files) stay on the device and are never sent, so they are not collected data. Opening a recent web file again opens its URL in a background tab, which needs no extra permission.

The "Report a problem or share an idea" page (`report.html`) sends a report to the Meng server only when the user clicks Send, after showing every line it sends. Its data falls under the boxes above: the reply email (personally identifiable information), the spot around the last lookup and the page host or URL, both off by default (website content, web history). Screenshots are files the user picks; the report page never captures a tab. The message is written to the developer, not between people, so it is not personal communications. Reports are kept 90 days.

Meng subtitles on YouTube read the captions of the video the user is watching, and only while the user has the video's captions on. The captions stay on the device, with two exceptions the user starts. The AI button at the end of the Vietnamese line sends the sentence on screen, up to three sentences before it and two after it and the video's title, never its address, to be translated by the AI: website content like a lookup. The Meng server saves none of it but the count of lookups used; the translation is kept in `chrome.storage.local` (the last 1,000 sentences), never synced, and erased at sign-out. A report of wrong subtitles, which the user writes and sends from the panel, carries the video's address, the time, the sentence on screen in English and Vietnamese, the tracks used and Meng's version, all shown before the user clicks Send, like any report below. A word the user looks up in the subtitles is website content like any other lookup (the word, its sentence, the video's title), and the video's address, cut down to `https://www.youtube.com/watch?v=<id>`, is web history like the URL of any page with a lookup. No permission is added: the scripts are content scripts on `https://www.youtube.com/*`, which the content script on all sites already covers.

The quick lookup window (`quick.html`) looks up text the user pastes or types, or, with the optional `clipboardRead` permission, the text on the clipboard when its shortcut is pressed. That text is website content like any other lookup; it is saved under one page with no URL, so it adds nothing to web history. The place and size the user gives the window are kept on the device, by screen layout, and never synced or exported; Options › Quick lookup › "Open over Chrome again" forgets them. The shortcut is a global command (`Ctrl+Shift+1`, `Command+Shift+1` on a Mac), which needs no permission; the user changes or removes it on `chrome://extensions/shortcuts`.

Leave the others unticked (health, financial, personal communications, location, user activity). Certify all three statements: no sale to third parties, no use unrelated to the single purpose, no use for credit decisions.

**Privacy policy URL.** https://meng-app.nguyenhuydong.com/privacy.html, served from `apps/web/public/privacy.html`.

## Distribution

Public, all regions, free.
