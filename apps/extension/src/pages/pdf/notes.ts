import type { TextQuoteAnchor } from '@meng/domain';

/** The highlight colors, all fills, so none looks like Meng's underline. */
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'pink'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
/** The four washes of Meng 2 (yellow, jade, sky, salmon) as they look on white. The text layer multiplies with the page under it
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
