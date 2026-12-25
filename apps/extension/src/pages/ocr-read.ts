import { DARK_BELOW, luminance } from '../content/tone.ts';
import type { OcrBox, OcrTarget, OcrText, OcrTones } from '../protocol.ts';

interface Bbox { x0: number; y0: number; x1: number; y1: number }
export interface ReadBlock { paragraphs: Array<{ lines: Array<{ bbox: Bbox; words: Array<{ text: string; confidence: number; bbox: Bbox }> }> }> }

/** Below these confidences Tesseract is mostly reading noise: a pattern, a photo, a logo. A word under `WORD_CONFIDENCE` is dropped, and so is a line whose words
 *  average under `LINE_CONFIDENCE`. Measured on screenshots of news sites, charts and memes (16/12/2026): real words scored 82 to 96. */
export const WORD_CONFIDENCE = 50;
export const LINE_CONFIDENCE = 65;
/** A word read this surely is kept in a line that icons, arrows or rules beside it pull under `LINE_CONFIDENCE`. Measured on slides (18/12/2026): such words
 *  scored 93 to 96, the noise around them under 75. */
export const SURE_WORD = 90;
/** Smaller images hold no text worth reading, and a crop is enlarged up to `MAX_ZOOM` times, to at most `ZOOM_TO` pixels on its longer side: Tesseract reads small
 *  print better once enlarged. */
export const MIN_TARGET = { width: 48, height: 24 } as const;
export const MAX_ZOOM = 2;
export const ZOOM_TO = 2000;

/** The part of the picture to read for a target, in the picture's pixels, and how much to enlarge it. `scale` is picture pixels per CSS pixel. */
export interface Crop { x: number; y: number; width: number; height: number; zoom: number; target: { x: number; y: number; width: number; height: number } }
export function cropOf(target: OcrTarget, scale: number, picture: { width: number; height: number }): Crop | null {
  const box = { x: target.x * scale, y: target.y * scale, width: target.width * scale, height: target.height * scale };
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const width = Math.min(picture.width, Math.ceil(box.x + box.width)) - x;
  const height = Math.min(picture.height, Math.ceil(box.y + box.height)) - y;
  if (width < MIN_TARGET.width * scale || height < MIN_TARGET.height * scale) return null;
  const zoom = Math.max(1, Math.min(MAX_ZOOM, ZOOM_TO / Math.max(width, height)));
  return { x, y, width, height, zoom, target: box };
}

const letter = /\p{L}/u;
const round = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000;
/** Tesseract's blocks as paragraphs of lines of words, with each box a fraction of the target. A paragraph left with no line is dropped. */
export function ocrTextOf(blocks: readonly ReadBlock[], crop: Crop): OcrText {
  const boxOf = ({ x0, y0, x1, y1 }: Bbox): OcrBox => {
    const left = (crop.x + x0 / crop.zoom - crop.target.x) / crop.target.width;
    const top = (crop.y + y0 / crop.zoom - crop.target.y) / crop.target.height;
    return [round(left), round(top), round((x1 - x0) / crop.zoom / crop.target.width), round((y1 - y0) / crop.zoom / crop.target.height)];
  };
  return blocks.flatMap((block) => block.paragraphs).map((paragraph) => paragraph.lines.flatMap((line) => {
    if (line.words.length === 0) return [];
    const mean = line.words.reduce((sum, word) => sum + word.confidence, 0) / line.words.length;
    const least = mean < LINE_CONFIDENCE ? SURE_WORD : WORD_CONFIDENCE;
    const words = line.words.filter((word) => word.confidence >= least && letter.test(word.text)).map((word) => ({ text: word.text.trim(), box: boxOf(word.bbox) }))
      .filter((word) => word.text !== '');
    return words.length === 0 ? [] : [{ box: boxOf(line.bbox), words }];
  })).filter((lines) => lines.length > 0);
}

/** A cell of an image's light and dark map is about this many CSS pixels on a side, a few lines of text, so its mean is the ground of the text and not its ink. An
 *  image has at most `TONE_CELLS` of them each way, in bigger cells. */
export const TONE_CELL = 64;
export const TONE_CELLS = 64;
/** The grid over the whole image, and where on it the part that was read goes, in cells. */
export function toneGridOf({ target, ...crop }: Crop, scale: number): { columns: number; rows: number; x: number; y: number; width: number; height: number } {
  const cells = (size: number): number => Math.min(TONE_CELLS, Math.max(1, Math.round(size / scale / TONE_CELL)));
  const columns = cells(target.width);
  const rows = cells(target.height);
  const across = columns / target.width;
  const down = rows / target.height;
  return { columns, rows, x: (crop.x - target.x) * across, y: (crop.y - target.y) * down, width: crop.width * across, height: crop.height * down };
}
/** A cell less covered than this by the part that was read, out of 255, says nothing. */
const SHOWN = 64;
/** The cells of a grid, given as the RGBA of one pixel each, as light or dark (`DARK_BELOW`, as for the colours of a page). */
export function tonesOf(pixels: ArrayLike<number>, columns: number): OcrTones {
  const rows: OcrTones = [];
  for (let at = 0; at < pixels.length; at += columns * 4) {
    rows.push(Array.from({ length: columns }, (_, column) => {
      const cell = at + column * 4;
      if (pixels[cell + 3]! < SHOWN) return ' ';
      return luminance([pixels[cell]!, pixels[cell + 1]!, pixels[cell + 2]!]) < DARK_BELOW ? 'd' : 'l';
    }).join(''));
  }
  return rows;
}
