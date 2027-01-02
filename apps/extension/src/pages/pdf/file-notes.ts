import { findQuote } from '../../content/surface.ts';
import type { NoteColor, PdfNote } from './notes.ts';
import { FILLS, NOTE_COLORS, piecesOf } from './notes.ts';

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
/** Whether a highlight's color in the file is one of the colors Meng writes. With the author, it tells Meng's own highlights from those of a person
 *  who happens to be called Meng. pdf.js reads the color back rounded, so a step or two off still counts. */
export function isMengColor(rgb: ArrayLike<number> | null | undefined): boolean {
  if (rgb === null || rgb === undefined || rgb.length < 3) return false;
  return NOTE_COLORS.some((color) => rgbOf(color).every((part, at) => Math.abs(part - rgb[at]!) <= 2));
}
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
/** What the file would need to hold for these notes. Two lists with the same signature write the same highlights. A highlight over a page break is
 *  written as one highlight a page, its note on the last (`placeNotes`). */
export const signatureOf = (notes: readonly PdfNote[]): string =>
  JSON.stringify(notes.flatMap((one) => {
    const pieces = piecesOf(one);
    return pieces.map((piece, at) => [piece.pageIndex, squash(piece.anchor.exact), one.color, at === pieces.length - 1 ? one.note.trim() : '', piece.start]);
  }).sort());
/** A highlight read from the file, with the text of its page and where that holds the same words (`copiesOf`). */
export interface FoundNote { note: PdfNote; text: string; copies: readonly number[] }
const nearest = (places: readonly number[], to: number): number => places.reduce((best, one) => (Math.abs(one - to) < Math.abs(best - to) ? one : best), places[0] ?? 0);
/** Whether a highlight that began at `start` is on the same copy of its text as the one read. On a page that holds the text once it always is, so a text
 *  whose offsets shifted since tells nothing apart. */
const sameCopy = ({ note, copies }: FoundNote, start: number): boolean => nearest(copies, note.start) === nearest(copies, start);
/** A highlight read from the file that Meng already holds: the same text at the same place of the same page. */
export const sameNote = (read: FoundNote, held: Pick<PdfNote, 'pageIndex' | 'anchor' | 'start'>): boolean =>
  read.note.pageIndex === held.pageIndex && squash(read.note.anchor.exact) === squash(held.anchor.exact) && sameCopy(read, held.start);

/** Why a file is not written in place: `signed`, a digital signature covers it as it is (`signedToEnd`), so the notes go to a new file;
 *  `barred`, its permissions forbid adding notes, so they stay on this device; `none`, nothing stands in the way. */
export type SaveGuard = 'signed' | 'barred' | 'none';

/** What this device knows of a file's highlights in the file itself: the signature of the notes it last wrote into it or found in it. */
export interface PdfFileState { saved: string }
export const fileKey = (fingerprint: string): string => `pdfFile:${fingerprint}`;
export const fileStateOf = (stored: unknown): PdfFileState | null =>
  typeof stored === 'object' && stored !== null && typeof (stored as { saved?: unknown }).saved === 'string' ? { saved: (stored as PdfFileState).saved } : null;
/** What `signatureOf` wrote of each highlight. An earlier version wrote no place (`start`). */
type Entry = [pageIndex: unknown, text: unknown, color: unknown, note: unknown, start?: unknown];
function entriesOf(state: PdfFileState | null): Entry[] {
  if (state === null) return [];
  try {
    const entries: unknown = JSON.parse(state.saved);
    return Array.isArray(entries) ? entries.filter((entry): entry is Entry => Array.isArray(entry)) : [];
  } catch {
    return [];
  }
}
/** Where an earlier version, which searched without the saved start, drew a highlight and wrote it into the file. */
const firstPlace = (text: string, { anchor }: PdfNote): number | null => findQuote(text, { anchor, sentence: '', forms: [] })?.[0] ?? null;

/** The highlights read from a file (`read`) beside those this device has (`have`) and what it last knew of the file (`state`). `notes`: what the device has
 *  from now on; `changed`: whether that differs from `have`; `holds`: what the file holds, in this device's words where it has them.
 *  A highlight this device knew in the file and dropped since is not taken back in.
 *  An earlier version wrote a highlight on the first copy of its text, whichever it was made on. Read there while this device has it on another copy, it is no
 *  second highlight, and the file waits for the next save. Had here on the first copy, as read from such a file, while the file now holds it on another, it
 *  moves there. What tells that the two are one is the text, the color and a note, or that this device knew it in the file before places were written.
 *  In doubt a highlight is taken in: one too many can be deleted, one left out is gone from the file with the next save. */
export function learnNotes(read: readonly FoundNote[], have: readonly PdfNote[], state: PdfFileState | null): { notes: PdfNote[]; changed: boolean; holds: PdfNote[] } {
  const entries = entriesOf(state);
  const keyOf = ({ pageIndex, anchor }: PdfNote): string => JSON.stringify([pageIndex, squash(anchor.exact)]);
  const entriesFor = (note: PdfNote): Entry[] => entries.filter((entry) => entry[0] === note.pageIndex && entry[1] === squash(note.anchor.exact));
  const unread = new Set(have.filter((held) => !read.some((one) => sameNote(one, held))));
  const moved = new Map<PdfNote, PdfNote>();
  const left: FoundNote[] = [];
  /** How many highlights of a text on a page are matched, each of which an entry without a place may stand for. */
  const matched = new Map<string, number>();
  for (const one of read) {
    const { note, text, copies } = one;
    const key = keyOf(note);
    const known = entriesFor(note);
    const match = (): void => { matched.set(key, (matched.get(key) ?? 0) + 1); };
    if (have.some((held) => sameNote(one, held))) {
      match();
      continue;
    }
    if (known.some((entry) => typeof entry[4] === 'number' && sameCopy(one, entry[4]))) continue;
    const words = note.note.trim();
    const alike = [...unread].filter((held) => keyOf(held) === key && held.color === note.color && held.note.trim() === words);
    const entry = known.filter((each) => each[2] === note.color && each[3] === words);
    const unplaced = entry.some((each) => typeof each[4] !== 'number');
    const astray = alike.find((held) => {
      const drawn = words !== '' || unplaced ? firstPlace(text, held) : null;
      return drawn !== null && sameCopy(one, drawn);
    });
    const first = firstPlace(text, note);
    const behind = astray ?? alike.find((held) => {
      const at = nearest(copies, held.start);
      return first !== null && at === nearest(copies, first) && (unplaced || (words !== '' && entry.some((each) => nearest(copies, each[4] as number) === at)));
    });
    if (behind === undefined) {
      left.push(one);
      continue;
    }
    match();
    unread.delete(behind);
    if (astray === undefined) moved.set(behind, { ...behind, start: note.start, anchor: note.anchor });
  }
  // Entries without a place say how many highlights of a text the file held, not which. With more left than they stand for, one is new, and none is left out.
  const fresh = left.filter(({ note }) => {
    const key = keyOf(note);
    const dropped = entriesFor(note).filter((entry) => typeof entry[4] !== 'number').length - (matched.get(key) ?? 0);
    return left.filter((other) => keyOf(other.note) === key).length > dropped;
  });
  const notes = [...have.map((held) => moved.get(held) ?? held), ...fresh.map((one) => one.note)];
  const holds = read.map((one) => {
    const same = notes.find((held) => sameNote(one, held));
    return same === undefined ? one.note : { ...same, color: one.note.color, note: one.note.note };
  });
  return { notes, changed: fresh.length + moved.size > 0, holds };
}

/** Whether two files hold the same bytes. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const words = a.length >> 2;
    const left = new Uint32Array(a.buffer, a.byteOffset, words);
    const right = new Uint32Array(b.buffer, b.byteOffset, words);
    for (let at = 0; at < words; at++) if (left[at] !== right[at]) return false;
    for (let at = words << 2; at < a.length; at++) if (a[at] !== b[at]) return false;
    return true;
  }
  for (let at = 0; at < a.length; at++) if (a[at] !== b[at]) return false;
  return true;
}

const BYTE_RANGE = [...'/ByteRange'].map((char) => char.charCodeAt(0));
/** Some bytes left after a signed part still count as signed: a file copied around may gain a line break at its end. */
const SIGNED_SLACK = 32;
/** Whether a digital signature covers the file as it is: a `/ByteRange` that reaches its end. Writing anything after it would make readers
 *  report the signature as broken, while a file already changed after its signing (a copy Meng saved, say) has nothing left to keep.
 *  A signature dictionary is never compressed, because the signer writes its bytes in place, so reading the raw bytes finds it. */
export function signedToEnd(bytes: Uint8Array): boolean {
  const ascii = new TextDecoder('latin1');
  for (let at = bytes.indexOf(BYTE_RANGE[0]!); at !== -1; at = bytes.indexOf(BYTE_RANGE[0]!, at + 1)) {
    if (!BYTE_RANGE.every((code, step) => bytes[at + step] === code)) continue;
    const numbers = /^\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(ascii.decode(bytes.subarray(at + BYTE_RANGE.length, at + BYTE_RANGE.length + 80)));
    if (numbers === null) continue;
    const end = Number(numbers[3]) + Number(numbers[4]);
    if (end >= bytes.length - SIGNED_SLACK) return true;
  }
  return false;
}
