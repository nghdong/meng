/** What a selection takes of the text it was made in, for a page, a field and a PDF alike: whole words, without the marks beside them. */

/** The character that stands in `masked` for `char`, one outside ASCII. \x10 to \x12 are a capital, a small letter and any other letter of the scripts Meng takes
 *  words in (Latin, Greek, the letters of formulas), \x13 to \x15 any other, a small letter and a capital of the other scripts, \x16 a mark set on a letter,
 *  \x17 a digit, \x18 another sign of the first scripts. \x19 is the second half of a letter that takes two places in a string. */
const kindOf = (char: string): string => {
  // Most letters a reader meets, told without Unicode's classes: é, Đ, ậ.
  if (/[\xc0-\u01ba\u01f3-\u024f\u1e00-\u1eff]/.test(char)) return char.toLowerCase() === char ? '\x11' : '\x10';
  const [, own, ...kinds] = /^(?=([\p{Script=Latin}\p{Script=Greek}µ\u{1d400}-\u{1d7ff}]?))(?:(\p{Lu})|(\p{Ll})|(\p{L})|(\p{M})|(?![¹²³⁰⁴-⁹])(\p{N}))?/u.exec(char)!;
  const kind = (own === '' ? '\x15\x14\x13\x16\x17\0' : '\x10\x11\x12\x16\x17\x18').at(kinds.findIndex(Boolean))!;
  return char < ' ' ? '\x7f' : kind === '\0' ? char : char.length === 1 ? kind : kind + (kind < '\x16' ? '\x19' : kind);
};
const known: Record<string, string> = {};
let last = '';
let maskedLast = '';
/** `text`, each letter outside ASCII replaced by a character of its kind, and the rest as it is, place for place. A pattern for it names letters by a few
 *  ranges. One that names them by Unicode's own classes takes the browser up to 5 ms to build, and the reader waits for it at the first selection. */
export const masked = (text: string): string => {
  if (text !== last) [last, maskedLast] = [text, text.replace(/[\x10-\x19]|[^\0-\xa9\xab-\xb1\xb4\xb6-\xb8\xbb\xbf\xd7\xf7\u2000-\u2069\u2190-\u245f\u2500-\u2767\u{1f300}-\u{1faff}]/gu, (char) => (known[char] ??= kindOf(char)))];
  return maskedLast;
};
// In a pattern for `masked` text, a letter is [A-Za-z\x10-\x15], a capital [A-Z\x10\x15], a small letter [a-z\x11\x14], a mark \x16, a digit [\d\x17¹²³⁰⁴-⁹].
const lettersIn = (text: string): number => text.match(/[A-Za-z\x10-\x15]/g)?.length ?? 0;
const LATIN = (): RegExp => /[\p{Script=Latin}\u{1d400}-\u{1d7ff}]/u;
/** A letter or a digit of a `masked` text. */
export const INK = /[A-Za-z\d\x10-\x15\x17¹²³⁰⁴-⁹]/;
/** One token that reads as a link, an e-mail address, a path or code, which people select to copy, not to learn. */
export const looksLikeCode = (text: string): boolean => codeLike(masked(text));
const codeLike = (text: string): boolean =>
  !/\s/.test(text) && !/^(?:[A-Z\x10\x15]\x19?){1,3}(?:\/(?:[A-Z\x10\x15]\x19?){1,3})+$/.test(text)
  && (/^(https?:\/\/|www\.)/i.test(text) || /^[^@]+@[^@]+\.(?:[A-Za-z\x10-\x15]\x19?){2,}$/.test(text) || /[\\_{}<>=|`]|:\/\/|\(\)|\/[^/]*\//.test(text));

const LETTERS = '(?:[A-Za-z\\d\\x10-\\x12\\x16-\\x18]\\x19?)+';
const CAPITALS = '(?:[A-Z\\x10\\x15]\\x19?){1,3}';
const NUMBER = '\\d+(?:[.,]\\d+)+';
const ALONE = '(?![A-Za-z\\d\\x10-\\x15\\x17\\x19¹²³⁰⁴-⁹])';
/** One word, tried in this order: dotted letters (U.S., e.g., Ph.D.), short capitals held by & or / (R&D, A/B), C++ and C#, a number with its unit (1.5-litre),
 *  and letters and digits with single hyphens or apostrophes inside. Latin and Greek letters only (TNF-α), so a word set in Chinese text ends where it does for the reader. */
const TOKEN = new RegExp(
  `(?<![A-Za-z\\d\\x10-\\x15\\x17\\x19¹²³⁰⁴-⁹])(?:Ph\\.D\\.|(?:[A-Za-z\\x10-\\x15]\\x19?\\.){2,}|${CAPITALS}(?:[&/]${CAPITALS})+${ALONE}|[A-Z\\x10\\x15]\\x19?(?:\\+\\+|#)${ALONE}|['’](?:tis|twas|em|n['’]|\\d0s))`
  + `|(?:${NUMBER}|${LETTERS})(?:['’´\\-\\u2010\\u2011](?:${NUMBER}|${LETTERS}))*`, 'g');
/** How far from the end of a selection its word is looked for. */
const NEAR = 80;
/** The words of `text`, which is `masked`, near `at`. */
function wordsNear(text: string, at: number): Array<[number, number]> {
  let from = Math.max(0, at - NEAR);
  while (from > 0 && from > at - 3 * NEAR && /\S/.test(text[from - 1]!)) from--;
  return [...text.slice(from, at + NEAR).matchAll(TOKEN)].map((word) => [from + word.index, from + word.index + word[0].length]);
}
/** Whether the selection from `from` to `to`, its spaces trimmed, was most likely made by mistake: it holds no letter or digit (a double click on the space between
 *  two words, on a comma or on a blank line), or it is one letter cut out of a run of letters (a click whose mouse moved a little). The X of "X-ray" is no slip. */
export function stray(written: string, from: number, to: number): boolean {
  const text = masked(written);
  const own = text.slice(from, to);
  return !INK.test(own) || (lettersIn(own) === 1 && !/[^A-Za-z\x10-\x16\x19]/.test(own) && /[A-Za-z\x10-\x16\x19]/.test(text.slice(Math.max(0, from - 1), from) + text.slice(to, to + 1)));
}
/** Marks that stand beside a word and are no part of it. */
const MARKS = /[\s"'“”‘’«»()[\],;:!?….—–-]/;
/** As many words as `deriveKeys` takes for a word, not a passage. */
const FEW = 3;

/** The part of `text` from `start` to `end` that a lookup takes, or null for a `stray` selection, one with no Latin letter, or a link, an e-mail address or code.
 *  With `snapToWord`, a selection that cuts a word grows to the whole word, but only from letters it holds itself, and one letter of the next word, dragged
 *  along with whole ones, is let go. Around up to `FEW` words the marks beside them go: with its full stop "flourished." would be a passage. A whole short
 *  sentence keeps its stop: `opens` says whether the selection starts its sentence. */
export function pick(written: string, start: number, end: number, snapToWord: boolean, opens: (from: number) => boolean = () => false): [number, number] | null {
  const text = masked(written);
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
  if (snapToWord && !INK.test(text.slice(from, to))) {
    // A double click on a mark inside a word (the dot of "U.S.", the hyphen of "well-known") takes the mark alone.
    const around = from < to ? wordsNear(text, from).find(([a, b]) => a < from && to < b) : undefined;
    if (around !== undefined) [from, to] = around;
  }
  if (stray(written, from, to) || !(/[a-z]/i.test(text.slice(from, to)) || LATIN().test(written.slice(from, to)))) return null;
  if (snapToWord) {
    const left = wordsNear(text, from).find(([a, b]) => a < from && from < b);
    const right = wordsNear(text, to).find(([a, b]) => a < to && to < b);
    const one = left !== undefined && right !== undefined && left[0] === right[0];
    const others = !one && INK.test(text.slice(left?.[1] ?? from, right?.[0] ?? to));
    const slipped = (word: [number, number], taken: number): boolean => others && taken === 1 && /^(?:[A-Za-z\x10-\x15]\x19?){3,}$/.test(text.slice(...word));
    if (left !== undefined) from = slipped(left, left[1] - from) ? left[1] : left[0];
    if (right !== undefined) to = slipped(right, to - right[0]) ? right[0] : right[1];
    trim();
  }
  if (text.slice(from, to).split(/\s+/).length <= FEW) {
    const words = [...text.slice(from, to).matchAll(TOKEN)];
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
  if (text[from] === text[to - 1] && /^[*_~][^*_~]+.$/.test(text.slice(from, to))) [from, to] = [from + 1, to - 1];
  return codeLike(text.slice(from, to)) ? null : [from, to];
}
