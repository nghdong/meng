import { ended } from './life.ts';

/** The element of the page that holds `node`: the node's own element, or, for a node inside a shadow root (a word of Meng's layer over an image, text of a
 *  page's web component), the element that root hangs from, and so on up to the page. */
export function lightOf(node: Node): Element | null {
  let at: Node = node;
  for (;;) {
    const element = at instanceof Element ? at : at.parentElement;
    const root = (element ?? at).getRootNode();
    if (!(root instanceof ShadowRoot)) return element;
    at = root.host;
  }
}

/** Meng's own holders, which turn into popovers to show in the top layer (`mount`): never the page's box. */
const OURS = new Set(['meng-root', 'meng-ocr']);
/** The box of the page's top layer that holds `element`: an open modal dialog, which makes the rest of the page inert, or an open popover (a menu or a card
 *  the page shows with the `popover` attribute), the innermost one when they nest. The page's own layers can never cover them, nor what Meng draws under them.
 *  The walk goes up the tree as it is drawn: through the slot a node is shown in and out of each shadow root to its host, so a dialog inside a web component
 *  (`md-dialog` of Material Web, `wa-dialog` of Web Awesome) is found from the text the page put in it. */
export function overlayOf(element: Element): Element | null {
  let at: Node | null = element;
  while (at !== null) {
    if (at instanceof Element && !OURS.has(at.localName) && at.matches('dialog:modal, :popover-open')) return at;
    const slot: HTMLSlotElement | null = at instanceof Element || at instanceof Text ? at.assignedSlot : null;
    const up: Node | null = slot ?? at.parentNode;
    at = up instanceof ShadowRoot ? up.host : up;
  }
  return null;
}

/** Hides the backdrop of Meng's holders: a page that dims behind its own dialogs with a rule for every `::backdrop` would dim its dialog again, each time a
 *  holder of Meng's shows over it. A rule of the document, since no style on the holder reaches its pseudo-element; put back if the page replaced its list. */
let backdrops: CSSStyleSheet | null = null;
function hideBackdrops(): void {
  if (backdrops === null) {
    backdrops = new CSSStyleSheet();
    backdrops.replaceSync('[data-meng-float]::backdrop { display: none !important; background: none !important; backdrop-filter: none !important; }');
  }
  if (!document.adoptedStyleSheets.includes(backdrops)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, backdrops];
}

/** The part of the page that shows over everything else and holds an element: an open modal dialog or popover (`overlayOf`), or the element shown full
 *  screen; with no element, the modal dialog open now, or the element shown full screen. What Meng draws there goes inside it, in the top layer, or the page
 *  would cover it or take its clicks. */
export function floatOf(element: Element | null): Element | null {
  if (element === null) return document.querySelector('dialog:modal') ?? document.fullscreenElement;
  if (!element.isConnected) return null;
  const overlay = overlayOf(element);
  if (overlay !== null) return overlay;
  const full = document.fullscreenElement;
  return full !== null && full.contains(lightOf(element)) ? full : null;
}

/** Puts a holder of Meng's, a fixed box at the top left of the window, where it shows above the page and the image `near`: in the image's dialog, popover or
 *  full-screen element and the top layer, or at the end of `parent`, above the page's own layers. Called each time the holder shows something new, so it also
 *  comes back above a dialog the page opened since. Inside a popover the holder is part of it, so a click on Meng's card is no click outside, which would
 *  close the page's popover. */
export function mount(holder: HTMLElement, near: Element | null, parent: Element = document.documentElement): void {
  if (ended()) return;
  const float = floatOf(near);
  const into = float ?? parent;
  if (holder.parentNode !== into) into.append(holder);
  if (float === null || typeof holder.showPopover !== 'function') {
    if (holder.hasAttribute('popover')) holder.removeAttribute('popover');
    return;
  }
  if (!holder.hasAttribute('popover')) holder.setAttribute('popover', 'manual');
  holder.dataset.mengFloat = '';
  try {
    hideBackdrops();
  } catch {}
  try {
    if (holder.matches(':popover-open')) holder.hidePopover();
    holder.showPopover();
  } catch {}
}
