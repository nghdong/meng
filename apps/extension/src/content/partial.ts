import type { OcrText, OcrTones } from '../protocol.ts';
import type { Tone } from './tone.ts';

/** The part of an image Meng has read, from top to bottom, as fractions of its height. Meng reads only what shows in the window. */
export type Seen = [number, number];

/** The part of a box that shows in a window of this height, as fractions of the box's height. */
export function seenOf(box: { y: number; height: number }, windowHeight: number): Seen {
  if (box.height <= 0) return [0, 0];
  const fraction = (y: number): number => Math.min(1, Math.max(0, (y - box.y) / box.height));
  return [fraction(0), fraction(windowHeight)];
}

/** A read that missed more than this of the image, at its top or bottom, is a read of part of it. */
export const PARTIAL = 0.03;
export const partial = (seen: Seen): boolean => seen[0] > PARTIAL || seen[1] < 1 - PARTIAL;

/** What shows now of an image read in part and was not read yet, when it is enough to be worth reading: the edge of the part read on that side, or null. */
export function unseen(seen: Seen, now: Seen, least = 0.12): number | null {
  if (now[1] - seen[1] >= least) return seen[1];
  if (seen[0] - now[0] >= least) return seen[0];
  return null;
}

/** The text of a new read of an image laid over the one before: the words of the part read now come from the new read, the others stay. Paragraphs go in
 *  the order of their first line down the image. */
export function mergeRead(before: OcrText, after: OcrText, now: Seen): OcrText {
  const inside = (box: readonly number[]): boolean => {
    const middle = box[1]! + box[3]! / 2;
    return middle >= now[0] && middle <= now[1];
  };
  const kept = before
    .map((lines) => lines.map((line) => ({ ...line, words: line.words.filter((word) => !inside(word.box)) })).filter((line) => line.words.length > 0))
    .filter((lines) => lines.length > 0);
  return [...kept, ...after].sort((a, b) => a[0]!.box[1] - b[0]!.box[1]);
}

/** Whether an image is light or dark at a point, given as fractions of its box, or null where Meng has not read it. */
export function toneAt(tones: OcrTones, x: number, y: number): Tone | null {
  const row = tones[Math.min(tones.length - 1, Math.floor(y * tones.length))] ?? '';
  const cell = row[Math.min(row.length - 1, Math.floor(x * row.length))];
  return cell === 'd' ? 'dark' : cell === 'l' ? 'light' : null;
}
/** The images read that hold a point, and whether each is light or dark there. An image counts for as long as Meng keeps its words over it, whatever address it has
 *  by then: a viewer that loads a sharper file of the same picture changes the address and nothing else. */
export const tonesUnder = <S extends Pick<Element, 'getBoundingClientRect'>>(layers: ReadonlyArray<{ source: S; tones: OcrTones }>, x: number, y: number): Array<{ source: S; tone: Tone }> =>
  layers.flatMap(({ source, tones }) => {
    const box = source.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return [];
    const tone = toneAt(tones, (x - box.left) / box.width, (y - box.top) / box.height);
    return tone === null ? [] : [{ source, tone }];
  });
/** The tones of a new read of an image laid over those before: a cell off screen now keeps what it was, even when the image has changed size since. */
export const mergeTones = (before: OcrTones, after: OcrTones): OcrTones => after.map((row, y) => [...row].map((cell, x) => {
  if (cell !== ' ') return cell;
  const was = toneAt(before, (x + 0.5) / row.length, (y + 0.5) / after.length);
  return was === null ? ' ' : was === 'dark' ? 'd' : 'l';
}).join(''));

/** The part read after two reads: one span from the higher top to the lower bottom. */
export const joined = (one: Seen, two: Seen): Seen => [Math.min(one[0], two[0]), Math.max(one[1], two[1])];

/** A picture with no text, such as a frame of a video with only people in it, still gives Tesseract a stray "R", "A" or "Il", even surely read. A read of a video left,
 *  once the page's own text over the picture is dropped, with only a few such fragments counts as nothing read, so the video Meng paused plays again (real
 *  YouTube, 19/12/2026: the chapter title in the player's bar was read along with them, then dropped as the page's text). */
export const FRAGMENTS = { words: 3, letters: 2 } as const;
export function fragmentsOnly(text: OcrText): boolean {
  const words = text.flat().flatMap((line) => line.words);
  return words.length > 0 && words.length <= FRAGMENTS.words && words.every((word) => (word.text.match(/\p{L}/gu)?.length ?? 0) <= FRAGMENTS.letters);
}
