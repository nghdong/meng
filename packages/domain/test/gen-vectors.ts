import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const h = (input: string) => createHash('sha256').update(input).digest().subarray(0, 16).toString('base64url');
const stamp = (family: string, key: string, rev: number) => createHash('sha256').update(`${family}\n${key}\n${rev}`).digest().readUIntBE(0, 6);

const names = [
  { name: 'plain word', text: 'Hello', key: 'hello' },
  { name: 'curly apostrophe', text: 'Don\u2019t', key: "don't" },
  { name: 'straight apostrophe', text: "don't", key: "don't" },
  { name: 'curly apostrophes inside a word', text: 'rock\u2019n\u2019roll', key: "rock'n'roll" },
  { name: 'opening curly apostrophe at the start is stripped', text: '\u2018tis', key: 'tis' },
  { name: 'trailing punctuation', text: 'Ran,', key: 'ran' },
  { name: 'guillemets and decomposed accent', text: '\u00abCafe\u0301\u00bb', key: 'caf\u00e9' },
  { name: 'whitespace collapses', text: '  New\tYork\n  City ', key: 'new york city' },
  { name: 'vietnamese capitals', text: '\u0110\u01af\u1edcNG', key: '\u0111\u01b0\u1eddng' },
  { name: 'devanagari word ending in a combining vowel sign', text: '\u0928\u092e\u0938\u094d\u0924\u0947', key: '\u0928\u092e\u0938\u094d\u0924\u0947' },
  { name: 'digits survive', text: '42!', key: '42' },
  { name: 'a run of trailing punctuation is stripped', text: 'Ran?!\u2026', key: 'ran' },
  { name: 'a no-break space collapses like any whitespace', text: 'New\u00a0York', key: 'new york' },
  { name: 'next line U+0085 is Unicode whitespace and collapses', text: 'New\u0085York', key: 'new york' },
  { name: 'U+FEFF is not Unicode whitespace and stays inside a word', text: 'New\ufeffYork', key: 'new\ufeffyork' },
  { name: 'a C0 control inside a word is dropped', text: 'a\u0001b', key: 'ab' },
  { name: 'C0 controls at the edges are dropped', text: '\u0002Run\u0000', key: 'run' },
  { name: 'DEL and C1 controls are dropped', text: 'x\u007fy\u009fz', key: 'xyz' },
  { name: 'a control between a letter and its mark is dropped before NFC', text: 'e\u0001\u0301', key: '\u00e9' },
  { name: 'a control is dropped after lowercasing, so it still ends a word for the final sigma', text: '\u0391\u03a3\u0001\u0392', key: '\u03b1\u03c2\u03b2' },
  { name: 'controls that are whitespace become a space', text: 'a\tb\u000bc\u0085d', key: 'a b c d' },
  { name: 'controls are dropped before whitespace collapses', text: 'a \u0001 b', key: 'a b' },
  { name: 'NFC, not NFKC: a ligature stays', text: '\ufb01le', key: '\ufb01le' },
  { name: 'an opening curly apostrophe inside a word is straightened', text: 'rock\u2018n\u2019roll', key: "rock'n'roll" },
  { name: 'capital J and a combining caron compose after lowercasing', text: 'J\u030c', key: '\u01f0' },
  { name: 'precomposed j with caron', text: '\u01f0', key: '\u01f0' },
  { name: 'capital H and a combining macron below compose after lowercasing', text: 'H\u0331', key: '\u1e96' },
  { name: 'Greek capital iota with dialytika and a combining tonos', text: '\u03aa\u0301', key: '\u0390' },
  { name: 'only punctuation', text: '\u2026,', key: '' },
  { name: 'empty', text: '', key: '' },
  ...[0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000]
    .map((code) => ({ name: `White_Space U+${code.toString(16).toUpperCase().padStart(4, '0')} collapses to one space`, text: `a${String.fromCodePoint(code)}b`, key: 'a b' })),
];

const web = (url: string) => ({ kind: 'web', url, title: 'Example' });
const pdf = (url: string | null, pageIndex = 3, fingerprint = '5f1c0a9e7b') => ({ kind: 'pdf', fingerprint, url, title: 'Paper', pageIndex });
const pages = [
  { name: 'web page with a real parameter', page: web('https://example.com/article?id=7'), pageKey: 'https://example.com/article?id=7' },
  { name: 'three utm parameters', page: web('https://example.com/article?utm_source=x&id=7&utm_medium=y&utm_campaign=z'), pageKey: 'https://example.com/article?id=7' },
  { name: 'fbclid and a fragment', page: web('https://example.com/article?id=7&fbclid=IwAR0abc#comments'), pageKey: 'https://example.com/article?id=7' },
  { name: 'only tracking parameters', page: web('https://example.com/a?utm_source=x&gclid=1'), pageKey: 'https://example.com/a' },
  { name: 'fragment only', page: web('https://example.com/a#top'), pageKey: 'https://example.com/a' },
  { name: 'empty query', page: web('https://example.com/a?'), pageKey: 'https://example.com/a' },
  { name: 'a name that only starts like utm is kept', page: web('https://example.com/a?utmost=1'), pageKey: 'https://example.com/a?utmost=1' },
  { name: 'empty parameters are dropped', page: web('https://example.com/a?&x=1&&y=2&'), pageKey: 'https://example.com/a?x=1&y=2' },
  { name: 'kept parameters keep their order', page: web('https://example.com/a?b=2&a=1'), pageKey: 'https://example.com/a?b=2&a=1' },
  { name: 'kept parameters keep their spelling', page: web('https://example.com/A?Q=1&x=A%20b+c'), pageKey: 'https://example.com/A?Q=1&x=A%20b+c' },
  {
    name: 'no URL parser: the host case and a default port are kept', page: web('https://Example.COM:443/a?q=A%20b&flag&utm_source=1'),
    pageKey: 'https://Example.COM:443/a?q=A%20b&flag',
  },
  {
    name: 'a tracking name matches only as written', page: web('https://example.com/a?UTM_source=x&utm%5Fsource=y&fbclid'),
    pageKey: 'https://example.com/a?UTM_source=x&utm%5Fsource=y',
  },
  { name: 'a string that is not a URL is cut the same way', page: web('not a url?utm_source=1&x#y'), pageKey: 'not a url?x' },
  { name: 'pdf from the web', page: pdf('https://example.com/files/paper.pdf'), pageKey: 'pdf:5f1c0a9e7b' },
  { name: 'same pdf from disk', page: pdf('file:///Users/me/Downloads/paper.pdf'), pageKey: 'pdf:5f1c0a9e7b' },
  { name: 'pdf without url', page: pdf(null), pageKey: 'pdf:5f1c0a9e7b' },
  { name: 'the pdf fingerprint keeps its case', page: pdf(null, 0, 'ABCDEF0123'), pageKey: 'pdf:ABCDEF0123' },
  { name: 'the cut is at the first #', page: web('https://example.com/a?id=1#x#y'), pageKey: 'https://example.com/a?id=1' },
  { name: 'every utm_ name is tracking', page: web('https://example.com/a?id=1&utm_term=x&utm_content=y&utm_id=z&utm_=w'), pageKey: 'https://example.com/a?id=1' },
  { name: 'fbclid and gclid match only the whole name', page: web('https://example.com/a?fbclid2=1&gclidx=2&xfbclid=3'), pageKey: 'https://example.com/a?fbclid2=1&gclidx=2&xfbclid=3' },
];

const context = (sentence: string) => ({ sentence, paragraph: sentence, before: '', after: '' });
type Case = { name: string; capture: Record<string, unknown>; mode: 'word' | 'passage'; pageKey: string; wordKey?: string; spotInput: string };
const id = (n: number) => `0196a3b2-0000-7000-8000-${String(n).padStart(12, '0')}`;
const anchor = { exact: 'ran', prefix: 'The dog ', suffix: ' home' };
const passage = (n: number, name: string, text: string, spotInput: string): Case => ({
  name, mode: 'passage', pageKey: 'https://example.com/a', spotInput,
  capture: { id: id(n), text, context: context('x'), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000000 + n },
});
const word = (n: number, name: string, text: string, key: string, sentence = 'x', spotInput = sentence): Case => ({
  name, mode: 'word', pageKey: 'https://example.com/a', wordKey: key, spotInput,
  capture: { id: id(n), text, context: context(sentence), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000000 + n },
});
const say = (n: number, name: string, text: string, url: string, spotInput: string): Case => ({
  name, mode: 'passage', pageKey: url, spotInput,
  capture: { id: id(n), text, context: context(''), page: web(url), anchor: null, capturedAt: 1763800000000 + n },
});
const cases: Case[] = [
  {
    name: 'word on a web page', mode: 'word', pageKey: 'https://example.com/article?id=7', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(1), text: 'Ran', context: context('The dog  ran home.'), page: web('https://example.com/article?id=7'), anchor, capturedAt: 1763800000000 },
  },
  {
    name: 'same word, same sentence, other page with utm and fbclid', mode: 'word', pageKey: 'https://example.com/other', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(2), text: 'ran', context: context('The dog ran home.'), page: web('https://example.com/other?utm_source=news&fbclid=x'), anchor, capturedAt: 1763800000001 },
  },
  {
    name: 'curly apostrophe word', mode: 'word', pageKey: 'https://example.com/a', wordKey: "don't", spotInput: 'i don\u2019t know',
    capture: { id: id(3), text: 'don\u2019t', context: context('I don\u2019t know'), page: web('https://example.com/a'), anchor: { exact: 'don\u2019t', prefix: 'I ', suffix: ' know' }, capturedAt: 1763800000002 },
  },
  {
    name: 'straight apostrophe word in the same sentence', mode: 'word', pageKey: 'https://example.com/a', wordKey: "don't", spotInput: "i don't know",
    capture: { id: id(4), text: "don't", context: context("I don't know"), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000003 },
  },
  {
    name: 'empty sentence hashes the lookup id', mode: 'word', pageKey: 'https://example.com/form', wordKey: 'hello', spotInput: id(5),
    capture: { id: id(5), text: 'hello', context: context('   '), page: web('https://example.com/form'), anchor: null, capturedAt: 1763800000004 },
  },
  {
    name: 'another empty sentence does not share the spot', mode: 'word', pageKey: 'https://example.com/form', wordKey: 'hello', spotInput: id(6),
    capture: { id: id(6), text: 'hello', context: context(''), page: web('https://example.com/form'), anchor: null, capturedAt: 1763800000005 },
  },
  {
    name: 'three words is still a word', mode: 'word', pageKey: 'https://example.com/a', wordKey: 'look it up', spotInput: 'please look it up now',
    capture: { id: id(7), text: 'look it up', context: context('Please look it up now'), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000006 },
  },
  {
    name: 'four words is a passage', mode: 'passage', pageKey: 'https://example.com/a', spotInput: 'please look it up',
    capture: { id: id(8), text: 'Please look it up', context: context('Please look it up now'), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000007 },
  },
  {
    name: 'a period makes a passage', mode: 'passage', pageKey: 'https://example.com/a', spotInput: 'go now.',
    capture: { id: id(9), text: 'Go now.', context: context('Go now.'), page: web('https://example.com/a'), anchor: { exact: 'Go now.', prefix: '', suffix: '' }, capturedAt: 1763800000008 },
  },
  {
    name: 'more than 40 characters is a passage', mode: 'passage', pageKey: 'https://example.com/a', spotInput: 'pneumonoultramicroscopicsilicovolcanoconiosis',
    capture: { id: id(10), text: 'Pneumonoultramicroscopicsilicovolcanoconiosis', context: context('x'), page: web('https://example.com/a'), anchor: null, capturedAt: 1763800000009 },
  },
  {
    name: 'pdf from the web', mode: 'word', pageKey: 'pdf:5f1c0a9e7b', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(11), text: 'ran', context: context('The dog ran home.'), page: pdf('https://example.com/files/paper.pdf'), anchor, capturedAt: 1763800000010 },
  },
  {
    name: 'same pdf from disk', mode: 'word', pageKey: 'pdf:5f1c0a9e7b', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(12), text: 'ran', context: context('The dog ran home.'), page: pdf('file:///Users/me/Downloads/paper.pdf'), anchor, capturedAt: 1763800000011 },
  },
  passage(13, 'an exclamation mark makes a passage', 'Go!', 'go!'),
  passage(14, 'a question mark makes a passage', 'Why?', 'why?'),
  passage(15, 'a semicolon makes a passage', 'yes;no', 'yes;no'),
  passage(16, 'a colon makes a passage', 'Note:', 'note:'),
  word(17, '40 characters is a word', 'a'.repeat(40), 'a'.repeat(40)),
  passage(18, '41 characters is a passage', 'a'.repeat(41), 'a'.repeat(41)),
  word(19, '40 astral letters are 40 characters, not 80 UTF-16 units', '\u{20000}'.repeat(40), '\u{20000}'.repeat(40)),
  word(20, 'words and characters are counted after whitespace collapses', `a${' '.repeat(40)}b\t\n`, 'a b'),
  word(21, 'characters are counted after NFC', 'e\u0301'.repeat(40), '\u00e9'.repeat(40)),
  passage(22, 'text with no letter or digit is a passage', '\u2026,', '\u2026,'),
  passage(23, 'empty text is a passage', '  ', ''),
  word(24, 'the word key in the spot is NFC after lowercasing', 'J\u030c', '\u01f0', 'J\u030c OK', '\u01f0 ok'),
  passage(25, 'U+0085 between words separates them', 'one\u0085two\u0085three\u0085four', 'one two three four'),
  passage(26, 'a U+FEFF at either end is not cut', '\ufeffGo now.\ufeff', '\ufeffgo now.\ufeff'),
  word(27, 'controls are dropped from the word and from the sentence', 'ran\u0001', 'ran', 'The dog ran\u0001 home.\u0002', 'the dog ran home.'),
  passage(28, 'controls are dropped from a passage', 'Go\u0000 now.', 'go now.'),
  word(29, 'leading whitespace is cut before words are counted', ' \tlook it up', 'look it up'),
  word(30, 'trailing whitespace is cut before words are counted', 'look it up \n', 'look it up'),
  passage(31, 'a passage is cut at both ends before it is hashed', '  Go now.\n', 'go now.'),
  word(32, 'digits alone are a word', '2026', '2026'),
  passage(33, 'a lone combining mark is not a letter', '\u0301', '\u0301'),
  passage(34, 'the 40 characters count spaces', `${'a'.repeat(20)} ${'b'.repeat(20)}`, `${'a'.repeat(20)} ${'b'.repeat(20)}`),
  passage(35, 'the 40 characters are code points, not graphemes', '\u0928\u092e\u0938\u094d\u0924\u0947'.repeat(7), '\u0928\u092e\u0938\u094d\u0924\u0947'.repeat(7)),
  {
    name: 'anchorless word on pdf page 0', mode: 'word', pageKey: 'pdf:5f1c0a9e7b', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(36), text: 'ran', context: context('The dog ran home.'), page: pdf(null, 0), anchor: null, capturedAt: 1763800000035 },
  },
  {
    name: 'anchorless word on pdf page 5, same sentence', mode: 'word', pageKey: 'pdf:5f1c0a9e7b', wordKey: 'ran', spotInput: 'the dog ran home.',
    capture: { id: id(37), text: 'ran', context: context('The dog ran home.'), page: pdf(null, 5), anchor: null, capturedAt: 1763800000036 },
  },
  say(38, 'a Vietnamese word to say in English is a passage', 'Th\u1eadt th\u00e0', 'meng:say', 'th\u1eadt th\u00e0'),
  say(39, 'the same Vietnamese asked as a sentence is another place', 'th\u1eadt th\u00e0', 'meng:say-sentence', 'th\u1eadt th\u00e0'),
];

const keysOf = (c: Case) => {
  const spotKey = c.mode === 'word' ? `${c.wordKey}\u0001${h(c.spotInput)}` : `\u0002${h(c.spotInput)}`;
  const page = c.capture.page as { kind: string; pageIndex?: number };
  const a = c.capture.anchor as typeof anchor | null;
  const placeKey = a === null
    ? h(JSON.stringify([c.pageKey, spotKey]))
    : h(JSON.stringify([c.pageKey, ...(page.kind === 'pdf' ? [page.pageIndex] : []), a.exact, a.prefix, a.suffix]));
  return c.mode === 'word'
    ? { mode: 'word', pageKey: c.pageKey, placeKey, spotKey, wordKey: c.wordKey }
    : { mode: 'passage', pageKey: c.pageKey, placeKey, spotKey };
};

const refs = [
  { name: 'lookup', ref: { family: 'lookup', id: id(1) }, rev: 1763800000000, key: id(1) },
  { name: 'lookup tombstone keeps the lookup family', ref: { family: 'lookup', id: id(1) }, rev: 1763800000123, key: id(1) },
  { name: 'word', ref: { family: 'word', lemma: 'run' }, rev: 7, key: 'run' },
  { name: 'word with non-ASCII lemma', ref: { family: 'word', lemma: '\u0111\u01b0\u1eddng' }, rev: 8, key: '\u0111\u01b0\u1eddng' },
  { name: 'dictionary', ref: { family: 'dictionary', wordKey: "don't" }, rev: 9, key: "don't" },
  { name: 'ignore page rule', ref: { family: 'ignore', scope: 'page', value: 'https://example.com/a' }, rev: 10, key: 'page\nhttps://example.com/a' },
  { name: 'ignore host rule', ref: { family: 'ignore', scope: 'host', value: 'example.com' }, rev: 11, key: 'host\nexample.com' },
];

const vectors = {
  about: 'Frozen outputs of the key rules in docs/design.md section 3.1 and of entityStamp. Changing one changes the contract between stores and versions.',
  keysVersion: 2,
  names: names.map(({ name, text, key }) => ({ name, text, wordKey: key, lemmaKey: key })),
  pages,
  captures: cases.map((c) => ({ name: c.name, capture: c.capture, keys: keysOf(c) })),
  stamps: refs.map(({ name, ref, rev, key }) => ({ name, ref, rev, stamp: stamp(ref.family, key, rev) })),
};
const ascii = JSON.stringify(vectors, null, 2).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
writeFileSync(process.argv[2] ?? new URL('./golden-vectors.json', import.meta.url), ascii + '\n');
