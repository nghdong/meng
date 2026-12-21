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
- `globals.css` sets tokens on `:root` and base styles on `*` and `body`, so the content script cannot use it as it is. Inserting it into a page would change the page's styles. The content script uses no React and no Tailwind. Its popup is plain DOM in a closed shadow root, styled from a `PageStyle` of `@meng/ui/themes` (`PAGE_STYLE`, and `NIGHT_STYLE` on a dark page), in `apps/extension/src/content/popup.ts`.

## The Meng 2 look

Every screen of the extension and the webapp is the Product surface of the Meng 2 design system: calm, on a white-grey ground (charcoal by night). The tokens are on `:root` in `globals.css` (`bg-paper`, `bg-sunk`, `bg-cream`, `border-hair`, `text-ink-soft`, `shadow-float` and so on, next to shadcn's names).

Meng is a guest, so it dresses as its host does. The four pages in Chrome's frame (side panel, options, quick lookup, report) carry `data-meng-scheme="auto"` on `<html>` and follow Chrome's Light or Dark: when Chrome is dark the same token names take their night values (`MENG_NIGHT`), warm like the paper, not Chrome's grey. Meng PDF, the webapp and the landing page are Meng's own house and stay as by day. What the content script draws on a page follows that page (`toneBehind`), not Chrome.

- Night is a second set of values, not a second set of classes. Never write `dark:` and never put `.dark` on an element; a component written with named colours needs nothing more.
- On those pages write a colour by its name, never as `[#hex]`, `white` or `black`: a colour written out has one value and breaks at night. `apps/extension/test/scheme.test.ts` fails on one and says what to write.
- Red has two roles. As a fill it is `bg-red-deep` (`bg-primary`), `bg-primary-active` under the pointer, with `text-white` on it, the same by day and by night. As text or an icon it is `text-red-ink` (a link, a mark) or `text-red-press` (an error, what deletes), which turn light at night.
- Yellow is the same by day and by night, so what is written on it is `text-on-yellow`, never `text-ink`. What is written on `bg-night` (the tooltip) is `text-on-night`.
- More names with a night value: `border-line` (a dashed frame, the edge of a key), `bg-well` (a band set into a sheet), `bg-note` with `border-note-line` (a yellow notice), `border-red-line`, `text-bronze`, `bg-raised` (the picked side of a segmented control), `bg-pick` with `text-on-pick` (a picked word), `bg-knob`, `bg-scrim`, `bg-surface-hover`.
- A new colour is a new name with both values, in `globals.css` and in `MENG_COLORS` and `MENG_NIGHT`; `packages/ui/test/globals.test.ts` keeps the two files alike and checks the contrast of each pair in both.

- The drawing is calm and exact, after ReUI (reui.io, MIT), keeping Meng's colours (Đông, 19/12/2026). Three weights only: 400 for text, `font-medium` (550) for controls, labels and row titles, `font-semibold` (650) for headings. Never `font-bold` or `font-extrabold` in the product: they belong to the landing page.
- Sizes: chrome text 13 to 14px, panel titles 16px, small print 12px; reading text (meanings, explanations) stays 15px on a 22px line. Radius steps: 6 (`rounded-md`: menu items, badges), 8 (`rounded-lg`: buttons, fields), 12 (`rounded-xl`: cards), 16 (`rounded-2xl`: outer frames, dialogs).
- 1px hairlines. A white panel is `Card` (`@meng/ui/components/card`): `hair` border, radius 12, the resting `shadow-xs`; its actions sit in `CardFooter`, a `well` strip with a top line, right-aligned. Do not nest a cream or sunk box inside a card: split it into rows. Bigger soft shadows only on floating things (popover, menu, dialog, the M button).
- `Button` is 32px tall (`sm` 28, `xs` 24, `lg` 36; 44 on a touch screen), weight 550. `default` is the red-deep primary, at most one per screen. `secondary` and `outline` are the card colour with a 1px `line` border and `shadow-xs`. `destructive` is `red-soft` with a `red-line` border. `ghost` has no fill until hovered.
- Buttons follow Meng's button system (canvas "Hệ nút bấm của Meng", `docs/design/decisions.md`). Hover changes a colour or opens a floating layer, never a size or a place; extra words go into a tooltip. A button keeps its place in every state of its frame; a toolbar is anchored at one edge, its occasional buttons last.
- Solid red (`default`) moves on, at most one per screen. Soft red loses something: `destructive` for the last step of a delete, `destructive-quiet` (grey until hovered) for a bin, Thu hồi or Gỡ repeated on rows and cards. A delete is never solid red.
- Deletes by what a slip costs: undoable in seconds, delete at once and offer Hoàn tác; gone for good but small, ask in place with `ConfirmPopover`; a lot lost, an `AlertDialog` with a `destructive` confirm and focus on Huỷ. Words: Bỏ (a lookup Meng recorded), Xoá (what the user made, the account), Gỡ (out of a list, the original stays), Thu hồi (a session).
- An icon alone is `IconButton`: its `label` is Meng's tooltip and the accessible name. Never a native `title`, and never a hand-written `<button>`: `tests/ui/buttons.test.ts` counts the ones left. A long job's button shows `busy` and keeps its width.
- `Input` is 36px, radius 8, a `field-line` border (3:1 on the card); focus turns the border ink with a 3px `halo`. Buttons and links keep the 2px ink outline for focus. `Switch` is 32 by 20, on in red-deep. A segmented choice is `ToggleGroup` with `variant="segment"`.
- A status is a `Badge`: 20px, radius 6, 12px at 550, a tinted fill with a border of the same tone: `default` (neutral), `success`, `live` (in use, with a dot), `destructive`, `note` (new). Do not draw badges by hand in a page.
- Rows (`Item`) pad 10 by 14, title 14px at 550, description 13px.
- Text and headings are Allo (`font-sans`, `font-heading`). Dela Gothic One belongs to the landing page only. What the content script draws on someone else's page uses the system font (`PageStyle.font`).
- Icons are Lucide at 16px and a 2px stroke: wrap a page's root in `IconProvider` (`@meng/ui/components/icon-provider`). The content script draws them with `iconSvg` of `@meng/ui/icons`.
- While the AI answers, show `AiWait` (`@meng/ui/components/ai-wait`), or `aiWait` with `AI_WAIT_CSS` in a shadow root. A wait on anything else is not the sparkle.
- The chim Lạc (`Mascot`, five poses) appears only on empty, waiting and offline screens, one per screen, never on someone else's page, save one exception: while Meng reads text in an image and right after, the bird stands on that image (`createBird`, Đông 18/12/2026). `Logo` draws the bird with "Meng", or the bird alone with `mark`.
- AI names: Gemini and Claude come first, "của Google" and "của Anthropic" (`provider.google.by`, `provider.anthropic.by`) second.

## Motion

How things move, press and load. The rules come from Emil Kowalski's UI skills (github.com/emilkowalski/skills), run on Meng in December 2026.

- Two curves, as tokens in `globals.css`: `--ease-out` for what enters, leaves or answers a press (the `ease-out` class uses it), `--ease-in-out` for what moves on screen. Do not type a `cubic-bezier` by hand. The content script cannot read the tokens, so `popup.ts` writes the same curve out once.
- What the user opens and closes (a menu, a popover, a dialog, a fold) moves with a CSS transition, not a keyframe animation: a second click halfway must turn it round from where it is. Base UI popups take `data-starting-style:` and `data-ending-style:` classes; a fold is `.meng-reveal`. Keyframes are for what runs on its own (the AI sparkle, a flash, the waiting dots).
- A press answers at once: `Button` and `Toggle` shrink to 0.97 while pressed. Give a hand-made button the same.
- Interface motion stays under 300ms, and leaving is quicker than entering. Name the properties in a transition (`transition-colors`, `transition-[opacity,scale]`), never `transition-all`. Move with `transform`, `translate`, `scale` and `opacity`, not with `top`, `bottom`, `width` or `height`.
- What the keyboard asks for is simply there: the card opened by Alt+M has no entrance.
- Nothing moves after the first draw. Read what the first draw needs before drawing (`startPage`), keep the place of what arrives late, and give a web font a stand-in of the same width (`Allo Fallback`).
- Every motion has a `prefers-reduced-motion` answer that drops the movement and keeps the change.
- On a touch screen (`pointer-coarse:`): a control is at least 44px tall, and a field's text is at least 16px, or iOS zooms the page when the field takes focus. A hover that moves something sits behind `@media (hover: hover) and (pointer: fine)`; Tailwind's `hover:` already does.
- A count shown to the user goes through `numberText`, and an English noun follows its count with `{n|lookup|lookups}` in the catalog.
- An AI answer is drawn with `Emphasis` (or `emphasisOf` in a shadow root), so a model's `**bold**` is bold and not asterisks. A box that scrolls a long answer fades its last lines while more waits below.
- Check a list, a card or a row against `bun run dev --worst` before calling it done.
