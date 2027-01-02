# Chrome Web Store submission

[The boxes](#the-boxes) gives what every box of the dashboard must say, tab by tab, as plain text to copy. [Notes for developers](#notes-for-developers) says how to build and submit, and why the answers are what they are.

This file is the record of those boxes, and its git history says what changed and when. To change a box, change it here first, in the PR that makes it necessary, then paste it into the dashboard before submitting. A box changed by hand in the dashboard is copied back here. Between a merge and the next submission, this file can be ahead of the dashboard.

# The boxes

## Store listing

### Title and summary

Read from the package (`name` in `manifest.json`, `description` in `_locales`), not typed in the dashboard. The summary holds at most 132 characters.

| | Vietnamese (default) | English |
|---|---|---|
| Title | Meng | Meng |
| Summary | Tra từ và đoạn văn tiếng Anh ngay trên trang, rồi giữ lại để học. | Look up English words and passages right on the page, then keep them to study. |

### Description, Vietnamese

At most 16,000 characters. The dashboard has one description for each language of `_locales`: pick the language at the top of the tab first.

```text
Meng giúp bạn đọc và xem tiếng Anh mà không phải rời trang.

• Bôi đen hoặc nhấp đúp một từ, bấm chấm đỏ nhỏ hiện bên cạnh là thấy nghĩa tiếng Việt ngay tại chỗ. Tra được cả trong khung nhúng, ô nhập (thân thư, trình soạn thảo), hộp thoại và menu của trang.
• AI giải thích theo đúng câu bạn đang đọc: nghĩa gọn, lời giải thích và bản dịch cả câu. Biểu tượng nhỏ cho biết nghĩa đến từ từ điển hay từ AI.
• Mới: xem YouTube với phụ đề của Meng. Bật phụ đề của video (nút CC hoặc phím C) là Meng hiện trọn câu tiếng Anh, tiếng Việt hiện khi bạn dừng. Bấm một từ là thấy nghĩa. Nút M trong trình phát mở bảng chỉnh ngay trên video: cỡ chữ, tiếng Việt, rê chuột thì dừng, những từ đã tra trong video, báo phụ đề sai (chỉ gửi khi bạn bấm Gửi). Phụ đề kéo sang chỗ khác được.
• Mới: tra chữ trong ảnh. Trỏ vào ảnh rồi bấm Alt+M (⌥M trên Mac), hoặc chuột phải chọn "Đọc chữ trong ảnh này". Meng đọc xong thì nhấp đúp vào chữ trong ảnh để tra như chữ thường. Đọc được ảnh chia nhiều cột, ảnh phóng to và cả chữ trên khung hình video. Meng đọc chữ ngay trên máy bạn, ảnh không gửi đi đâu.
• Mới: tra nhanh ở bất cứ đâu. Bấm Ctrl+Shift+1 (⌘⇧1 trên Mac), gõ hoặc dán từ là xong. Thanh bên cũng có ô tra.
• Mới: hợp với nền tối. Trang hay máy bạn để nền tối thì thẻ tra, thanh bên và trang tuỳ chọn cũng tối theo.
• Đọc PDF bằng Meng PDF: mở file trên máy hay trên web, tra từ, tô màu, ghi chú, rồi lưu thẳng vào file PDF.
• Mọi từ đã tra được lưu lại. Quay lại trang cũ, từ đó có một nét gạch nhạt; rê chuột vào là thấy lại nghĩa. Thanh bên liệt kê mỗi từ một dòng.
• Gặp lỗi hay có ý tưởng? Bấm "Báo lỗi hoặc góp ý" ngay trong Meng.

Dùng ngay không cần tài khoản: từ đã tra nằm trên máy bạn. Đăng nhập bằng Google nếu muốn đồng bộ giữa các máy và xem kho từ trên web. Mỗi ngày có lượt tra AI miễn phí, hoặc bạn có thể dùng AI riêng của mình (Gemini hoặc Claude, lưu tối đa 5 key). Giao diện tiếng Việt hoặc tiếng Anh.

Meng không có quảng cáo, không theo dõi, không bán dữ liệu. Chính sách quyền riêng tư: https://meng-app.nguyenhuydong.com/privacy.html
```

### Description, English

```text
Meng helps you read and watch English without leaving the page. Meanings and explanations are in Vietnamese.

• Select or double-click a word, then press the small red dot next to it, and its Vietnamese meaning shows right there. It also works in embedded frames, text fields (the body of an email, an editor) and dialogs.
• The AI explains the word in the very sentence you are reading: a short meaning, an explanation and a translation of the whole sentence. A small icon tells you whether the meaning comes from the dictionary or from the AI.
• New: watch YouTube with Meng's subtitles. Turn on the video's captions (the CC button or the C key) and Meng shows whole English sentences, and the Vietnamese appears when you pause. Click a word to see its meaning. The M button in the player opens the settings right on the video: text size, Vietnamese, pause on hover, the words you looked up in the video, and a report for a wrong subtitle (sent only when you click Send). You can drag the subtitles somewhere else.
• New: look up the text in images. Point at an image and press Alt+M (⌥M on a Mac), or right-click it and choose "Read the text in this image". Once Meng has read it, double-click a word in the image to look it up like any other text. It reads images with several columns, zoomed images and the text in a video frame. Meng reads the text on your own device, and the image is never sent anywhere.
• New: quick lookup from anywhere. Press Ctrl+Shift+1 (⌘⇧1 on a Mac), then type or paste a word. The side panel has a lookup box too.
• New: dark mode. When the page or your computer is dark, the lookup card, the side panel and the options page turn dark too.
• Read PDFs with Meng PDF: open a file from your computer or the web, look words up, highlight, take notes, then save your highlights and notes right into the PDF file.
• Every word you look up is kept. Come back to the page and it has a faint underline; hover over it to see the meaning again. The side panel gives each word one row.
• Found a problem or have an idea? Choose "Report a problem or share an idea" right inside Meng.

No account needed: the words you look up stay on your device. Sign in with Google if you want to sync between devices and see your words on the web. You get some free AI lookups to try, and more every day once you sign in. Or use your own AI (Gemini or Claude, up to 5 keys). The interface is in Vietnamese or English.

Meng has no ads, does not track you and does not sell data. Privacy policy: https://meng-app.nguyenhuydong.com/privacy.html
```

### Category and language

| Box | Value |
|---|---|
| Category | Education |
| Language | Vietnamese |

### Images

The same for both languages. The files are kept outside the repo.

| Box | Value |
|---|---|
| Store icon | `icon-128.png`, 128x128 |
| Screenshot 1 | `1-tra-tu.png`: the lookup card on a light page and on a dark page |
| Screenshot 2 | `2-youtube.png`: Meng's subtitles on YouTube, the lookup card and the M panel |
| Screenshot 3 | `3-chu-trong-anh.png`: looking up the text in an image |
| Screenshot 4 | `4-tra-nhanh.png`: the quick lookup window and the side panel |
| Screenshot 5 | `5-pdf.png`: Meng PDF with a highlight, a note and the lookup card |
| Global promo video | empty |
| Small promo tile | `promo-440x280.png` |
| Marquee promo tile | `marquee-1400x560.png` |

### Additional fields

| Box | Value |
|---|---|
| Official URL | `https://nguyenhuydong.com` |
| Homepage URL | `https://meng.nguyenhuydong.com` |
| Support URL | `https://meng.nguyenhuydong.com/support` |
| Mature content | off |

## Privacy

Each box of this tab holds at most 1,000 characters.

### Single purpose description

```text
Meng lets the user look up English words and passages on web pages and PDFs, shows the Vietnamese meaning, and saves the lookups so the user can review them and see saved words underlined on later pages.
```

### storage justification

```text
Saves the user's settings and the session secret.
```

### unlimitedStorage justification

```text
Keeps the user's saved lookups in IndexedDB on the device, which is the only copy for a user who does not sign in. The browser must not evict it when disk space runs low.
```

### sidePanel justification

```text
Shows the full answer and the list of saved words in the side panel.
```

### identity justification

```text
Signs the user in with Google through chrome.identity.launchWebAuthFlow, to sync saved words between devices.
```

### alarms justification

```text
Wakes the service worker to send queued changes to the server and pull updates, since a Manifest V3 service worker cannot keep timers.
```

### activeTab justification

```text
When the user points at an image and presses the Alt+M shortcut, or picks "Read the text in this image" on an image's menu, Meng captures the visible part of that tab once (chrome.tabs.captureVisibleTab) and reads the text of that image on the device, so the user can look up words in images like page text. The capture never leaves the device and is dropped once read.
```

### contextMenus justification

```text
The "Read the text in this image" item on an image's right-click menu.
```

### offscreen justification

```text
A hidden document that runs the bundled Tesseract text reader (WebAssembly in a worker) on the captured picture, since a service worker cannot run that worker.
```

### system.display justification

```text
Opens the quick lookup window (the user's keyboard shortcut) where the user last put it. Meng uses only the sizes and places of the screens, and the signal that they changed: to tell one screen layout from another (a laptop alone, or with an external screen, each has its own place and size), and to check that at least half of the window would still be on a screen, else it opens over Chrome. The layout, the place and the size are stored on the device only; nothing about the screens is synced or sent anywhere.
```

### scripting justification

```text
After an update, Chrome leaves the old content scripts in the tabs that are already open, cut off from the extension, so looking a word up there fails until the user reloads. On install and on update Meng runs its own packaged content scripts (the same files, on the same pages, as in the manifest) in those tabs once, so it goes on working with no reload. No other code is run and nothing is read or sent by it.
```

### clipboardRead justification

An optional permission.

```text
Requested at run time only when the user turns on "Paste what I copied by itself" in Options. The quick lookup window (opened by its keyboard shortcut) then reads the clipboard once, at the moment the shortcut is pressed, so the copied word or sentence is looked up without a paste. Text that reads like a password, code or a link is neither shown nor sent. Without the permission the user pastes by hand.
```

### Host permission justification

One box for every host and content script. It states the purpose and the rules, and leaves the details to the privacy policy, so that a small change needs no new paste (Đông, 02/01/2027).

```text
Meng looks up English on whatever page the user reads, so sites cannot be listed in advance. On http, https and file pages and their frames, its packaged scripts see what the user selects, underline the words the user saved, and show text to look up, such as a video's captions. One script runs in YouTube's main world, only to list a video's caption tracks.

Page content leaves the device only when the user asks for something, such as a lookup, a translation or a report, and then only what that needs. Scripts check on the device which fields hold a password; what those hold is never looked up, saved or sent.

The same access puts these scripts into open tabs after an install or update, reads a PDF the user opens in Meng, and reaches a self-hosted Meng server the user sets.

Named hosts: Meng's server (lookups, sign-in, sync); AI providers, called only with the user's own key; translation and dictionary services. The privacy policy lists each one, what it gets and when.
```

Write it again, and paste it, only when a sentence of it stops being true:

- page content leaves the device without the user asking for it, or a password field is treated in another way;
- the access to all pages is used for something the box does not name;
- a named host has a role the box does not name, or gets called without what the box says it needs, such as an AI provider without the user's own key;
- another script runs in a page's main world, or the one on YouTube does more.

Anything else needs no paste: a new feature that the user starts, another provider in a role already named, or a change in what a lookup sends. Those go into the privacy policy and [the table below](#why-each-host-and-content-script).

### Are you using remote code?

Pick **No, I am not using Remote code**.

### Data usage

| Box | Ticked |
|---|---|
| Personally identifiable information | yes |
| Health information | no |
| Financial and payment information | no |
| Authentication information | yes |
| Personal communications | no |
| Location | no |
| Web history | yes |
| User activity | no |
| Website content | yes |

Tick all three statements under it: no sale or transfer to third parties outside the approved use cases, no use unrelated to the single purpose, no use for creditworthiness or lending.

### Privacy policy URL

```text
https://meng-app.nguyenhuydong.com/privacy.html
```

## Distribution

| Box | Value |
|---|---|
| Payments | Free |
| Visibility | Public |
| Distribution | All regions |

## Test instructions

For the reviewers, and optional: Meng needs no account.

| Box | Value |
|---|---|
| Username (at most 100 characters) | empty |
| Password (at most 100 characters) | empty |
| Additional instructions (at most 500 characters) | empty |

If a test account is ever needed, it goes only into the dashboard, never into this file.

# Notes for developers

## Build the upload

The usual way is the **Release extension** workflow in the Actions tab of GitHub (`.github/workflows/release-extension.yml`). Choose patch, minor or major, or type a version. It runs check and test, computes the version from the `ext-v*` tags, builds `--store` with that version, uploads the zip to the store, tags `ext-v<version>` and attaches the zip to a GitHub release. The upload stays a draft. When a box changed, paste it into the dashboard and save it. Then run the **Submit extension** workflow (`.github/workflows/submit-extension.yml`) with the version, which submits that draft for review and uploads nothing, or submit it in the dashboard. Setting the repository variable `CWS_AUTO_SUBMIT` to `true` makes the release workflow submit it at once. The store takes no new upload while an earlier version is still in review: wait for that review, or cancel it in the dashboard, before you run the workflow. Once it is submitted, the store watch workflow (`.github/workflows/store-watch.yml`) follows the review and writes the outcome on the first line of the release, see [After the store approves](../../deploy/gcp/README.md#after-the-store-approves).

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
3. Fill in [the boxes](#the-boxes) and submit for review. A content script on every site means an in-depth review, which can take from a few days to a few weeks.

## Images and links

- Icon: `assets/brand/app-icon/icon-128.png`, drawn from `packages/ui/src/assets/logos/app-icon.svg` (128 and 48) and `app-icon-small.svg` (32 and 16).
- Screenshots are 1280x800 and show the real extension, 1 to 5 of them. Since 0.2.0 they are framed in the Landing look of Meng 2 (cream, ink borders, hard shadows, Dela Gothic One titles).
- The support page is `apps/landing/support.html`, the privacy policy `apps/web/public/privacy.html`.

## Why each host and content script

The host permission box keeps to the purpose and the rules. These are the details.

| Host or script | Why |
|---|---|
| Host permissions api.anthropic.com and generativelanguage.googleapis.com | Users who bring their own Anthropic or Google Gemini API key call the AI directly from the extension. |
| Host permissions translate.googleapis.com, clients5.google.com and api.dictionaryapi.dev | Fetch the quick Vietnamese translation of the selected word from Google Translate, with a second Google endpoint as the first fallback and the English definition from Free Dictionary API as the last. In the quick lookup box, Google also gives the English of Vietnamese text when the user has no lookups left. |
| Host permission meng-app.nguyenhuydong.com | The Meng server: AI lookups on the free quota, sign-in, and sync. |
| Host permissions for all http, https and file pages | The same pages the content script already runs on, needed by `chrome.scripting` to put a new version of that script into the tabs that are open when Meng is installed or updated. They also cover a self-hosted Meng server, whose address the user sets in Options, and a PDF on disk that the user opens in Meng PDF (`file:///*`). Meng makes no request to a website because of them, and still takes a picture of a tab only on the user's press (`activeTab`). |
| Content script on all http and https pages | The user can look up a word on any page they read, by double-clicking or selecting it. The script also underlines words the user saved. It sends nothing unless the user looks something up. It also runs in the frames of those pages, including `about:blank` and srcdoc frames that a matching page creates (`match_origin_as_fallback`, no new permission), so a word in an embedded article, a mail body or an editor can be looked up; a frame takes no text until the user selects some in it. In the page and its frames, the script also checks on the device which fields hold a password, to keep out of them; nothing of that check is saved or sent. When the user opens in Meng PDF a web PDF that a tab shows, the script of that tab reads the file and hands it to Meng PDF on the device. |
| Content scripts on www.youtube.com (`youtube.js`, and `youtube-page.js` in the page's main world) | Meng subtitles: while the video's own captions are on (its CC button or the C key), Meng shows them as whole sentences the user can pause on and look words up in. Meng never turns captions on; while they are off it reads nothing of the video. The M button in the player opens Meng's settings panel (`video-panel.js`, loaded on first use). `youtube-page.js` runs in the main world because only there can a script ask the YouTube player which caption tracks the video has; it answers that one question with the list of tracks and does nothing else. The captions and the Vietnamese (the video's own Vietnamese captions, or YouTube's translation) are fetched from www.youtube.com by the page itself (same origin, no host permission) and joined into sentences on the device. Meng sends them nowhere by itself. Three things the user starts send a sentence: looking a word up sends the word, its sentence, the video's title and its address, like a lookup on any page; the AI button at the end of the Vietnamese line (`video-ai.js`, loaded when that line first shows) sends the sentence on screen, a few sentences around it and the video's title to the AI for a better translation, the way a lookup goes, without the video's address; and "Báo phụ đề sai" (report wrong subtitles) in the panel shows, then sends on the user's click, a report with the video's address and time and the sentence on screen in English and Vietnamese. Both scripts ship in the package. |

## Why no remote code

Every script ships in the package, the build fails on a remote script (`refuseRemoteCode`), and the extension pages run under `script-src 'self' 'wasm-unsafe-eval'`. `'wasm-unsafe-eval'` lets the offscreen document compile the bundled Tesseract WebAssembly file (`ocr/tesseract-core-simd-lstm.wasm`); the English model ships too (`ocr/eng.traineddata.gz`), and the build rewrites Tesseract's default CDN addresses to the package's own `ocr/` folder and replaces the worker's two unused fallbacks that would build a function from text (`new Function`) with `globalThis` (`localOcr`), so no shipped file evaluates a string. `layers.js` is a web-accessible file of the package, at a per-session address (`use_dynamic_url`), that the content script loads with `import()` the first time the user reads an image. `video-panel.js` is the same on `https://www.youtube.com/*` only: the subtitle script loads it the first time the user opens Meng's settings on a video or moves the subtitle, or when it tells the user that a video has no English captions. `video-ai.js` is loaded there too, the first time the Vietnamese line under the subtitles shows.

## Why these data boxes

- Personally identifiable information: the email address, after Google sign-in.
- Authentication information: the Google sign-in token exchange and the session secret.
- Website content: the selected text, its sentence and paragraph, and the page title.
- Web history: the URL of the page where a lookup happened, saved with the lookup.

Reading text in images captures the visible tab only when the user asks (Alt+M or the image menu), reads it on the device and drops it: it is not collected. The text read in images where the user looked something up, with which parts of the image are light or dark, stays in `chrome.storage.local`, never sent, erased with the last lookup made in that image, after 90 days unused, past 200 pages, and at sign-out. A lookup in that text sends what any lookup sends, never the picture.

The PDF viewer's highlights, notes, reading position and list of recent files (file names, the URLs of web files, the handles of local files) stay on the device and are never sent, so they are not collected data. Opening a recent web file again opens its URL in a background tab, which needs no extra permission.

The "Report a problem or share an idea" page (`report.html`) sends a report to the Meng server only when the user clicks Send, after showing every line it sends. Its data falls under the boxes above: the reply email (personally identifiable information), the spot around the last lookup and the page host or URL, both off by default (website content, web history). Screenshots are files the user picks; the report page never captures a tab. The message is written to the developer, not between people, so it is not personal communications. Reports are kept 90 days.

Meng subtitles on YouTube read the captions of the video the user is watching, and only while the user has the video's captions on. The captions stay on the device, with three exceptions the user starts. Looking a word up sends what any lookup sends (below). The AI button at the end of the Vietnamese line sends the sentence on screen, up to three sentences before it and two after it and the video's title, never its address, to be translated by the AI: website content like a lookup. The Meng server saves none of that text, only the record of use a lookup also leaves, under the account or guest id (lookups used, time, who paid, provider, model, token counts, cost); the sentence, its translation and the video's id are kept in `chrome.storage.local` (the last 1,000 sentences), never synced, and erased at sign-out. A report of wrong subtitles, which the user writes and sends from the panel, carries the kind of problem picked, the video's address, the time, the sentence on screen in English and Vietnamese, the tracks used and Meng's version, all shown before the user clicks Send, like any report below. A word the user looks up in the subtitles is website content like any other lookup (the word, its sentence, the video's title), and the video's address, cut down to `https://www.youtube.com/watch?v=<id>`, is web history like the URL of any page with a lookup. No permission is added: the scripts are content scripts on `https://www.youtube.com/*`, which the content script on all sites already covers.

The quick lookup window (`quick.html`) looks up text the user pastes or types, or, with the optional `clipboardRead` permission, the text on the clipboard when its shortcut is pressed. When the text is Vietnamese, the window asks for its English instead, and when no lookups are left, the user's or Meng's, it asks Google's translator, the dictionary source it already uses. That text is website content like any other lookup; it is saved under one page with no URL, so it adds nothing to web history. The place and size the user gives the window are kept on the device, by screen layout, and never synced or exported; Options › Quick lookup › "Open over Chrome again" forgets them. The shortcut is a global command (`Ctrl+Shift+1`, `Command+Shift+1` on a Mac), which needs no permission; the user changes or removes it on `chrome://extensions/shortcuts`.
