import type { TextQuoteAnchor } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { copiesOf, findQuote, indexText, rangeOf } from '../../content/surface.ts';
import type { FileNote, FoundNote, SaveGuard, Written } from './file-notes.ts';
import { NOTE_AUTHOR, colorOf, inQuads, isMengColor, quadsOf, rgbOf, signedToEnd } from './file-notes.ts';
import type { PdfNote, ReadNote } from './notes.ts';
import { piecesOf, rejoin } from './notes.ts';
import { pdfWorker } from './worker.ts';

/** The same options the viewer's text layer reads the page with (`TEXT_OPTIONS` of the engine), so the text and its offsets agree. */
const TEXT_OPTIONS = { includeMarkedContent: true, disableNormalization: true };

/** Opens a copy of the bytes apart from the viewer, for reading or writing the file. Null for a file locked with a password or one pdf.js cannot read. */
export async function headless(bytes: Uint8Array): Promise<{ doc: PDFDocumentProxy; close: () => void } | null> {
  const loading = pdfjs.getDocument({ data: bytes.slice(), worker: pdfWorker(), verbosity: pdfjs.VerbosityLevel.ERRORS });
  loading.onPassword = () => { void loading.destroy(); };
  const doc = await loading.promise.catch(() => null);
  return doc === null ? null : { doc, close: () => { void loading.destroy(); } };
}

/** The file's fingerprint, read without the viewer, before it shows the file. */
export async function fingerprintOf(bytes: Uint8Array): Promise<string | null> {
  const open = await headless(bytes);
  if (open === null) return null;
  open.close();
  return open.doc.fingerprints[0] ?? null;
}

/** What stands in the way of writing the notes into the file (`bytes`, open as `doc`) where it is. */
export async function guardOf(doc: PDFDocumentProxy, bytes: Uint8Array): Promise<SaveGuard> {
  const allowed = await doc.getPermissions().catch(() => null);
  if (allowed !== null && !allowed.has(pdfjs.PermissionFlag.MODIFY_ANNOTATIONS)) return 'barred';
  return signedToEnd(bytes) ? 'signed' : 'none';
}

type Annotation = { id?: string; subtype?: string; titleObj?: { str?: string }; contentsObj?: { str?: string }; color?: ArrayLike<number> | null; quadPoints?: ArrayLike<number> | null; popupRef?: string | null };
/** Meng's own highlights in the file: those whose author is `NOTE_AUTHOR`, in one of Meng's colors. Null when the file cannot be read this way (locked with a password). */
export async function scanFile(bytes: Uint8Array): Promise<{ fingerprint: string; notes: FileNote[] } | null> {
  const open = await headless(bytes);
  if (open === null) return null;
  const { doc } = open;
  try {
    const notes: FileNote[] = [];
    for (let number = 1; number <= doc.numPages; number++) {
      const annotations = await (await doc.getPage(number)).getAnnotations() as Annotation[];
      for (const one of annotations) {
        if (one.subtype !== 'Highlight' || one.titleObj?.str !== NOTE_AUTHOR || !isMengColor(one.color) || typeof one.id !== 'string' || one.quadPoints == null) continue;
        notes.push({ ref: one.id, popupRef: one.popupRef ?? null, pageIndex: number - 1, color: colorOf(one.color), note: one.contentsObj?.str ?? '', quads: [...Array.from(one.quadPoints)] });
      }
    }
    return { fingerprint: doc.fingerprints[0] ?? '', notes };
  } finally {
    open.close();
  }
}

/** The shape pdf.js draws for a highlight: one polygon a box, around its corners in turn (quad points hold them top left, top right, bottom left, bottom right). */
const outlinesOf = (quads: readonly number[]): Float32Array[] => {
  const shapes: Float32Array[] = [];
  for (let at = 0; at + 8 <= quads.length; at += 8) {
    const [x1, y1, x2, y2, x3, y3, x4, y4] = quads.slice(at, at + 8) as [number, number, number, number, number, number, number, number];
    shapes.push(new Float32Array([x1, y1, x2, y2, x4, y4, x3, y3]));
  }
  return shapes;
};
/** pdf.js writes only the entries of `annotationStorage` whose key starts with its editors' prefix. */
const EDITOR = 'pdfjs_internal_editor_meng_';

/** The file with Meng's old highlights (`remove`) taken out and `add` written in, each with its note as the comment. pdf.js appends the change
 *  to the end of the file, so every byte the file had stays as it was. */
export async function rewrite(bytes: Uint8Array, remove: readonly FileNote[], add: readonly Written[]): Promise<Uint8Array> {
  const open = await headless(bytes);
  if (open === null) throw { code: 'viewer_save_locked' };
  const { doc } = open;
  try {
    const storage = doc.annotationStorage;
    for (const old of remove) {
      storage.setValue(`${EDITOR}remove_${old.ref}`, { annotationType: pdfjs.AnnotationEditorType.HIGHLIGHT, id: old.ref, pageIndex: old.pageIndex, deleted: true, popupRef: old.popupRef ?? '' });
    }
    add.forEach((one, at) => {
      const [, y1, x2, y2] = one.rect;
      storage.setValue(`${EDITOR}add_${at}`, {
        annotationType: pdfjs.AnnotationEditorType.HIGHLIGHT, color: rgbOf(one.color), opacity: 1, thickness: 12,
        quadPoints: new Float32Array(one.quads), outlines: outlinesOf(one.quads), rect: one.rect,
        pageIndex: one.pageIndex, rotation: 0, structTreeParentId: null, isCopy: false, id: null, user: NOTE_AUTHOR,
        ...(one.note.trim() === '' ? {} : { popup: { contents: one.note.trim(), rect: [x2, y1, x2 + 200, Math.max(y2, y1 + 80)] } }),
      } as never);
    });
    return await doc.saveDocument();
  } finally {
    open.close();
  }
}

/** A page's text layer built off screen at scale 1, as the viewer builds it, to measure where a quote sits on the page. */
async function layOut(doc: PDFDocumentProxy, pageIndex: number) {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const holder = document.createElement('div');
  holder.style.cssText = `position:fixed;left:-100000px;top:0;width:${viewport.width}px;height:${viewport.height}px;visibility:hidden;pointer-events:none;--scale-factor:1;--user-unit:1;--total-scale-factor:1`;
  holder.setAttribute('aria-hidden', 'true');
  const box = document.createElement('div');
  box.className = 'textLayer';
  holder.append(box);
  document.body.append(holder);
  const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(TEXT_OPTIONS), container: box, viewport });
  await layer.render();
  const index = indexText(box);
  const origin = box.getBoundingClientRect();
  const toPdf = (x: number, y: number): [number, number] => viewport.convertToPdfPoint(x, y) as [number, number];
  return { index, origin, toPdf, done: () => { layer.cancel(); holder.remove(); } };
}

/** Where each note sits on its pages, ready to write (`written`, one highlight a page, the note on the last), and the notes that found their place on
 *  every page they cover (`placed`). A note whose quote is no longer found is left out. */
export async function placeNotes(doc: PDFDocumentProxy, notes: readonly PdfNote[]): Promise<{ written: Written[]; placed: PdfNote[] }> {
  const pieces = notes.flatMap((note) => {
    const all = piecesOf(note);
    return all.map((piece, at) => ({ note, piece, last: at === all.length - 1 }));
  });
  const found = new Map<PdfNote, Written[]>();
  const missed = new Set<PdfNote>();
  for (const pageIndex of [...new Set(pieces.map((one) => one.piece.pageIndex))].sort((a, b) => a - b)) {
    const here = pieces.filter((one) => one.piece.pageIndex === pageIndex);
    if (pageIndex >= doc.numPages) {
      for (const one of here) missed.add(one.note);
      continue;
    }
    const page = await layOut(doc, pageIndex);
    try {
      for (const { note, piece, last } of here) {
        const at = findQuote(page.index.text, { anchor: piece.anchor, sentence: '', forms: [], near: piece.start });
        const range = at === null ? null : rangeOf(page.index, at[0], at[1]);
        const boxes = range === null ? [] : [...range.getClientRects()].map((rect) => ({ left: rect.left - page.origin.left, top: rect.top - page.origin.top, right: rect.right - page.origin.left, bottom: rect.bottom - page.origin.top }));
        const place = range === null ? null : quadsOf(boxes, page.toPdf);
        if (place === null) {
          missed.add(note);
          continue;
        }
        found.set(note, [...(found.get(note) ?? []), { pageIndex, color: note.color, note: last ? note.note : '', ...place }]);
      }
    } finally {
      page.done();
    }
  }
  const placed = notes.filter((note) => found.has(note) && !missed.has(note));
  return { written: placed.flatMap((note) => found.get(note)!), placed };
}

/** Meng's highlights read back from a file as notes: the text under each one's boxes, with its color and comment. The two halves of a highlight over a
 *  page break are one note again (`rejoin`). `copies`: where the page holds the same text. */
export async function readNotes(doc: PDFDocumentProxy, found: readonly FileNote[], now: number): Promise<FoundNote[]> {
  const notes: ReadNote[] = [];
  const copies = new Map<string, number[]>();
  const letters = (text: string): number => text.match(/\p{L}/gu)?.length ?? 0;
  for (const pageIndex of [...new Set(found.map((one) => one.pageIndex))].sort((a, b) => a - b)) {
    if (pageIndex >= doc.numPages) continue;
    const page = await layOut(doc, pageIndex);
    try {
      const { index } = page;
      // The centre of each character, in PDF points.
      const centres: ([number, number] | null)[] = [];
      for (let node = 0; node < index.nodes.length; node++) {
        const text = index.nodes[node]!;
        for (let offset = 0; offset < text.length; offset++) {
          const range = document.createRange();
          range.setStart(text, offset);
          range.setEnd(text, offset + 1);
          const rect = range.getBoundingClientRect();
          centres[index.starts[node]! + offset] = rect.width === 0 ? null : page.toPdf((rect.left + rect.right) / 2 - page.origin.left, (rect.top + rect.bottom) / 2 - page.origin.top);
        }
      }
      for (const one of found.filter((note) => note.pageIndex === pageIndex)) {
        let from = -1;
        let to = -1;
        centres.forEach((centre, at) => {
          if (centre === null || centre === undefined || !inQuads(centre[0], centre[1], one.quads)) return;
          if (from === -1) from = at;
          to = at + 1;
        });
        if (from === -1) continue;
        const anchor: TextQuoteAnchor = {
          exact: index.text.slice(from, to).trim(),
          prefix: index.text.slice(Math.max(0, from - LIMITS.anchorContext), from),
          suffix: index.text.slice(to, to + LIMITS.anchorContext),
        };
        if (anchor.exact === '') continue;
        const id = crypto.randomUUID();
        copies.set(id, copiesOf(index.text, anchor));
        notes.push({ id, pageIndex, start: from, anchor, color: one.color, note: one.note, createdAt: now, lead: letters(index.text.slice(0, from)), trail: letters(index.text.slice(to)) });
      }
    } finally {
      page.done();
    }
  }
  return rejoin(notes).map((note) => ({ note, copies: copies.get(note.id)! }));
}
