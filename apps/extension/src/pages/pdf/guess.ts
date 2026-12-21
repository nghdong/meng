/** A better reading of a word Meng was not sure it read right in a picture ("rnodern"): the word read clearly elsewhere in the same file that it most likely is
 *  ("modern"). Tesseract gives no second choice for a word, but a book repeats its words, and a misread word differs from the right one in a few shapes
 *  that look alike in print (`LOOKALIKES`). */

/** Shapes Tesseract mistakes for each other, both ways, and what swapping one costs; any other edit costs 1. */
const LOOKALIKES: ReadonlyArray<readonly [string, string, number]> = [
  ['rn', 'm', 0.3], ['cl', 'd', 0.4], ['vv', 'w', 0.3], ['ri', 'n', 0.5], ['li', 'h', 0.5], ['ii', 'u', 0.5], ['in', 'm', 0.5], ['iu', 'm', 0.5],
  ['1', 'l', 0.2], ['1', 'i', 0.3], ['l', 'i', 0.4], ['|', 'l', 0.2], ['0', 'o', 0.2], ['5', 's', 0.3], ['8', 'b', 0.4], ['6', 'b', 0.5], ['9', 'g', 0.5],
  ['c', 'e', 0.5], ['e', 'o', 0.6], ['a', 'o', 0.6], ['n', 'u', 0.6], ['f', 't', 0.5], ['t', 'l', 0.6], ['h', 'b', 0.6], ['y', 'v', 0.6], ['}', 'l', 0.4],
];
/** How far a guess may be from the word read: about one wrong letter in a short word, two in a long one. */
const reach = (length: number): number => (length <= 4 ? 0.6 : length <= 7 ? 1.1 : 2.1);
const WORD = /[\p{L}][\p{L}'’-]*[\p{L}]|[\p{L}]/gu;

/** The words of a file read clearly, lowered, with how often each comes. */
export function vocabularyOf(texts: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const match of text.matchAll(WORD)) {
      const word = match[0].toLowerCase();
      if (word.length > 1) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return counts;
}

/** The cost of turning `from` into `to`: an edit distance where a swap of shapes that look alike costs less. */
export function readingDistance(from: string, to: string): number {
  const rows = from.length + 1;
  const cols = to.length + 1;
  const cost: number[] = Array.from({ length: rows * cols }, () => Infinity);
  cost[0] = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const here = cost[i * cols + j]!;
      if (here === Infinity) continue;
      const step = (di: number, dj: number, price: number) => {
        const at = (i + di) * cols + j + dj;
        if (i + di < rows && j + dj < cols && here + price < cost[at]!) cost[at] = here + price;
      };
      if (i < from.length && j < to.length) step(1, 1, from[i] === to[j] ? 0 : 1);
      step(1, 0, 1);
      step(0, 1, 1);
      for (const [a, b, price] of LOOKALIKES) {
        if (from.startsWith(a, i) && to.startsWith(b, j)) step(a.length, b.length, price);
        if (from.startsWith(b, i) && to.startsWith(a, j)) step(b.length, a.length, price);
      }
    }
  }
  return cost[rows * cols - 1]!;
}

/** The word of `vocabulary` that `read` most likely is, in the case `read` was written in, or null when none is close enough or the word read is itself
 *  a word of the file read clearly. */
export function guessWord(read: string, vocabulary: ReadonlyMap<string, number>): string | null {
  const word = read.trim();
  const lower = word.toLowerCase().replace(/[^\p{L}\p{N}'’|}-]/gu, '');
  if (lower.length < 2 || vocabulary.has(lower)) return null;
  const limit = reach(lower.length);
  let best: { word: string; cost: number; count: number } | null = null;
  for (const [candidate, count] of vocabulary) {
    if (Math.abs(candidate.length - lower.length) > 2) continue;
    const cost = readingDistance(lower, candidate);
    if (cost > limit) continue;
    if (best === null || cost < best.cost || (cost === best.cost && count > best.count)) best = { word: candidate, cost, count };
  }
  if (best === null) return null;
  if (word === word.toUpperCase() && /\p{Lu}/u.test(word)) return best.word.toUpperCase();
  return /^\p{Lu}/u.test(word) ? best.word[0]!.toUpperCase() + best.word.slice(1) : best.word;
}
