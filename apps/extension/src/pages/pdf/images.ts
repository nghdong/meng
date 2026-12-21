/** Where a PDF page paints pictures, read from its operator list, and whether the page is a picture with no text to look up (a scan): what Meng PDF reads
 *  with Tesseract (`scanTargets`). */

/** The operator codes this module reads, as `pdfjs.OPS` numbers them. Passed in, so the module needs no pdf.js. */
export interface ImageOps {
  save: number; restore: number; transform: number; formBegin: number; formEnd: number;
  /** One picture drawn in the unit square of the current matrix. */
  single: readonly number[];
  /** Several pictures at once (groups, repeats): where each lands is not read, so the whole page counts. */
  many: readonly number[];
}
/** A rectangle in the page's own units: x1 < x2, y1 < y2. */
export type Box = [x1: number, y1: number, x2: number, y2: number];
type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const isMatrix = (value: unknown): value is Matrix =>
  (Array.isArray(value) || ArrayBuffer.isView(value)) && (value as ArrayLike<unknown>).length === 6 && Array.from(value as ArrayLike<unknown>).every((one) => typeof one === 'number' && Number.isFinite(one));
const unitBox = (m: Matrix): Box => {
  const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
  const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** The boxes of the pictures a page paints, in the page's units (its `view`), clipped to `page`. An operator list cut short or with
 *  arguments of an unknown shape gives the boxes read so far. */
export function imageBoxes(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: ImageOps, page: Box): Box[] {
  const boxes: Box[] = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  for (let index = 0; index < fnArray.length; index++) {
    const op = fnArray[index]!;
    const args = argsArray[index];
    if (op === ops.save) stack.push(ctm);
    else if (op === ops.restore) ctm = stack.pop() ?? ctm;
    else if (op === ops.transform) {
      if (isMatrix(args)) ctm = multiply(ctm, args);
    } else if (op === ops.formBegin) {
      stack.push(ctm);
      const matrix = Array.isArray(args) ? args[0] : null;
      if (isMatrix(matrix)) ctm = multiply(ctm, matrix);
    } else if (op === ops.formEnd) ctm = stack.pop() ?? ctm;
    else if (ops.single.includes(op)) boxes.push(unitBox(ctm));
    else if (ops.many.includes(op)) boxes.push([...page]);
  }
  return boxes.flatMap((box): Box[] => {
    const clipped: Box = [Math.max(box[0], page[0]), Math.max(box[1], page[1]), Math.min(box[2], page[2]), Math.min(box[3], page[3])];
    return clipped[2] - clipped[0] > 2 && clipped[3] - clipped[1] > 2 ? [clipped] : [];
  });
}

/** The pictures of a page, as shares of its rendered box (0 to 1 from its top left corner, with its rotation), and whether its text holds nothing
 *  to look up (`textless`), null while that text is not read yet. */
export interface Pictures { boxes: Box[]; textless: boolean | null }
/** A page with no text to look up that paints a picture: a scan, or a photo of a page. */
export const isPicturePage = (pictures: Pictures): boolean => pictures.textless === true && pictures.boxes.length > 0;
/** What a point (shares of the page's box) is on: a page that is a picture (`page`), a picture on a page that has text (`image`), or neither.
 *  On a page with text, a picture covering most of the page is its background and a tiny one an icon or a rule; neither counts. */
export function pictureAt(pictures: Pictures, x: number, y: number): 'page' | 'image' | null {
  if (isPicturePage(pictures)) return 'page';
  if (pictures.textless !== false) return null;
  return pictures.boxes.some((box) => isFigure(box) && x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) ? 'image' : null;
}
/** A picture (shares of the page) that is a figure of a page with text: not its background, which covers most of it, nor an icon or a rule. */
export const isFigure = (box: Box): boolean => {
  const area = (box[2] - box[0]) * (box[3] - box[1]);
  return area >= 0.02 && area <= 0.8;
};

/** A page's text read ahead (`textOfContent`) holds nothing to look up: no letter, or only a stray few, such as a page number or a scanner's stamp. */
export const textless = (text: string): boolean => (text.match(/\p{L}/gu)?.length ?? 0) < 3;
