import type { NoteColor, PdfNote } from './notes.ts';
import { FILLS, NOTE_COLORS } from './notes.ts';

/** The author Meng writes on the highlights it saves into a PDF file. Readers such as Preview and Acrobat show it beside each comment,
 *  and Meng knows its own highlights by it when the file opens again. */
export const NOTE_AUTHOR = 'Meng';

/** One of Meng's highlights as the file holds it: the annotation and its comment popup (`ref`, `popupRef`), the page,
 *  the color, the note, and the boxes it covers in PDF points (`quads`, eight numbers a box). */
export interface FileNote { ref: string; popupRef: string | null; pageIndex: number; color: NoteColor; note: string; quads: number[] }
/** A highlight to write: its boxes in PDF points and the rectangle around them. */
export interface Written { pageIndex: number; color: NoteColor; note: string; quads: number[]; rect: [number, number, number, number] }

export const rgbOf = (color: NoteColor): [number, number, number] => {
  const hex = FILLS[color];
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
};
/** The Meng color nearest a highlight's color in the file. */
export function colorOf(rgb: ArrayLike<number> | null | undefined): NoteColor {
  if (rgb === null || rgb === undefined || rgb.length < 3) return 'yellow';
  let best: NoteColor = 'yellow';
  let distance = Number.POSITIVE_INFINITY;
  for (const color of NOTE_COLORS) {
    const [r, g, b] = rgbOf(color);
    const far = (r - rgb[0]!) ** 2 + (g - rgb[1]!) ** 2 + (b - rgb[2]!) ** 2;
    if (far < distance) {
      distance = far;
      best = color;
    }
  }
  return best;
}

type Box = { left: number; top: number; right: number; bottom: number };
/** The boxes of a highlight on screen (CSS pixels from the page's top left corner, at scale 1) as PDF quad points: top left, top right,
 *  bottom left, bottom right, in the order pdf.js and Acrobat read them. `toPdf` turns a point of the page into PDF points. */
export function quadsOf(boxes: readonly Box[], toPdf: (x: number, y: number) => [number, number]): Pick<Written, 'quads' | 'rect'> | null {
  const quads: number[] = [];
  let rect: [number, number, number, number] | null = null;
  for (const box of boxes) {
    if (box.right - box.left < 0.5 || box.bottom - box.top < 0.5) continue;
    const corners = [toPdf(box.left, box.top), toPdf(box.right, box.top), toPdf(box.left, box.bottom), toPdf(box.right, box.bottom)];
    for (const [x, y] of corners) {
      quads.push(x, y);
      rect = rect === null ? [x, y, x, y] : [Math.min(rect[0], x), Math.min(rect[1], y), Math.max(rect[2], x), Math.max(rect[3], y)];
    }
  }
  return rect === null ? null : { quads, rect };
}
/** Whether a point in PDF points lies inside one of the boxes of `quads` (any order of the four corners). */
export function inQuads(x: number, y: number, quads: ArrayLike<number>): boolean {
  for (let at = 0; at + 8 <= quads.length; at += 8) {
    const xs = [quads[at]!, quads[at + 2]!, quads[at + 4]!, quads[at + 6]!];
    const ys = [quads[at + 1]!, quads[at + 3]!, quads[at + 5]!, quads[at + 7]!];
    if (x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys)) return true;
  }
  return false;
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** What the file would need to hold for these notes. Two lists with the same signature write the same highlights. */
export const signatureOf = (notes: readonly PdfNote[]): string =>
  JSON.stringify(notes.map((one) => [one.pageIndex, squash(one.anchor.exact), one.color, one.note.trim()]).sort());
/** A highlight read from the file that Meng already holds: the same text on the same page. */
export const sameNote = (a: Pick<PdfNote, 'pageIndex' | 'anchor'>, b: Pick<PdfNote, 'pageIndex' | 'anchor'>): boolean =>
  a.pageIndex === b.pageIndex && squash(a.anchor.exact) === squash(b.anchor.exact);

/** What this device knows of a file's highlights in the file itself: the signature of the notes last written into it. */
export interface PdfFileState { saved: string }
export const fileKey = (fingerprint: string): string => `pdfFile:${fingerprint}`;
export const fileStateOf = (stored: unknown): PdfFileState | null =>
  typeof stored === 'object' && stored !== null && typeof (stored as { saved?: unknown }).saved === 'string' ? { saved: (stored as PdfFileState).saved } : null;
