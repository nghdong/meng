import type { PageScan } from './scan-text.ts';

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

/** Draws `scan` into `layer`, the text layer of a page `page` CSS pixels big at scale 1 in its own orientation, in place of what was drawn before. */
export function layScan(layer: HTMLElement, scan: PageScan, page: { width: number; height: number }): void {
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
      const size = word.box[3] * page.height;
      const width = (next === undefined ? word.box[2] : Math.max(word.box[2], next.box[0] - word.box[0])) * page.width;
      const natural = widthOf(text, size);
      const span = document.createElement('span');
      span.textContent = text;
      span.style.left = `${word.box[0] * 100}%`;
      span.style.top = `${word.box[1] * 100}%`;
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
/** The word of a scan under a point, as a range over its letters (without the space after it), or null off every word of a scan. */
export function scanWordAt(x: number, y: number): Range | null {
  for (const element of document.elementsFromPoint(x, y)) {
    if (!(element instanceof HTMLSpanElement) || element.parentElement?.hasAttribute(SCAN) !== true) continue;
    const text = element.firstChild;
    if (!(text instanceof Text)) continue;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.data.trimEnd().length);
    return range;
  }
  return null;
}
