import { LINE_CONFIDENCE, SURE_WORD, WORD_CONFIDENCE } from '../ocr-read.ts';
import type { ReadBlock } from '../ocr-read.ts';

/** The text Meng PDF reads in the pictures of a page (a scan, a photo of a page, a figure on a page of text), on this device, with Tesseract. */

/** A rectangle as shares of a page: left, top, width, height, 0 to 1. */
export type ShareBox = [left: number, top: number, width: number, height: number];
/** A page's `/Rotate`: how far a PDF reader turns it, clockwise, to show it upright. */
export type Turn = 0 | 90 | 180 | 270;
export const turnOf = (rotate: number): Turn => ((((Math.round(rotate / 90) * 90) % 360) + 360) % 360) as Turn;
/** A point of the page unturned (as pdf.js lays out its text layer, before `/Rotate`) on the page turned upright by `turn`, both as shares. */
export function turnPoint(x: number, y: number, turn: Turn): [number, number] {
  if (turn === 90) return [1 - y, x];
  if (turn === 180) return [1 - x, 1 - y];
  if (turn === 270) return [y, 1 - x];
  return [x, y];
}
/** The way back: a point of the page upright on the page unturned. */
export function unturnPoint(x: number, y: number, turn: Turn): [number, number] {
  if (turn === 90) return [y, 1 - x];
  if (turn === 180) return [1 - x, 1 - y];
  if (turn === 270) return [1 - y, x];
  return [x, y];
}
/** A box of the page unturned as the box it covers on the page upright. */
export function turnBox(box: ShareBox, turn: Turn): ShareBox {
  const [x1, y1] = turnPoint(box[0], box[1], turn);
  const [x2, y2] = turnPoint(box[0] + box[2], box[1] + box[3], turn);
  return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
}
/** A word read, its box on the page upright (`PageScan.turn`), and whether Tesseract was not sure of it (`unsure`): such a word is kept, so it can be selected and looked up,
 *  and drawn as such only when the reader asks for it ("Hiện chữ mờ"). */
export interface ScanWord { text: string; box: ShareBox; unsure: boolean }
/** The words of a page's pictures, line by line. No line: the pictures held nothing Meng could read. `turn`: the page's `/Rotate` when it was read, the
 *  turn that shows it upright, where its words were read and their boxes stand; none is 0. */
export interface PageScan { lines: ScanWord[][]; turn?: Turn }

/** Under this confidence a word kept is marked unsure. Measured on the spike's scans (20/12/2026): clean words read 85 to 96, a misread one ("rnodern") 55 to 75. */
export const UNSURE_BELOW = 80;

const letter = /\p{L}/u;
const round = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000;
/** Tesseract's blocks read on a picture of `crop` (a share of the page) drawn `width` × `height` pixels, as lines of words on the page. Noise is dropped as
 *  for images on the web (`ocrTextOf`): a word under `WORD_CONFIDENCE`, and in a line that averages under `LINE_CONFIDENCE` every word under `SURE_WORD`. */
export function scanOf(blocks: readonly ReadBlock[], crop: ShareBox, width: number, height: number): ScanWord[][] {
  const lines: ScanWord[][] = [];
  for (const block of blocks) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        if (line.words.length === 0) continue;
        const mean = line.words.reduce((sum, word) => sum + word.confidence, 0) / line.words.length;
        const least = mean < LINE_CONFIDENCE ? SURE_WORD : WORD_CONFIDENCE;
        const words = line.words.flatMap((word): ScanWord[] => {
          const text = word.text.trim();
          if (word.confidence < least || text === '' || !letter.test(text)) return [];
          const { x0, y0, x1, y1 } = word.bbox;
          return [{
            text, unsure: word.confidence < UNSURE_BELOW,
            box: [round(crop[0] + (x0 / width) * crop[2]), round(crop[1] + (y0 / height) * crop[3]), round(((x1 - x0) / width) * crop[2]), round(((y1 - y0) / height) * crop[3])],
          }];
        });
        if (words.length > 0) lines.push(words);
      }
    }
  }
  return lines;
}

/** The text of a page's scan as the text layer holds it once Meng draws it (`layScan`): words split by a space, lines by a line break. */
export const textOfScan = (scan: PageScan): string => scan.lines.map((line) => line.map((word) => word.text).join(' ')).join('\n');
/** A page's text: what the PDF holds, then what Meng read in its pictures, on a line of its own. */
export function withScan(text: string, scan: PageScan | null): string {
  const read = scan === null ? '' : textOfScan(scan);
  if (read === '') return text;
  return text === '' || text.endsWith('\n') ? text + read : `${text}\n${read}`;
}

/** How a page's scan is kept on this device: under the file's fingerprint and the page (`scanKey`), short, one entry a word. */
type StoredWord = [text: string, left: number, top: number, width: number, height: number, unsure: 0 | 1];
export interface StoredScan { v: 1; lines: StoredWord[][]; turn?: Turn }
export const storedOf = (scan: PageScan): StoredScan => ({
  v: 1, lines: scan.lines.map((line) => line.map((word) => [word.text, ...word.box, word.unsure ? 1 : 0])), ...(scan.turn ? { turn: scan.turn } : {}),
});
const isShare = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
/** Reads what a version of the viewer stored; null for anything it cannot read, which is then read again. */
export function scanOfStored(stored: unknown): PageScan | null {
  if (typeof stored !== 'object' || stored === null || (stored as { v?: unknown }).v !== 1 || !Array.isArray((stored as StoredScan).lines)) return null;
  const lines: ScanWord[][] = [];
  for (const line of (stored as StoredScan).lines as unknown[]) {
    if (!Array.isArray(line)) return null;
    const words: ScanWord[] = [];
    for (const word of line as unknown[]) {
      if (!Array.isArray(word) || word.length !== 6) return null;
      const [text, left, top, width, height, unsure] = word as unknown[];
      if (typeof text !== 'string' || text === '' || ![left, top, width, height].every(isShare)) return null;
      words.push({ text, box: [left, top, width, height] as ShareBox, unsure: unsure === 1 });
    }
    if (words.length > 0) lines.push(words);
  }
  const turn = (stored as StoredScan).turn;
  return turn === 90 || turn === 180 || turn === 270 ? { lines, turn } : { lines };
}
export const scanKey = (fingerprint: string, pageIndex: number): string => `pdfScan:${fingerprint}:${pageIndex}`;
/** What this device read of a file: the pages read, and whether the reader asked for the whole file ("Đọc cả file"), which goes on when it opens again. */
export interface ScanIndex { pages: number[]; whole: boolean }
export const scanIndexKey = (fingerprint: string): string => `pdfScan:${fingerprint}`;
export const SCAN_PREFIX = 'pdfScan:';
export function scanIndexOf(stored: unknown): ScanIndex {
  const value = typeof stored === 'object' && stored !== null ? stored as Partial<ScanIndex> : {};
  const pages = Array.isArray(value.pages) ? [...new Set(value.pages.filter((page): page is number => Number.isInteger(page) && page >= 0))].sort((a, b) => a - b) : [];
  return { pages, whole: value.whole === true };
}

/** Evens out the light of a picture before it is read: each pixel is divided by the paper around it (the brightest nearby, smoothed), so a shadow, a fold or
 *  a yellowed page turns white and the ink stays dark. Light text on a dark ground is handled the other way round. Works in place on RGBA pixels and leaves
 *  them gray. The spike of 20/12/2026 found it raised word recall on scans from 89% to 99% with no loss on web images (`meng-ocr-engine`). */
export function flatten(pixels: Uint8ClampedArray, width: number, height: number): void {
  const count = width * height;
  if (count === 0) return;
  const gray = new Float32Array(count);
  let sum = 0;
  for (let at = 0, pixel = 0; pixel < count; at += 4, pixel++) {
    const value = 0.299 * pixels[at]! + 0.587 * pixels[at + 1]! + 0.114 * pixels[at + 2]!;
    gray[pixel] = value;
    sum += value;
  }
  const dark = sum / count < 110;
  if (dark) for (let pixel = 0; pixel < count; pixel++) gray[pixel] = 255 - gray[pixel]!;
  // The paper, worked out at an eighth of the size: the average of each cell, its brightest neighbours, then smoothed.
  const cell = 8;
  const small = { width: Math.max(1, Math.ceil(width / cell)), height: Math.max(1, Math.ceil(height / cell)) };
  const means = new Float32Array(small.width * small.height);
  const counts = new Uint16Array(small.width * small.height);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / cell) * small.width;
    for (let x = 0; x < width; x++) {
      const at = row + Math.floor(x / cell);
      means[at] = means[at]! + gray[y * width + x]!;
      counts[at] = counts[at]! + 1;
    }
  }
  for (let at = 0; at < means.length; at++) means[at] = means[at]! / Math.max(1, counts[at]!);
  const radius = Math.max(2, Math.round(Math.min(small.width, small.height) / 40) + 2);
  const paper = smoothed(dilated(means, small.width, small.height, radius), small.width, small.height, Math.max(1, radius));
  for (let y = 0; y < height; y++) {
    const sy = Math.min(small.height - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(small.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(small.width - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(small.width - 1, x0 + 1);
      const fx = sx - x0;
      const top = paper[y0 * small.width + x0]! * (1 - fx) + paper[y0 * small.width + x1]! * fx;
      const bottom = paper[y1 * small.width + x0]! * (1 - fx) + paper[y1 * small.width + x1]! * fx;
      const ground = top * (1 - fy) + bottom * fy;
      const pixel = y * width + x;
      let value = Math.min(255, (gray[pixel]! * 255) / Math.max(32, ground));
      if (dark) value = 255 - value;
      const at = pixel * 4;
      pixels[at] = value;
      pixels[at + 1] = value;
      pixels[at + 2] = value;
    }
  }
}
/** The brightest value within `radius` cells, across then down. */
function dilated(values: Float32Array, width: number, height: number, radius: number): Float32Array {
  const across = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let most = 0;
      for (let step = -radius; step <= radius; step++) most = Math.max(most, values[y * width + Math.min(width - 1, Math.max(0, x + step))]!);
      across[y * width + x] = most;
    }
  }
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let most = 0;
      for (let step = -radius; step <= radius; step++) most = Math.max(most, across[Math.min(height - 1, Math.max(0, y + step)) * width + x]!);
      out[y * width + x] = most;
    }
  }
  return out;
}
/** The mean within `radius` cells, across then down. */
function smoothed(values: Float32Array, width: number, height: number, radius: number): Float32Array {
  const across = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      for (let step = -radius; step <= radius; step++) total += values[y * width + Math.min(width - 1, Math.max(0, x + step))]!;
      across[y * width + x] = total / (2 * radius + 1);
    }
  }
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      for (let step = -radius; step <= radius; step++) total += across[Math.min(height - 1, Math.max(0, y + step)) * width + x]!;
      out[y * width + x] = total / (2 * radius + 1);
    }
  }
  return out;
}
