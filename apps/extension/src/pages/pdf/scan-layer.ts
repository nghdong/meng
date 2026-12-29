import type { PageScan } from './scan-text.ts';
import { unturnPoint } from './scan-text.ts';

/** The words Meng read in a page's pictures, drawn into the page's text layer as pdf.js draws its own: an invisible span over each word, stretched to the
 *  word's width, so selection, lookups, underlines, highlights and find work on them as on any text (`withScan` gives the same text for pages not drawn). */

const SCAN = 'data-meng-scan';
export const UNSURE = 'data-meng-unsure';
let ruler: CanvasRenderingContext2D | null = null;
const widthOf = (text: string, size: number): number => {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (ruler === null) return 0;
  ruler.font = `${size}px sans-serif`;
  return ruler.measureText(text).width;
};

/** Draws `scan` into `layer`, the text layer of a page `page` CSS pixels big at scale 1 unturned, in place of what was drawn before. Words read on a page
 *  turned upright (`PageScan.turn`) are placed back on the page unturned and turned the other way, as pdf.js does for text that runs at an angle. */
export function layScan(layer: HTMLElement, scan: PageScan, page: { width: number; height: number }): void {
  const turn = scan.turn ?? 0;
  const upright = turn === 90 || turn === 270 ? { width: page.height, height: page.width } : page;
  layer.querySelector(`:scope > [${SCAN}]`)?.remove();
  if (scan.lines.length === 0 || page.width === 0 || page.height === 0) return;
  const holder = document.createElement('span');
  // `markedContent` is how pdf.js groups spans: the text layer's rules size and stretch the spans inside it as its own.
  holder.className = 'markedContent';
  holder.setAttribute(SCAN, '');
  // The page's own text, if any, ends its line before the words of its pictures.
  if ((layer.textContent ?? '').trim() !== '') holder.append(document.createElement('br'));
  scan.lines.forEach((line, lineAt) => {
    line.forEach((word, wordAt) => {
      const next = line[wordAt + 1];
      const text = next === undefined ? word.text : `${word.text} `;
      const size = word.box[3] * upright.height;
      const width = (next === undefined ? word.box[2] : Math.max(word.box[2], next.box[0] - word.box[0])) * upright.width;
      const [left, top] = unturnPoint(word.box[0], word.box[1], turn);
      const natural = widthOf(text, size);
      const span = document.createElement('span');
      span.textContent = text;
      span.style.left = `${left * 100}%`;
      span.style.top = `${top * 100}%`;
      if (turn !== 0) span.style.setProperty('--rotate', `${-turn}deg`);
      span.style.fontFamily = 'sans-serif';
      span.style.setProperty('--font-height', `${size}px`);
      if (natural > 0) span.style.setProperty('--scale-x', String(width / natural));
      if (word.unsure) span.setAttribute(UNSURE, '');
      holder.append(span);
    });
    if (lineAt < scan.lines.length - 1) holder.append(document.createElement('br'));
  });
  layer.insertBefore(holder, layer.querySelector(':scope > .endOfContent'));
}
/** Whether a text layer holds the words of a scan already. */
export const hasScan = (layer: Element): boolean => layer.querySelector(`:scope > [${SCAN}]`) !== null;
/** Whether a span of a text layer is a word of a scan. */
export const inScan = (span: Element): boolean => span.parentElement?.hasAttribute(SCAN) === true;
/** The word of a scan under a point, as a range over its letters (without the space after it), or null off every word of a scan. */
export function scanWordAt(x: number, y: number): Range | null {
  for (const element of document.elementsFromPoint(x, y)) {
    if (!(element instanceof HTMLSpanElement) || !inScan(element)) continue;
    const text = element.firstChild;
    if (!(text instanceof Text)) continue;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.data.trimEnd().length);
    return range;
  }
  return null;
}
/** Whether a range holds some letter of an element, not only a point at its edge. */
const covers = (range: Range, element: Element): boolean => {
  if (!range.intersectsNode(element)) return false;
  const shared = document.createRange();
  shared.selectNodeContents(element);
  if (range.compareBoundaryPoints(Range.START_TO_START, shared) > 0) shared.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, shared) < 0) shared.setEnd(range.endContainer, range.endOffset);
  return shared.toString().trim() !== '';
};
/** The words of a scan a range covers, as read, and whether it is one word Meng was not sure of. Null for a range that starts outside the words of a scan. */
export function scanRead(range: Range): { read: string; unsure: boolean } | null {
  const start = range.startContainer;
  const holder = (start instanceof Element ? start : start.parentElement)?.closest(`[${SCAN}]`);
  if (holder == null) return null;
  const read = range.toString().trim();
  if (read === '') return null;
  const one = !/\s/u.test(read);
  const unsure = one && [...holder.querySelectorAll(`[${UNSURE}]`)].some((span) => covers(range, span));
  return { read, unsure };
}
