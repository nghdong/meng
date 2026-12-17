/** What `content.js` and `layers.js` both need to find the images on screen. Kept small: `content.js` runs on every page. */
export const ROOT = 'meng-ocr';
const MAX_TARGETS = 8;
const MIN = { width: 48, height: 24 };
const urlOf = (background: string): string | null => /url\(["']?([^"')]+)["']?\)/.exec(background)?.[1] ?? null;
/** What names an image across visits: the address of an `<img>` or of a CSS background. A canvas or a video has none, so its text is not kept. */
export function keyOf(element: Element): string | null {
  if (element instanceof HTMLImageElement) return element.currentSrc || element.src || null;
  if (element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement) return null;
  return urlOf(getComputedStyle(element).backgroundImage);
}
const visible = (rect: DOMRect): boolean => rect.width >= MIN.width && rect.height >= MIN.height && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
const shownArea = (rect: DOMRect): number => Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)) * Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
export const ours = (element: Element): boolean => element.closest(`${ROOT},meng-root`) !== null;

/** The images on screen: `<img>`, `<canvas>`, `<video>`, and elements with a CSS background image, found by sampling a grid of points, the largest first. */
export function onScreen(): Element[] {
  const found = new Set<Element>();
  const spots = new Map<string, Element>();
  for (const element of document.querySelectorAll('img,canvas,video')) {
    const rect = element.getBoundingClientRect();
    if (ours(element) || !visible(rect) || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    // Slides of a carousel often stack in one box: only the one on top shows, the last in the page's order unless the top of the stack says otherwise.
    const spot = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join();
    const other = spots.get(spot);
    const stack = other === undefined ? [] : document.elementsFromPoint(Math.max(0, rect.left) + 1, Math.max(0, rect.top) + 1);
    if (other !== undefined && stack.indexOf(other) !== -1 && (stack.indexOf(element) === -1 || stack.indexOf(other) < stack.indexOf(element))) continue;
    if (other !== undefined) found.delete(other);
    spots.set(spot, element);
    found.add(element);
  }
  for (let i = 1; i < 6; i++) {
    for (let j = 1; j < 6; j++) {
      for (const element of document.elementsFromPoint((innerWidth * i) / 6, (innerHeight * j) / 6).slice(0, 4)) {
        if (found.has(element) || element === document.body || element === document.documentElement || ours(element)) continue;
        if (urlOf(getComputedStyle(element).backgroundImage) !== null && visible(element.getBoundingClientRect())) found.add(element);
      }
    }
  }
  return [...found].map((element) => ({ element, area: shownArea(element.getBoundingClientRect()) })).sort((a, b) => b.area - a.area).slice(0, MAX_TARGETS).map(({ element }) => element);
}

