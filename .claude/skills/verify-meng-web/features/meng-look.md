# The Meng 2 look

Meng has one look, the Product surface of the Meng 2 design system: light only, a warm paper background, 1px hairlines, borderless buttons, the red-deep primary, Allo on extension pages and the system font on someone else's page. Options has no style choice.

## Sub-features

- `look-popup`: the popup on a page is a white card with a 1px `#e4dacb` line and a soft shadow; the M button is red-deep with a white ring. While the AI answers, the card shows the sparkle (`[data-meng-ai]` inside the shadow root).
- `look-pages`: Options, the side panel and the viewer draw on paper `#f3eee6` in Allo; switches that are on are red-deep.
- `look-old-pref`: a UI style stored by an older version is ignored.

## How to get to it (user POV)

- Any page with the extension, and the extension's own pages.

## Driving it with agent-browser

Preconditions:

- A fresh extension session `$E` on `story.html` (extension-underline.md, "Look up").

- **Popup.** Look up `#word`, screenshot while `data-meng-state` prints `loading` (the sparkle), then once it prints `settled`.
- **Options.** `tab new chrome-extension://$ID/options.html`, `wait '[data-meng-options]'`. `get count '[data-meng-ui-style]'` prints `0`. Screenshot.

## Gotchas

- The popup's sparkle stands still when the browser asks for reduced motion; a screenshot then shows the star at full size.
