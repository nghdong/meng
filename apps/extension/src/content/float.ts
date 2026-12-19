/** The part of the page that shows over everything else and holds an element: an open modal dialog, which makes the rest of the page inert, or the element
 *  shown full screen; with no element, the one open now. What Meng draws for an image there goes inside it, in the top layer, or the page would cover it or take its clicks. */
export function floatOf(element: Element | null): Element | null {
  if (element === null) return document.querySelector('dialog:modal') ?? document.fullscreenElement;
  if (!element.isConnected) return null;
  const dialog = element.closest('dialog');
  if (dialog !== null && dialog.matches(':modal')) return dialog;
  const full = document.fullscreenElement;
  return full !== null && full.contains(element) ? full : null;
}

/** Puts a holder of Meng's, a fixed box at the top left of the window, where it shows above the page and the image `near`: in the image's dialog or full-screen
 *  element and the top layer, or at the end of the document, above the page's own layers. Called each time the holder shows something new, so it also comes
 *  back above a dialog the page opened since. */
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
