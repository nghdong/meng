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
/** What a click on `item` presses: the outermost element that shows the pointer of a click, or its row when the whole list shows it. */
function pressedAt(item: Element): Element | null {
  let pressed: Element | null = null;
  for (let element: Element | null = item; element !== null && getComputedStyle(element).cursor === 'pointer'; element = element.parentElement) {
    pressed = element;
    if (element.tagName === 'LI') break;
  }
  return pressed;
}
/** Whether what a click presses is one label and nothing else, as a button or a row of a menu is. A post one can click holds its author and its date too. */
const oneLabel = (pressed: Element): boolean => {
  if ((pressed.textContent ?? '').length > LAYER_TEXT * 2) return false;
  const { text } = indexText(pressed);
  return !text.trim().includes('\n') && labelLike(text);
};
/** Whether `layer` holds choices to click, `pressed` among them: two or more labels set in the same type. */
function choices(layer: Element, item: Element, pressed: Element): boolean {
  if (pressed.contains(layer)) return false;
  const type = (element: Element): string => { const { fontSize, fontWeight } = getComputedStyle(element); return `${fontSize} ${fontWeight}`; };
  const seen = new Set<Element>([pressed]);
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) {
    const holder = walker.currentNode.parentElement!;
    if (!/\p{L}/u.test((walker.currentNode as Text).data)) continue;
    const other = pressedAt(holder);
    if (other === null || seen.has(other)) continue;
    seen.add(other);
    if (oneLabel(other) && type(holder) === type(item)) return true;
  }
  return false;
}
/** In a layer fixed to the window, a line is a notice when the box painted behind it is no larger than this and the layer holds no more letters. A caption over a
 *  picture has no box, the page of an app that is fixed whole has a large one, and a chat, whose bubbles are small boxes, holds more text. */
const NOTICE = { width: 480, height: 120, text: 160 };
function notice(layer: Element, item: Element): boolean {
  if (getComputedStyle(layer).position !== 'fixed' || squash(indexText(layer).text).length > NOTICE.text) return false;
  let box = item;
  while (/^transparent$|^rgba.*, 0\)$|\/ 0\)$/.test(getComputedStyle(box).backgroundColor)) {
    if (box === layer) return false;
    box = box.parentElement!;
  }
  const { width, height } = box.getBoundingClientRect();
  return width <= NOTICE.width && height <= NOTICE.height;
}
/** Whether a layer is a player's: subtitles float over the video. */
function nearVideo(layer: Element): boolean {
  for (let near: Element | null = layer, up = 0; near !== null && up <= 3; near = near.parentElement, up++) if (near.querySelector('video') !== null) return true;
  return false;
}
/** Whether `text` is a command or a notice of the page, which no lookup takes. Its line, `line`, must read as a label, and either its role says so (`MENU`) or
 *  it sits in a floating layer of labels that is a menu or a toast. Floating alone is no reason: feeds, chats and headlines float. A dialog is read, its
 *  comments and posts among the rest but not its buttons, and so is text the user writes. */
export function controlAt(text: Text, line: string): boolean {
  const item = text.parentElement;
  if (item === null || item.isContentEditable || !labelLike(line)) return false;
  if (item.closest(MENU) !== null) return true;
  const pressed = pressedAt(item);
  // A link inside a comment is pressed on its own, but the line around it is read.
  const command = pressed !== null && oneLabel(pressed) && squash(line).length <= squash(indexText(pressed).text).length;
  if (item.closest(DIALOG) !== null) return command;
  const layer = layerOf(item);
  return layer !== null && (layer.textContent ?? '').length <= LAYER_TEXT * 2 && !nearVideo(layer) && layer.querySelector('input, textarea, [contenteditable]') === null
    && layerOfLabels(indexText(layer).text) && (notice(layer, item) || (pressed !== null && covers(layer)) || (command && choices(layer, item, pressed)));
}
