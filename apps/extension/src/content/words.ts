/** What a selection takes of the text it was made in, for a page, a field and a PDF alike: whole words, without the marks beside them. */

/** A regular expression built at its first use. The browser builds one that names letters by their script or kind slowly, and the content script runs on every
 *  page, most of which see no selection: those stand in a function here and in the files beside this one. */
export const pattern = (source: string, flags: string): (() => RegExp) => {
  let built: RegExp | null = null;
  return () => (built ??= new RegExp(source, flags));
};
const LATIN = (): RegExp => /[\p{Script=Latin}\u{1d400}-\u{1d7ff}]/u;
const lettersIn = (text: string): number => text.match(/\p{L}/gu)?.length ?? 0;
/** One token that reads as a link, an e-mail address, a path or code, which people select to copy, not to learn. */
export const looksLikeCode = (text: string): boolean =>
  !/\s/.test(text) && !/^\p{Lu}{1,3}(?:\/\p{Lu}{1,3})+$/u.test(text)
  && (/^(https?:\/\/|www\.)/i.test(text) || /^[^@]+@[^@]+\.\p{L}{2,}$/u.test(text) || /[\\_{}<>=|`]|:\/\/|\(\)|\/[^/]*\//.test(text));

const LETTER = '(?![¹²³⁰⁴-⁹])[\\p{Script=Latin}\\p{Script=Greek}µ\\p{M}\\p{N}\\u{1d400}-\\u{1d7ff}]';
const NUMBER = '\\d+(?:[.,]\\d+)+';
/** One word, tried in this order: dotted letters (U.S., e.g., Ph.D.), short capitals held by & or / (R&D, A/B), C++ and C#, a number with its unit (1.5-litre),
 *  and letters and digits with single hyphens or apostrophes inside. Latin and Greek letters only (TNF-α), so a word set in Chinese text ends where it does for the reader. */
const TOKEN = pattern(
  '(?<![\\p{L}\\p{N}])(?:Ph\\.D\\.|(?:\\p{L}\\.){2,}|\\p{Lu}{1,3}(?:[&/]\\p{Lu}{1,3})+(?![\\p{L}\\p{N}])|\\p{Lu}(?:\\+\\+|#)(?![\\p{L}\\p{N}])|[\'’](?:tis|twas|em|n[\'’]|\\d0s))'
  + `|(?:${NUMBER}|(?:${LETTER})+)(?:['’´\\-\\u2010\\u2011](?:${NUMBER}|(?:${LETTER})+))*`, 'gu');
/** How far from the end of a selection its word is looked for. */
const NEAR = 80;
/** The words of `text` near `at`. */
function wordsNear(text: string, at: number): Array<[number, number]> {
  let from = Math.max(0, at - NEAR);
  while (from > 0 && from > at - 3 * NEAR && /\S/.test(text[from - 1]!)) from--;
  return [...text.slice(from, at + NEAR).matchAll(TOKEN())].map((word) => [from + word.index, from + word.index + word[0].length]);
}
/** Whether the selection from `from` to `to`, its spaces trimmed, was most likely made by mistake: it holds no letter or digit (a double click on the space between
 *  two words, on a comma or on a blank line), or it is one letter cut out of a run of letters (a click whose mouse moved a little). The X of "X-ray" is no slip. */
export function stray(text: string, from: number, to: number): boolean {
  const own = text.slice(from, to);
  if (!/[\p{L}\p{N}]/u.test(own)) return true;
  return lettersIn(own) === 1 && !/[^\p{L}\p{M}]/u.test(own) && (/[\p{L}\p{M}]$/u.test(text.slice(0, from)) || /^[\p{L}\p{M}]/u.test(text.slice(to, to + 2)));
}
/** Marks that stand beside a word and are no part of it. */
const MARKS = /[\s"'“”‘’«»()[\],;:!?….—–-]/;
/** As many words as `deriveKeys` takes for a word, not a passage. */
const FEW = 3;

/** The part of `text` from `start` to `end` that a lookup takes, or null for a `stray` selection, one with no Latin letter, or a link, an e-mail address or code.
 *  With `snapToWord`, a selection that cuts a word grows to the whole word, but only from letters it holds itself, and one letter of the next word, dragged
 *  along with whole ones, is let go. Around up to `FEW` words the marks beside them go: with its full stop "flourished." would be a passage. A whole short
 *  sentence keeps its stop: `opens` says whether the selection starts its sentence. */
export function pick(text: string, start: number, end: number, snapToWord: boolean, opens: (from: number) => boolean = () => false): [number, number] | null {
  let from = start;
  let to = end;
  const trim = (): void => {
    while (from < to && /\s/.test(text[from]!)) from++;
    while (to > from && /\s/.test(text[to - 1]!)) to--;
  };
  trim();
  // A drag that starts at the end of a word takes the stop after it along.
  if (/^[.,;:!?)\]]+\s+\S/.test(text.slice(from, Math.min(to, from + 8)))) {
    from += text.slice(from).search(/\s/);
    trim();
  }
  if (snapToWord && !/[\p{L}\p{N}]/u.test(text.slice(from, to))) {
    // A double click on a mark inside a word (the dot of "U.S.", the hyphen of "well-known") takes the mark alone.
    const around = from < to ? wordsNear(text, from).find(([a, b]) => a < from && to < b) : undefined;
    if (around !== undefined) [from, to] = around;
  }
  if (stray(text, from, to) || !LATIN().test(text.slice(from, to))) return null;
  if (snapToWord) {
    const left = wordsNear(text, from).find(([a, b]) => a < from && from < b);
    const right = wordsNear(text, to).find(([a, b]) => a < to && to < b);
    const one = left !== undefined && right !== undefined && left[0] === right[0];
    const others = !one && /[\p{L}\p{N}]/u.test(text.slice(left?.[1] ?? from, right?.[0] ?? to));
    const slipped = (word: [number, number], taken: number): boolean => others && taken === 1 && /^\p{L}{3,}$/u.test(text.slice(...word));
    if (left !== undefined) from = slipped(left, left[1] - from) ? left[1] : left[0];
    if (right !== undefined) to = slipped(right, to - right[0]) ? right[0] : right[1];
    trim();
  }
  if (text.slice(from, to).split(/\s+/).length <= FEW) {
    const words = [...text.slice(from, to).matchAll(TOKEN())];
    const last = words.at(-1);
    if (last !== undefined) {
      const first = from + words[0]!.index;
      const ends = from + last.index + last[0].length;
      const whole = /[.!?…]/.test(text.slice(ends, to)) && opens(from);
      let a = from;
      let b = to;
      while (a < first && MARKS.test(text[a]!)) a++;
      while (b > ends && MARKS.test(text[b - 1]!)) b--;
      if (a === first && !whole) from = a;
      if (b === ends && !whole) to = b;
    }
  }
  // Stars and underscores around a word are how plain text marks it.
  if (/^([*_~])[^*_~]+\1$/.test(text.slice(from, to))) [from, to] = [from + 1, to - 1];
  return looksLikeCode(text.slice(from, to)) ? null : [from, to];
}
