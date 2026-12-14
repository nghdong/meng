# Notes for agents

The rules of the repo are in [CLAUDE.md](CLAUDE.md). This file holds only the notes on the UI.

## UI: shadcn on Base UI

`@meng/ui` uses React 19 and shadcn in the `base-nova` style. Base UI (`@base-ui/react`) provides the behavior, and Tailwind CSS v4 with the shadcn tokens provides the look.
The reasons are in `docs/design/decisions.md`, open question 10.

Before you write UI:

1. Follow the `shadcn` skill (`.claude/skills/shadcn`).
2. When you need the API of a Base UI part, read the Base UI docs (https://base-ui.com/llms.txt). shadcn components use the Base UI `render` prop, not `asChild`.

When you add a component:

- Add it with the CLI, run on `packages/ui`, because `components.json` lives there: `cd packages/ui && bunx shadcn add <name>`. Read the file it generates before you commit.
- Components live in `packages/ui/src/components/<name>.tsx`. Apps import them through `@meng/ui/components/<name>`.
- The shared stylesheet is `@meng/ui/globals.css`. It scans classes only in `packages/ui`, and each app's stylesheet adds an `@source` for that app's files.
- Base UI draws popups through a portal. The layout root of each page needs `isolation: isolate` so that popups stay on top.
- `globals.css` sets tokens on `:root` and base styles on `*` and `body`, so the content script cannot use it as it is. Inserting it into a page would change the page's styles. The content script uses no React and no Tailwind. Its popup is plain DOM in a closed shadow root, styled from `PAGE_STYLE` of `@meng/ui/themes`, in `apps/extension/src/content/popup.ts`.

## The Meng 2 look

Every screen of the extension and the webapp is the Product surface of the Meng 2 design system: light only, calm. The tokens are on `:root` in `globals.css` (`bg-paper`, `bg-sunk`, `bg-cream`, `border-hair`, `text-ink-soft`, `shadow-float` and so on, next to shadcn's names).

- 1px hairlines; soft shadows only on floating things (popover, menu, dialog, the M button). Buttons have no border: `secondary` is the sunk fill, `default` the red-deep primary, at most one per screen.
- Text and headings are Allo (`font-sans`, `font-heading`). Dela Gothic One belongs to the landing page only. What the content script draws on someone else's page uses the system font (`PAGE_STYLE`).
- Icons are Lucide at 16px and a 2.5px stroke: wrap a page's root in `IconProvider` (`@meng/ui/components/icon-provider`). The content script draws them with `iconSvg` of `@meng/ui/icons`.
- While the AI answers, show `AiWait` (`@meng/ui/components/ai-wait`), or `aiWait` with `AI_WAIT_CSS` in a shadow root. A wait on anything else is not the sparkle.
- The chim Lạc (`Mascot`, five poses) appears only on empty, waiting and offline screens, one per screen, never on someone else's page. `Logo` draws the bird with "Meng", or the bird alone with `mark`.
- AI names: Gemini and Claude come first, "của Google" and "của Anthropic" (`provider.google.by`, `provider.anthropic.by`) second.
