import { ours } from './images.ts';
import { SHADOW_DEPTH, selectedRange } from './surface.ts';

/** A pointer that moved less than this between a press and its release stayed where it was. */
const STILL = 4;
/** Where a selection starts and ends. */
type Bounds = Pick<Range, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset'>;
/** What the page held when the reader last pressed the mouse or a key, before the page or the browser acted on it. `on` to `shift` are of the first press of
 *  the last click, double click or triple click. */
export interface Press {
  /** The element under it, and the text that stood right in that element then (`textOf`): a page may put other text in the same element on a click. */
  on: EventTarget | null;
  text: string;
  /** Whether that element was a field or an editor. */
  edits: boolean;
  x: number;
  y: number;
  shift: boolean;
  /** The page's selection at the last press or key, null for none, or for a press that let go of it: a drag may take the same text again. */
  held: Bounds | null;
}
export const sameBounds = (a: Bounds | null, b: Bounds | null): boolean => a !== null && b !== null
  && a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;
const bounds = (): Bounds | null => {
  const range = selectedRange(document.getSelection());
  return range === null ? null : { startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset };
};
/** The text right in an element, not that of the elements in it, a line for each piece. A press on text falls on the element that holds it so. None for a field,
 *  whose node holds only the value it started with. */
const textOf = (element: EventTarget | null): string =>
  (element instanceof Element && !('selectionStart' in element) ? [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => (node as Text).data).join('\n') : '');
const last: Press = { on: null, text: '', edits: false, x: 0, y: 0, shift: false, held: null };
let watching = false;
/** The last press of this frame, kept up to date from the first call on. */
export function watchPress(): Readonly<Press> {
  if (watching) return last;
  watching = true;
  window.addEventListener('mousedown', (event) => {
    if (!event.isTrusted) return;
    last.held = bounds();
    setTimeout(() => { if (bounds() === null) last.held = null; }, 0);
    if (event.detail > 1) return;
    const on = event.composedPath()[0] ?? null;
    Object.assign(last, {
      on, text: textOf(on), edits: on !== null && ('selectionStart' in on || (on as HTMLElement).isContentEditable), x: event.clientX, y: event.clientY, shift: event.shiftKey,
    });
  }, true);
  window.addEventListener('keydown', (event) => { if (event.isTrusted && !event.repeat) last.held = bounds(); }, true);
  return last;
}

const bare = (text: string): string => text.replace(/[\s\u00ad]+/g, '');
/** The innermost element at a point, inside open shadow roots too, as the path of an event names it. */
function innermostAt(x: number, y: number): Element | null {
  let found = document.elementFromPoint(x, y);
  for (let depth = 0; depth < SHADOW_DEPTH; depth++) found = found?.shadowRoot?.elementFromPoint(x, y) ?? found;
  return found;
}
/** Whether a double or triple click ended on other text than it began on: its first press opened something, as a mail opens from its row or a card turns to its
 *  next word, and the second one fell on a word of what came up, which the reader never pointed at. `under`: the element of the last release. What the first
 *  press fell on, still in its place with its text, says that only the hand moved, to a word beside it. A page that draws the same text again on a click
 *  changed nothing either, nor does a frame of Meng's own that opens over an image. */
export function swapped({ on, text, x, y }: Pick<Press, 'on' | 'text' | 'x' | 'y'>, under: EventTarget | null | undefined, picked: string): boolean {
  if (!(on instanceof Element) || !(under instanceof Element)) return false;
  const now = bare(picked);
  if (text.split('\n').map(bare).some((line) => line !== '' && (now.includes(line) || line.includes(now.slice(0, 40))))) return false;
  const top = innermostAt(x, y);
  return (top !== on && (top === null || !ours(top))) || textOf(on) !== text;
}
/** What is there to drag, by its role. Others say it with their cursor. */
const HANDLE = '[role="slider"],[role="separator"]';
/** Whether the page made the selection that stands after a press, or the reader only on the way to something else. A single click selects nothing by itself, so
 *  a title or a code box that selects itself did it, unless Shift stretched the selection of a text, not of rows to pick. A double click takes one word, so
 *  more is the page's, as is a field that took the place of the text, to rename it. A drag that began on a handle moved that. */
export function pagesOwn(press: Press, pointer: { x: number; y: number; under?: EventTarget | undefined }, clicks: number, picked: string, editing: boolean): boolean {
  const { on, edits, shift } = press;
  const still = Math.hypot(pointer.x - press.x, pointer.y - press.y) < STILL;
  if (editing && !edits) return true;
  if (clicks > 1) return (still && clicks === 2 && /\S\s+\S/.test(picked)) || swapped(press, pointer.under, picked);
  const cursor = on instanceof Element ? getComputedStyle(on).cursor : '';
  return still ? !shift || cursor === 'pointer' : /resize|grab|move|scroll/.test(cursor) || (on instanceof Element && on.closest(HANDLE) !== null);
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
