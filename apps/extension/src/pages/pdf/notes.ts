import type { TextQuoteAnchor } from '@meng/domain';

/** The highlight colors, all fills, so none looks like Meng's underline. */
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'pink'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
/** The four washes of Meng 2 (yellow, jade, sky, salmon) as they look on white. The bands of a highlight multiply with the page under them
 *  (`viewer.css`), so the page's own text stays black under them, and none reads as Meng's underline. */
export const FILLS: Record<NoteColor, string> = { yellow: '#ffe48c', green: '#c2d6d0', blue: '#c9ddf7', pink: '#facdc1' };
/** A highlight on one page of a PDF file, with an optional note. Kept on this device only, under the file's fingerprint (`notesKey`).
 *  `start` is where the quote began in the page text when it was made, to sort the highlights of a page. */
export interface PdfNote { id: string; pageIndex: number; start: number; anchor: TextQuoteAnchor; color: NoteColor; note: string; createdAt: number }

export const notesKey = (fingerprint: string): string => `pdfNotes:${fingerprint}`;

const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
/** Reads what a version of the viewer stored. An entry it cannot read is dropped, and a color this version does not know is shown yellow. */
export function notesOf(stored: unknown): PdfNote[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((one: unknown): PdfNote[] => {
    if (typeof one !== 'object' || one === null) return [];
    const { id, pageIndex, start, anchor, color, note, createdAt } = one as Record<string, unknown>;
    const quote = anchor as Partial<TextQuoteAnchor> | null | undefined;
    if (!isText(id) || !isCount(pageIndex) || typeof quote !== 'object' || quote === null || !isText(quote.exact) || quote.exact === '') return [];
    return [{
      id, pageIndex, start: isCount(start) ? start : 0,
      anchor: { exact: quote.exact, prefix: isText(quote.prefix) ? quote.prefix : '', suffix: isText(quote.suffix) ? quote.suffix : '' },
      color: (NOTE_COLORS as readonly unknown[]).includes(color) ? color as NoteColor : 'yellow',
      note: isText(note) ? note : '',
      createdAt: typeof createdAt === 'number' ? createdAt : 0,
    }];
  }).sort(inReadingOrder);
}
export const inReadingOrder = (a: PdfNote, b: PdfNote): number => a.pageIndex - b.pageIndex || a.start - b.start;

/** A highlight made over others takes their place: one highlight over all their text (`made` already spans it), in the color just picked,
 *  with each of their notes, in reading order, and the age of the oldest. */
export function joinNotes(made: PdfNote, covered: readonly PdfNote[]): PdfNote {
  if (covered.length === 0) return made;
  const notes = [...covered].sort(inReadingOrder).map((one) => one.note.trim()).filter((text) => text !== '');
  return { ...made, note: [made.note.trim(), ...notes].filter((text) => text !== '').join('\n\n'), createdAt: Math.min(made.createdAt, ...covered.map((one) => one.createdAt)) };
}

export interface Rect { left: number; top: number; right: number; bottom: number }
/** The rectangles of a highlight's text joined into one per line, so the gaps a PDF leaves between the words of a justified line are filled too.
 *  Two rectangles in a row join when they overlap across the line by half the smaller one and stand no further apart along it than one and a half
 *  times the line's height. Text that runs down the page (a page turned 90°), told by rectangles mostly taller than wide, joins the same way along
 *  the other axis. */
export function lineBoxes(rects: readonly Rect[]): Rect[] {
  const join = (down: boolean): Rect[] => {
    const lines: Rect[] = [];
    for (const rect of rects) {
      if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) continue;
      const last = lines[lines.length - 1];
      if (last !== undefined) {
        const [a0, a1, b0, b1] = down ? [last.left, last.right, rect.left, rect.right] : [last.top, last.bottom, rect.top, rect.bottom];
        const [c0, c1, d0, d1] = down ? [last.top, last.bottom, rect.top, rect.bottom] : [last.left, last.right, rect.left, rect.right];
        const across = Math.min(a1, b1) - Math.max(a0, b0);
        const gap = Math.max(d0 - c1, c0 - d1, 0);
        if (across >= Math.min(a1 - a0, b1 - b0) / 2 && gap <= 1.5 * Math.max(a1 - a0, b1 - b0)) {
          lines[lines.length - 1] = { left: Math.min(last.left, rect.left), top: Math.min(last.top, rect.top), right: Math.max(last.right, rect.right), bottom: Math.max(last.bottom, rect.bottom) };
          continue;
        }
      }
      lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
    return lines;
  };
  const tall = rects.filter((rect) => rect.bottom - rect.top > 1.5 * (rect.right - rect.left)).length;
  const wide = rects.filter((rect) => rect.right - rect.left > 1.5 * (rect.bottom - rect.top)).length;
  return join(tall > wide);
}
