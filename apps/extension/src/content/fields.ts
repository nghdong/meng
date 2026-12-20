import type { Capture, PageRef } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';
import type { Anchor } from './popup.ts';
import { clip, pick, sentenceAround, squash } from './surface.ts';

/** A text field whose selection Meng can look up. Its text lives in `value`, outside the DOM, so the page's selection never holds it. */
export type Field = HTMLInputElement | HTMLTextAreaElement;
/** Input types that hold prose. A password, an e-mail address, a URL or a number is never read. */
const PROSE = new Set(['text', 'search']);
/** What a field's `autocomplete` names it for when it holds a secret: a password, a one-time code, or a card's number, code or expiry date. */
const SECRET_FILLS = new Set(['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year']);
/** Whether a field holds a secret whatever its type says: a page may draw a password or a card number in a plain text field, naming it by `autocomplete`
 *  or hiding its letters with `-webkit-text-security`. Such a field is never read. */
export const secretField = (autocomplete: string, textSecurity: string): boolean =>
  (textSecurity !== '' && textSecurity !== 'none') || autocomplete.toLowerCase().split(/\s+/).some((token) => SECRET_FILLS.has(token));
export const fieldOf = (element: Element | null): Field | null => {
  const field = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && PROSE.has(element.type)) ? element : null;
  if (field === null) return null;
  return secretField(field.getAttribute('autocomplete') ?? '', getComputedStyle(field).getPropertyValue('-webkit-text-security')) ? null : field;
};
export function fieldSpan(field: Field): { start: number; end: number } | null {
  const { selectionStart: start, selectionEnd: end } = field;
  return start === null || end === null || end <= start ? null : { start, end };
}

/** A lookup of the text selected in `field`. It has no anchor: Meng cannot underline inside a field, so the place is not drawn again. */
export function fieldCapture(field: Field, span: { start: number; end: number }, page: PageRef, snapToWord: boolean): Capture | null {
  const value = field.value;
  const picked = pick(value, span.start, span.end, snapToWord);
  if (picked === null) return null;
  const [from, to] = picked;
  const text = value.slice(from, to).trim();
  if (text.length > LIMITS.text) return null;
  const lineStart = value.lastIndexOf('\n', from - 1) + 1;
  const lineEnd = value.indexOf('\n', to);
  const paragraph = value.slice(lineStart, lineEnd === -1 ? value.length : lineEnd);
  const at = Date.now();
  return {
    id: newLookupId(at as never), text,
    context: {
      sentence: clip(sentenceAround(paragraph, from - lineStart, to - lineStart), LIMITS.sentence),
      paragraph: clip(squash(paragraph), LIMITS.paragraph),
      before: squash(value.slice(Math.max(0, from - LIMITS.neighbor), from)).slice(-LIMITS.neighbor),
      after: clip(squash(value.slice(to, to + LIMITS.neighbor)), LIMITS.neighbor),
    },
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
