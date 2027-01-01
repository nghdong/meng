import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INK, masked } from '../src/content/words.ts';

/** What Unicode says of a character, and how a pattern asks the same of `masked` text. */
const ASKED: ReadonlyArray<[RegExp, RegExp]> = [
  [/\p{L}/u, /[A-Za-z\x10-\x15]/],
  [/\p{Lu}/u, /[A-Z\x10\x15]/],
  [/\p{Ll}/u, /[a-z\x11\x14]/],
  [/\p{M}/u, /\x16/],
  [/\p{N}/u, /[\d\x17¹²³⁰⁴-⁹]/],
  [/[\p{L}\p{N}]/u, INK],
  [/(?![¹²³⁰⁴-⁹])[\p{Script=Latin}\p{Script=Greek}µ\p{M}\p{N}\u{1d400}-\u{1d7ff}]/u, /[A-Za-z\d\x10-\x12\x16-\x18]/],
];

test('Test 50: masked text says of every character what Unicode says, in the same number of places', () => {
  const wrong: string[] = [];
  // The planes past the first two hold Chinese characters and variation marks only.
  for (let code = 0; code < 0x20000; code++) {
    if (code >= 0xd800 && code < 0xe000) continue;
    const char = String.fromCodePoint(code);
    const kind = masked(char);
    const known = ASKED.every(([unicode, own]) => unicode.test(char) === own.test(kind));
    // A character of no kind stays as it is, unless the page itself holds one that stands for a kind.
    const kept = ASKED.some(([unicode]) => unicode.test(char)) || kind === (/[\x10-\x19]/.test(char) ? '\x7f' : char);
    if (kind.length !== char.length || !known || !kept) wrong.push(code.toString(16));
  }
  assert.deepEqual(wrong, []);
});

test('Test 50: masked text keeps what is not a letter, a mark or a digit outside ASCII', () => {
  assert.equal(masked('“Well…” — he’s 5\u00a0cm,\nx²'), '“Well…” — he’s 5\u00a0cm,\nx²');
  assert.equal(masked('Đường'), '\x10\x11\x11ng');
});
