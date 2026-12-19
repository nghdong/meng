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

/** The box of the page's top layer that holds `element`: an open modal dialog, which makes the rest of the page inert, or an open popover (a menu or a card
 *  the page shows with the `popover` attribute), the innermost one when they nest. The page's own layers can never cover them, nor what Meng draws under them. */
export function overlayOf(element: Element): Element | null {
  let at: Element | null = lightOf(element);
  while (at !== null) {
    // Meng's own holders turn into popovers to show there (`mount`): they are never the page's box.
    const box: Element | null = at.closest('dialog, [popover]:not(meng-root, meng-ocr)');
    if (box === null) return null;
    if (box.matches('dialog:modal, :popover-open')) return box;
    at = box.parentElement === null ? null : lightOf(box.parentElement);
  }
  return null;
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
  const float = floatOf(near);
  const into = float ?? parent;
  if (holder.parentNode !== into) into.append(holder);
  if (float === null || typeof holder.showPopover !== 'function') {
    if (holder.hasAttribute('popover')) holder.removeAttribute('popover');
    return;
  }
  if (!holder.hasAttribute('popover')) holder.setAttribute('popover', 'manual');
  try {
    if (holder.matches(':popover-open')) holder.hidePopover();
    holder.showPopover();
  } catch {}
}
