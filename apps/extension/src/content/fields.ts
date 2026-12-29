import type { Capture, PageRef } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';
import type { Anchor } from './popup.ts';
import type { Field } from './secret-field.ts';
import { holdsSecret } from './secret-field.ts';
import { contextOf, lineEnds, sentenceAt } from './sentence.ts';
import { clip } from './surface.ts';
import { pick } from './words.ts';

/** Input types that hold prose. A password, an e-mail address, a URL or a number is never read. */
const PROSE = new Set(['text', 'search']);
/** The element, when it is a field Meng reads: never one that holds a secret, or did (`holdsSecret`). */
export const fieldOf = (element: Element | null): Field | null => {
  const field = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && PROSE.has(element.type)) ? element : null;
  return field === null || holdsSecret(field) ? null : field;
};
export function fieldSpan(field: Field): { start: number; end: number } | null {
  const { selectionStart: start, selectionEnd: end } = field;
  return start === null || end === null || end <= start ? null : { start, end };
}

/** A lookup of the text selected in `field`. It has no anchor: Meng cannot underline inside a field, so the place is not drawn again. */
export function fieldCapture(field: Field, span: { start: number; end: number }, page: PageRef, snapToWord: boolean): Capture | null {
  const value = field.value;
  const picked = pick(value, span.start, span.end, snapToWord, (at) => value.slice(sentenceAt(value, span.start, span.end)[0], at).trim() === '');
  if (picked === null) return null;
  const [from, to] = picked;
  const text = value.slice(from, to).trim();
  if (text.length > LIMITS.text) return null;
  // A paragraph is its line, and the lines around that were only wrapped.
  let opens = value.lastIndexOf('\n', from - 1);
  while (opens > 0 && !lineEnds(value, opens)) opens = value.lastIndexOf('\n', opens - 1);
  let closes = value.indexOf('\n', to);
  while (closes !== -1 && !lineEnds(value, closes)) closes = value.indexOf('\n', closes + 1);
  const at = Date.now();
  return {
    id: newLookupId(at as never), text,
    context: contextOf(value, from, to, [opens + 1, closes === -1 ? value.length : closes]),
    page: page.kind === 'web' ? { ...page, url: clip(page.url, LIMITS.url), title: clip(page.title, LIMITS.title) } : { ...page, title: clip(page.title, LIMITS.title) },
    anchor: null,
    capturedAt: at as never,
  };
}

const COPIED = ['boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'paddingTop', 'paddingRight', 'paddingBottom',
  'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing',
  'wordSpacing', 'tabSize', 'direction'] as const;
/** The line boxes of `value.slice(start, end)` inside `field`, relative to the field's border box before it scrolls. A copy of the field's text box, in a shadow
 *  root out of the page's sight and styles, lays the text out the same way; it lives for one measure. A single-line input centres its line, so its boxes are
 *  centred on the field. */
function fieldBoxes(field: Field, start: number, end: number): DOMRect[] {
  const host = document.createElement('meng-root');
  const root = host.attachShadow({ mode: 'closed' });
  const copy = document.createElement('div');
  const style = getComputedStyle(field);
  for (const name of COPIED) copy.style[name] = style[name];
  const area = field instanceof HTMLTextAreaElement;
  Object.assign(copy.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden', overflow: 'hidden', whiteSpace: area ? 'pre-wrap' : 'pre', overflowWrap: area ? 'break-word' : 'normal' });
  const value = field.value;
  const picked = document.createElement('span');
  picked.textContent = value.slice(start, end);
  copy.append(value.slice(0, start), picked, value.slice(end));
  root.append(copy);
  document.documentElement.append(host);
  const base = copy.getBoundingClientRect();
  const height = field.getBoundingClientRect().height;
  const boxes = Array.from(picked.getClientRects(), (rect) =>
    new DOMRect(rect.left - base.left, area ? rect.top - base.top : (height - rect.height) / 2, rect.width, rect.height));
  host.remove();
  return boxes;
}
/** What the M dot and the card stay next to for a selection in a field: its line boxes, measured once, moved with the field and its scroll on every read. */
export function fieldAnchor(field: Field, span: { start: number; end: number }): Anchor {
  const boxes = fieldBoxes(field, span.start, span.end);
  const rects = (): DOMRect[] => {
    const box = field.getBoundingClientRect();
    return boxes.map((one) => new DOMRect(box.left + one.left - field.scrollLeft, box.top + one.top - field.scrollTop, one.width, one.height));
  };
  return {
    getClientRects: () => rects() as unknown as DOMRectList,
    getBoundingClientRect: () => {
      const all = rects();
      if (all.length === 0) return new DOMRect();
      const left = Math.min(...all.map((one) => one.left));
      const top = Math.min(...all.map((one) => one.top));
      return new DOMRect(left, top, Math.max(...all.map((one) => one.right)) - left, Math.max(...all.map((one) => one.bottom)) - top);
    },
    commonAncestorContainer: field,
  };
}
