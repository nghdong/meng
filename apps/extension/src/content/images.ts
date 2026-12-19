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
/** The image under a point, the topmost one big enough to hold text, or null: Alt+M with no selection reads only the image under the pointer. Over the page's
 *  own text, even text set on an image, it is null: that text is there to select. */
export function imageAt(x: number, y: number): Element | null {
  for (const element of document.elementsFromPoint(x, y)) {
    if (ours(element) || element === document.body || element === document.documentElement) continue;
    if (textIn(element, x, y)) return null;
    const media = element instanceof HTMLImageElement || element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement;
    if ((media || urlOf(getComputedStyle(element).backgroundImage) !== null) && visible(element.getBoundingClientRect())) return element;
  }
  return null;
}
/** Frames, plugins and the like drawn over an image show pixels the page itself may not read, such as another site's page: the words under them are left out. */
export const foreignAt = (x: number, y: number): boolean =>
  [...document.querySelectorAll('iframe,frame,embed,object,portal,fencedframe')].some((element) => {
    const rect = element.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && element.checkVisibility();
  });
