<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/ui/src/assets/logos/meng-logo-night.svg">
    <img src="packages/ui/src/assets/logos/meng-logo.svg" alt="Meng" width="220">
  </picture>
</p>

<h3 align="center">Bôi đen là hiểu ngay.<br><sub>Select any English. Understand it in Vietnamese, right where you read it.</sub></h3>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh"><img alt="Chrome Web Store" src="https://img.shields.io/badge/Chrome%20Web%20Store-add%20Meng-e5322d?logo=googlechrome&logoColor=white"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/code-MIT-1f1f1f"></a>
  <img alt="Free" src="https://img.shields.io/badge/price-free-f5c518">
  <img alt="Runs on Bun" src="https://img.shields.io/badge/runs%20on-Bun-fbf0df?logo=bun&logoColor=black">
</p>

<p align="center">
  <img src="docs/readme/hero.jpg" alt="Meng explains a highlighted English word in Vietnamese, on the page" width="100%">
</p>

**Meng** (short for *My English*) is a free Chrome extension for Vietnamese readers of English. Select a word or a whole passage on any web page or PDF, and Meng explains it in Vietnamese, in the exact sentence where you met it. Every lookup is kept. The next time you come back to that page, the word is underlined, and hovering it shows what it meant.

No ads. No tracking. No account needed to start.

## Why Meng exists

English opens most of the internet, and most Vietnamese students meet it alone, in an article, a paper or a PDF for class. A dictionary gives ten meanings and leaves you to guess which one this sentence wants. A translator gives you the whole paragraph and teaches you nothing.

Meng sits in between. It tells you what the word means *here*, why, and what the whole sentence says, then quietly keeps it so you meet it again. It is free for everyone, and the AI bill is paid out of pocket by the person who built it, because a student should not need a credit card to read in English.

The bird is **chim Lạc**, the bird that flies around the face of the Đông Sơn bronze drums, redrawn round. It narrates its own story at [meng.nguyenhuydong.com/chim-lac](https://meng.nguyenhuydong.com/chim-lac).

<p align="center"><img src="packages/ui/src/assets/mascot/chim-lac-happy.svg" alt="chim Lạc, Meng's mascot" width="96"></p>

## What it does

<table>
  <tr>
    <td width="50%"><img src="docs/readme/1-tra-tu.jpg" alt="Lookup popup on a news article"><br><b>Look up in place.</b> Double-click a word or drag over a passage, then click Meng's red dot or press Alt+M. The AI answer streams in, in Vietnamese: the meaning in this sentence, the dictionary form, a short why, and the sentence translated.</td>
    <td width="50%"><img src="docs/readme/2-gach-chan.jpg" alt="Looked-up words underlined on a page"><br><b>Meet it again.</b> Come back to a page and the places you looked up are underlined. Hover to see the saved answer, even offline. On pages that changed, Meng finds the place again, and stays quiet when it is not sure.</td>
  </tr>
  <tr>
    <td><img src="docs/readme/3-thanh-ben.jpg" alt="Side panel listing the lookups on the page"><br><b>Review in the side panel.</b> Every lookup on the open page, with its sentence. Jump to each one, drop the ones you do not need, or switch underlines off for a page or a whole site.</td>
    <td><img src="docs/readme/4-pdf.jpg" alt="Lookup inside Meng's PDF viewer"><br><b>Read PDFs too.</b> Meng's own PDF viewer: lookups and underlines on every page, plus highlights in four colours, notes, outline, find, and a split view.</td>
  </tr>
  <tr>
    <td><img src="docs/readme/5-mien-phi.jpg" alt="Options page with the free daily quota"><br><b>Free, in Vietnamese or English.</b> A free daily AI quota on Meng's server, or bring your own Gemini or Claude key, which goes straight from your browser to the provider. The interface is Vietnamese or English; the answers are always Vietnamese.</td>
    <td><b>Your words, your vault.</b> Without an account, everything stays on your device. Sign in with Google to sync devices and browse your word vault on the web app, with every sentence you met each word in. Export it all to one file at any time, and import it into any Meng server.</td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  subgraph Browser
    EXT["Chrome extension<br/>popup · side panel · PDF viewer"]
    IDB[("IndexedDB<br/>replica, drafts, change queue")]
    WEB["Web app<br/>word vault"]
  end
  SRV["Meng server<br/>Bun · Hono · SQLite vault"]
  AI["Claude<br/>(Meng's quota)"]
  BYOK["Your own key<br/>Claude or Gemini"]

  EXT <--> IDB
  EXT -- "lookups, sync" --> SRV
  WEB -- "read, export, import" --> SRV
  SRV --> AI
  EXT -. "BYOK, direct" .-> BYOK
```

- **The server holds the only full vault.** Every write rule runs there, inside one SQLite transaction. The extension keeps a receive-only replica, so underlines and hover work without the network.
- **A guest has no vault.** A guest lookup is a draft on the device; the server builds the prompt and counts usage but stores no text. Signing in attaches the drafts to the account in one transaction.
- **Nothing synced is ever deleted, only tombstoned,** so a device that was offline for a month never brings back what you dropped, and never loses what only it held.

The full design, with its constraints, flows and the reasons behind each choice, is in [docs/design.md](docs/design.md).

## Vibe-coded, but held by rules

Meng was built almost entirely by AI coding agents ([Claude Code](https://claude.com/claude-code)) driven by one person. What keeps it honest is not the vibes but the rails:

- A written design with hard **Constraints** that the code may not break, and **Proposals** whose every change is recorded with its reason.
- Import boundaries enforced by lint: only `store-sqlite` writes SQL, only `store-idb` opens IndexedDB, only `@meng/wire` knows the JSON on the wire.
- A docs checker that fails the build when a document names a function or a type the code no longer has, and a self-test that plants each fault to prove the checkers catch it.
- 900+ tests, plus a local dev server with a fake Google and a fake AI, so every change is checked by hand in a real browser before it merges.

## Run it

You need [Bun](https://bun.sh).

```bash
bun install
bun run dev     # Meng at http://localhost:8787/ with a dev user, a fake Google sign-in and a fake AI
bun run check   # lint, types, import boundaries, docs match the code
bun run test
```

`bun run dev` also builds the extension into `.dev/ext`: load that folder unpacked in Chrome (`chrome://extensions`, Developer mode, Load unpacked) and it talks to your local server.

### Host your own server

The server is one container, published as `docker.io/nghdong/meng-server`. It needs a public URL, a signing key, a Google OAuth client, and the ids of the extensions allowed to sign in (`akgeekfdaeghhjnjcdbfoggoomdbhnkh` is the Chrome Web Store build):

```bash
docker run -d -p 8787:8787 -v meng-data:/data \
  -e MENG_PUBLIC_URL=https://meng.example.com \
  -e MENG_SIGNING_KEY="$(openssl rand -base64 48)" \
  -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... \
  -e MENG_TRUSTED_PROXY_HOPS=1 \
  -e MENG_EXTENSION_IDS=akgeekfdaeghhjnjcdbfoggoomdbhnkh \
  docker.io/nghdong/meng-server
```

Without `ANTHROPIC_API_KEY` the server serves only each reader's own key. With it, also set `MENG_PROJECT_UNITS_PER_MONTH`, the monthly spend cap, which never defaults to unlimited. The other settings and their defaults are in [apps/server/src/config.ts](apps/server/src/config.ts).

Then set the server's address in the extension's Options. The official instance runs on a free-tier Google Cloud VM behind a Cloudflare tunnel; [deploy/gcp/README.md](deploy/gcp/README.md) walks through that setup.

## Contributing

Bug reports and ideas are welcome in [issues](https://github.com/nghdong/meng/issues). Before you change code, read [docs/design.md](docs/design.md), and for UI, [AGENTS.md](AGENTS.md). [CLAUDE.md](CLAUDE.md) holds the working rules that every change, human or agent, follows: run `bun run check` and `bun run test` before you open a pull request.

## License

The source code is under the [MIT License](LICENSE).

The MIT License covers the code only. The **Meng** name, the Meng logo and icons, the **chim Lạc** mascot, and the images in this README are not MIT: all rights are reserved. A fork must use its own name and its own art, must not look like the official Meng, and must not be listed on the Chrome Web Store or any other store as Meng. See [TRADEMARK.md](TRADEMARK.md).

The fonts keep their own license, the SIL Open Font License 1.1 (see the `OFL.txt` next to each font).
