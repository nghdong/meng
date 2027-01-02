/** What `content.js` and `layers.js` both need to find an image. Kept small: `content.js` runs on every page. */
export const ROOT = 'meng-ocr';
const MIN = { width: 48, height: 24 };
const urlOf = (background: string): string | null => /url\(["']?([^"')]+)["']?\)/.exec(background)?.[1] ?? null;
/** What names an image across visits: the address of an `<img>` or of a CSS background. A canvas or a video has none, so its text is not kept. */
export function keyOf(element: Element): string | null {
  if (element instanceof HTMLImageElement) return element.currentSrc || element.src || null;
  if (element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement) return null;
  return urlOf(getComputedStyle(element).backgroundImage);
}
const visible = (rect: DOMRect): boolean => rect.width >= MIN.width && rect.height >= MIN.height && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
/** Where the letters of a word read in an image start and end: Tesseract keeps the punctuation around a word ("steps," or "(today"), which a selection
 *  of page text leaves out. A word with no letter or digit keeps its whole text. */
export function lettersOf(text: string): { start: number; end: number } {
  const start = text.search(/[\p{L}\p{N}]/u);
  if (start === -1) return { start: 0, end: text.length };
  const tail = [...text.matchAll(/[\p{L}\p{N}]/gu)].at(-1)!;
  return { start, end: tail.index + tail[0].length };
}
/** A video or a canvas: its picture changes under the reader, and it is the page's own show. Meng offers nothing on one by itself, no red dot and no double click
 *  read: only Alt+M reads its picture (Đông, 19/12/2026). */
export const moving = (element: Element): boolean => element instanceof HTMLVideoElement || element instanceof HTMLCanvasElement;
/** Whether an image is inside a video player: a video, or anything in a player a host marks `data-meng-home`. What Meng draws on it wears the player's dark
 *  look (`VIDEO_STYLE`) and keeps to its top edge, off the controls along its bottom (canvas "Meng làm khách trên trang", rules 1 and 4). */
export const inPlayer = (element: Element): boolean => element instanceof HTMLVideoElement || element.closest('[data-meng-home]') !== null;
export const ours = (element: Element): boolean => element.closest(`${ROOT},meng-root`) !== null;

/** Whether the element draws text of the page's own at a point: a text node with letters, among its children, whose box holds the point. */
export function textIn(element: Element, x: number, y: number): boolean {
  for (const node of element.childNodes) {
    if (node.nodeType !== 3 || !/\p{L}/u.test(node.textContent ?? '')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if ([...range.getClientRects()].some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) return true;
  }
  return false;
}
const isMedia = (element: Element): boolean => element instanceof HTMLImageElement || element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement;
/** Whether an element shows a picture big enough to hold text: an `<img>`, a `<canvas>`, a `<video>` or a CSS background. */
const pictured = (element: Element): boolean => (isMedia(element) || urlOf(getComputedStyle(element).backgroundImage) !== null) && visible(element.getBoundingClientRect());
/** The most an icon laid over a picture covers, such as a zoom button or a magnifier, in px². */
const ICON_AREA = 96 * 96;
/** What `laidOver` needs of an element that shows a picture: whether it is an `<img>`, a `<canvas>` or a `<video>`, or else a CSS background, and its box. */
export interface Shown { media: boolean; box: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'> }
/** Whether `top` is something the page lays over the picture of `below`, such as the zoom button, the magnifier or the "view full screen" layer of a news
 *  site or a gallery: what the reader points at is the picture under it (Đông's hand test of 0.4.0, 20/12/2026). It is when `below` is an `<img>`, a
 *  `<canvas>` or a `<video>` that holds most of `top`, and `top` is either a CSS background, which draws a glass or a shade on it, or an icon, much smaller
 *  than the picture. A section of the page with a CSS background is never the picture under a small image: that image is the reader's. */
export function laidOver(top: Shown, below: Shown): boolean {
  const a = top.box;
  const b = below.box;
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const area = a.width * a.height;
  if (!below.media || width <= 0 || height <= 0 || width * height < area * 0.8) return false;
  return !top.media || (area <= ICON_AREA && area * 4 <= b.width * b.height);
}
const shown = (element: Element): Shown => ({ media: isMedia(element), box: element.getBoundingClientRect() });
/** The elements the page draws on top at a point that may hold an image the pointer cannot reach, and the most images each may hold to be looked in. */
const UNDER = { elements: 3, images: 8 };
/** An image that takes no pointer (`pointer-events: none`), under a link or a layer that does, is not among the elements at a point: it is looked for inside
 *  the few elements on top there, a link or a figure. */
function unreached(stack: Element[], x: number, y: number): Element | null {
  let looked = 0;
  for (const element of stack) {
    if (ours(element) || element === document.body || element === document.documentElement) continue;
    if (++looked > UNDER.elements) break;
    const inside = element.querySelectorAll('img, video, canvas');
    if (inside.length > UNDER.images) continue;
    for (const media of inside) {
      const rect = media.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && visible(rect) && !ours(media)
        && media.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return media;
    }
  }
  return null;
}
/** The image under a point, the topmost one big enough to hold text, or null: Alt+M with no selection reads only the image under the pointer. Over the page's
 *  own text, even text set on an image, it is null: that text is there to select. What the page lays over an image, a link, a zoom button or a glass, does not
 *  hide the image (`laidOver`, `unreached`). */
export function imageAt(x: number, y: number): Element | null {
  const stack = document.elementsFromPoint(x, y);
  let found: Element | null = null;
  for (const element of stack) {
    if (ours(element) || element === document.body || element === document.documentElement) continue;
    if (found === null) {
      if (textIn(element, x, y)) return null;
      if (pictured(element)) found = element;
      continue;
    }
    // Under the first picture only an `<img>`, a `<canvas>` or a `<video>` can be the one it is laid over (`laidOver`).
    if (!isMedia(element) || !visible(element.getBoundingClientRect())) continue;
    if (!laidOver(shown(found), shown(element))) break;
    found = element;
  }
  return found ?? unreached(stack, x, y);
}
/** The image under a point when it is all there is to point at, or null: no text of the page's stands in it or in what the page draws over it there. So the picture
 *  behind a mail box, a board or a banner is not one the reader double-clicks to read, nor is a video or a canvas (`moving`). */
export function bareImageAt(x: number, y: number): Element | null {
  const image = imageAt(x, y);
  if (image === null || moving(image)) return null;
  for (const element of document.elementsFromPoint(x, y)) {
    if (element !== image && element.contains(image)) break;
    if (!ours(element) && /\p{L}/u.test(element.textContent ?? '')) return null;
    if (element === image) break;
  }
  return image;
}
/** A double click whose both presses fell on one image: whether Meng already holds its text, and the word there, if any; whether the reader had Meng read an image
 *  on this page; and how the page treats the image: with text or a layer over it (`bare` false), or with a cursor of its own. */
export interface Doubled { held: 'open' | 'word' | 'blank' | null; used: boolean; empty: boolean; bare: boolean; cursor: string }
/** Whether that double click asks Meng to read the image. Nearly every double click on an image is the page's own: it opens a mail, a file or a card, or zooms a
 *  map or a photo. So Meng takes it only for a word it has read, or where the reader had it read an image of the page, and never on an image whose cursor (a
 *  hand, a grab, a magnifier) says that the page acts on a click. It says nothing where it does not. */
export const asksToRead = ({ held, used, empty, bare, cursor }: Doubled): boolean =>
  held === null ? used && !empty && bare && /^(auto|default|text)$/.test(cursor) : held === 'word';
/** Frames, plugins and the like drawn over an image show pixels the page itself may not read, such as another site's page: the words under them are left out. */
export const foreignAt = (x: number, y: number): boolean =>
  [...document.querySelectorAll('iframe,frame,embed,object,portal,fencedframe')].some((element) => {
    const rect = element.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && element.checkVisibility();
  });
