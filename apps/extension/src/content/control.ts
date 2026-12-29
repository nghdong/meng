import { indexText, squash } from './surface.ts';

/** The page's own controls and notices by their role: menus, lists of choices, tooltips, toolbars, combo boxes, alerts and status lines. Their labels are gone a
 *  moment later, so no lookup is made of one, not even with Alt+M. The quick lookup box takes such a word. */
export const MENU = '[role="menu"], [role="menubar"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="listbox"], [role="option"], '
  + '[role="tooltip"], [role="toolbar"], [role="combobox"], [role="alert"], [role="status"]';
const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"]';
/** Longer than this, a line is text to read, not a command or a notice. */
const LABEL_TEXT = 60;
/** Longer than this, a floating layer holds content (a card, a chat), not a menu or a toast. */
const LAYER_TEXT = 400;
/** Whether `line` reads as a label rather than a sentence: short, with no stop at its end. Three dots are no stop: "Save as…" is a command. */
export const labelLike = (line: string): boolean => squash(line).length <= LABEL_TEXT && !/(?<!\.\.)[.!?]["'”’)\]]*$/u.test(squash(line));
/** Whether a floating layer, its text line by line as `indexText` breaks it, holds what a menu or a toast holds: a few labels. */
export const layerOfLabels = (text: string): boolean => squash(text).length <= LAYER_TEXT && text.split('\n').every(labelLike);
/** The line of `text` that holds the character at `at`. */
export const lineAround = (text: string, at: number): string => {
  const end = text.indexOf('\n', at);
  return text.slice(text.lastIndexOf('\n', at - 1) + 1, end === -1 ? text.length : end);
};

/** Where `covers` looks under a layer, as shares of its width and height. */
const GRID = [0.05, 0.3, 0.5, 0.7, 0.95];
const ownLetters = (element: Element): boolean => [...element.childNodes].some((node) => node.nodeType === 3 && /\p{L}/u.test((node as Text).data));
/** Whether `layer` lies over other text of the page. A menu or a toast does; a row of a feed, a headline over a picture or the page of an app floats too, with
 *  nothing under it. Text that lies over the layer, such as a header that stays while the feed scrolls, does not count. */
function covers(layer: Element): boolean {
  // For the document, all of a shadow root is its host.
  let holder = layer;
  for (let root = holder.getRootNode(); root instanceof ShadowRoot; root = holder.getRootNode()) holder = root.host;
  const inside = document.createRange();
  inside.selectNodeContents(layer);
  const box = inside.getBoundingClientRect();
  return GRID.some((across) => GRID.some((down) => {
    let under = false;
    for (const element of document.elementsFromPoint(box.left + box.width * across, box.top + box.height * down)) {
      if (holder.contains(element)) under = true;
      else if (under && !element.contains(holder) && ownLetters(element)) return true;
    }
    return false;
  }));
}
/** The layer that floats over the page with `item` in it: for a line the reader clicks, a box placed over the page; for any other, only one fixed to the
 *  window, as toasts are, since captions and labels of a picture are placed too. */
function layerOf(item: Element): Element | null {
  const clickable = getComputedStyle(item).cursor === 'pointer';
  for (let element: Element | null = item; element !== null && element !== document.body; element = element.parentElement) {
    const { position } = getComputedStyle(element);
    if (position === 'fixed' || (clickable && position === 'absolute')) return element;
  }
  return null;
}
/** Whether a layer is a player's: subtitles float over the video. */
function nearVideo(layer: Element): boolean {
  for (let near: Element | null = layer, up = 0; near !== null && up <= 3; near = near.parentElement, up++) if (near.querySelector('video') !== null) return true;
  return false;
}
/** Whether `text` is a command or a notice of the page, which no lookup takes. Its line, `line`, must read as a label, and either its role says so (`MENU`) or
 *  it sits in a floating layer of labels that covers other text. Floating alone is no reason: feeds, chats and headlines float. A dialog is read, its comments
 *  and posts among the rest, and so is text the user writes. */
export function controlAt(text: Text, line: string): boolean {
  const item = text.parentElement;
  if (item === null || item.isContentEditable || !labelLike(line)) return false;
  if (item.closest(MENU) !== null) return true;
  if (item.closest(DIALOG) !== null) return false;
  const layer = layerOf(item);
  return layer !== null && (layer.textContent ?? '').length <= LAYER_TEXT * 2 && !nearVideo(layer) && layer.querySelector('input, textarea, [contenteditable]') === null
    && layerOfLabels(indexText(layer).text) && covers(layer);
}
