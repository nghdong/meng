import { ours } from './images.ts';
import { selectedRange } from './surface.ts';

/** Where a selection starts and ends. */
type Bounds = Pick<Range, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset'>;
/** What the page held when the reader last pressed the mouse or a key, before the page or the browser acted on it. */
export interface Press {
  /** The element under the first press of the last click, double click or triple click. */
  on: EventTarget | null;
  x: number;
  y: number;
  /** The page's selection at the last press or key, null for none. */
  held: Bounds | null;
}
export const sameBounds = (a: Bounds | null, b: Bounds | null): boolean => a !== null && b !== null
  && a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;
const bounds = (): Bounds | null => {
  const range = selectedRange(document.getSelection());
  return range === null ? null : { startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset };
};
const last: Press = { on: null, x: 0, y: 0, held: null };
let watching = false;
/** The last press of this frame, kept up to date from the first call on. */
export function watchPress(): Readonly<Press> {
  if (watching) return last;
  watching = true;
  window.addEventListener('mousedown', (event) => {
    if (!event.isTrusted) return;
    last.held = bounds();
    if (event.detail <= 1) Object.assign(last, { on: event.composedPath()[0] ?? null, x: event.clientX, y: event.clientY });
  }, true);
  window.addEventListener('keydown', (event) => { if (event.isTrusted && !event.repeat) last.held = bounds(); }, true);
  return last;
}

const bare = (text: string): string => text.replace(/[\s\u00ad]+/g, '');
/** Whether a double or triple click ended on other text than it began on: its first press opened something, as a mail opens from its row, and the second one
 *  fell on a word of what came up, which the reader never pointed at. `on` and `under`: the elements of the first press and of the last release. A hand that
 *  moved to the element beside it still counts, and so does a page that draws the same text again on a click. */
export function swapped(on: EventTarget | null, under: EventTarget | null | undefined, text: string): boolean {
  if (!(on instanceof Element) || !(under instanceof Element) || on === under) return false;
  const around = on.parentElement;
  if (under.contains(on) || on.contains(under) || (on.isConnected && around !== null && around !== document.body && around.contains(under))) return false;
  return !bare(on.textContent ?? '').includes(bare(text).slice(0, 40));
}

/** A dialog or a page that came up over the text, rather than a tooltip or a row of icons beside the pointer. */
const LAYER = { width: 200, height: 120 };
/** The element around another, out of an open shadow root too, whose own elements `elementsFromPoint` answers as its host. */
const outer = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null;
/** Whether the page drew a layer over an element at a point. What shares an ancestor with the element a few levels up, below `<body>`, belongs to its own text,
 *  as the sheet pdf.js lays over a page while its text is selected. Text read in an image lies in Meng's own layer, which nothing of the page covers. */
export function coveredAt(element: Element, x: number, y: number): boolean {
  if (ours(element)) return false;
  const around: Element[] = [];
  for (let at: Element | null = element; at !== null; at = outer(at)) around.push(at);
  let top = document.elementsFromPoint(x, y).find((one) => !ours(one)) ?? null;
  if (around.slice(0, 4).some((near) => near !== document.body && near !== document.documentElement && near.contains(top))) return false;
  for (; top !== null && !around.includes(top); top = top.parentElement) {
    const { width, height } = top.getBoundingClientRect();
    if (width >= LAYER.width && height >= LAYER.height) return true;
  }
  return false;
}
