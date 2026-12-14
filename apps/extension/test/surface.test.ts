import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Spot } from '../src/content/surface.ts';
import { caretAt, findQuote, indexText, likeness, snap } from '../src/content/surface.ts';

interface Fake { nodeType: number; tagName?: string; data?: string; firstChild: Fake | null; nextSibling: Fake | null }
type Tree = string | [string, ...Tree[]];
const build = (tree: Tree): Fake => {
  if (typeof tree === 'string') return { nodeType: 3, data: tree, firstChild: null, nextSibling: null };
  const [tag, ...children] = tree;
  const built = children.map(build);
  built.forEach((child, i) => { child.nextSibling = built[i + 1] ?? null; });
  return { nodeType: 1, tagName: tag, firstChild: built[0] ?? null, nextSibling: null };
};
const textOf = (tree: Tree): string => indexText(build(tree) as unknown as Node).text;
const wordAt = (text: string, word: string, occurrence = 0): string => {
  let at = -1;
  for (let i = 0; i <= occurrence; i++) at = text.indexOf(word, at + 1);
  const [from, to] = snap(text, at, at + word.length);
  return text.slice(from, to);
};

const item = (text: string): Tree => ['li', ['div', ['p', text]]];
const LIST: Tree = ['div', ['p', 'Additional factors that affect your usage limits include:'], ['ul', item('Message length'), item('File attachment size'), item('Current conversation length'), item('Tool usage')]];

test('list items written with no whitespace between them stay apart in the index', () => {
  const text = textOf(LIST);
  assert.equal(text, 'Additional factors that affect your usage limits include:\nMessage length\nFile attachment size\nCurrent conversation length\nTool usage');
  assert.equal(wordAt(text, 'length'), 'length', 'a double click on "length" does not grow into "lengthFile"');
  assert.equal(wordAt(text, 'length', 1), 'length');
});

test('paragraphs, headings, cells and <br> each end a run of text, inline tags do not', () => {
  assert.equal(textOf(['div', ['h2', 'Title'], ['p', 'one ', ['b', 'bold'], 'er'], ['p', 'two']]), 'Title\none bolder\ntwo');
  assert.equal(textOf(['table', ['tr', ['td', 'cell'], ['td', 'next']]]), 'cell\nnext');
  assert.equal(textOf(['p', 'line', ['br'], 'break']), 'line\nbreak');
  assert.equal(textOf(['li', 'outer', ['ul', ['li', 'inner']], 'tail']), 'outer\ninner\ntail');
});

test('the nodes and starts of the index point at the text of each node, around the breaks', () => {
  const index = indexText(build(LIST) as unknown as Node);
  for (const [i, node] of index.nodes.entries()) assert.equal(index.text.slice(index.starts[i], index.starts[i]! + node.data.length), node.data);
});

test('script, style and the popup root add no text', () => {
  assert.equal(textOf(['div', ['p', 'seen'], ['script', 'var x'], ['meng-root', 'popup'], ['p', 'too']]), 'seen\ntoo');
});

const PAGE = 'Header\nThe committee will postpone the vote until next week. Critics say the delay is political.\nMore news\nThe vote was close.';
const spotAt = (text: string, word: string, forms: string[] = []): Spot => {
  const at = text.indexOf(word);
  const sentence = 'The committee will postpone the vote until next week.';
  return { anchor: { exact: word, prefix: text.slice(Math.max(0, at - 32), at), suffix: text.slice(at + word.length, at + word.length + 32) }, sentence, forms };
};
const around = (text: string, at: [number, number] | null): string | null => (at === null ? null : `${text.slice(Math.max(0, at[0] - 13), at[0])}[${text.slice(at[0], at[1])}]`);

test('the place is found again when the page is unchanged, or changed away from it', () => {
  const spot = spotAt(PAGE, 'vote');
  assert.equal(around(PAGE, findQuote(PAGE, spot)), 'postpone the [vote]');
  const banner = `3 min ago\n${PAGE}`;
  assert.equal(around(banner, findQuote(banner, spot)), 'postpone the [vote]');
});

test('whitespace, line breaks and case next to the place do not lose it', () => {
  const spot = spotAt(PAGE, 'vote');
  for (const changed of [PAGE.replace('the vote', 'the  vote'), PAGE.replace('the vote until', 'the\nvote until'), PAGE.replace('postpone the vote', 'Postpone The Vote')]) {
    const at = findQuote(changed, spot);
    assert.notEqual(at, null, changed);
    assert.match(changed.slice(at![0] - 14, at![1]), /postpone\s+the\s+vote$/i);
  }
});

test('a small edit to the sentence keeps the place', () => {
  const edited = PAGE.replace('until next week', 'until Friday');
  assert.equal(around(edited, findQuote(edited, spotAt(PAGE, 'vote'))), 'postpone the [vote]');
});

test('when the sentence is gone, the same word elsewhere on the page is not taken for the place', () => {
  const spot = spotAt(PAGE, 'vote');
  assert.equal(findQuote(PAGE.replace('will postpone the vote until next week', 'has delayed the decision'), spot), null);
  assert.equal(findQuote(PAGE.replace('postpone the vote until', 'postpone the voting until'), spot), null);
});

test('another form of the lemma in the same sentence is the place', () => {
  const changed = PAGE.replace('postpone the vote until', 'postpone the votes until');
  assert.equal(around(changed, findQuote(changed, spotAt(PAGE, 'vote', ['votes', 'voted']))), 'postpone the [votes]');
});

test('of two copies of the quote, the one whose surroundings match wins', () => {
  const twice = 'The vote was close.\nThe committee will postpone the vote until next week.';
  assert.equal(around(twice, findQuote(twice, spotAt(PAGE, 'vote'))), 'postpone the [vote]');
});

test('likeness is 1 for equal strings and falls with each edit', () => {
  assert.equal(likeness('abcd', 'abcd'), 1);
  assert.equal(likeness('abcd', 'abed'), 0.75);
  assert.equal(likeness('', 'abcd'), 0);
});

test('a quote saved from inside a word may still match inside a word', () => {
  const text = 'Press undo to go back.';
  const spot: Spot = { anchor: { exact: 'un', prefix: 'Press ', suffix: 'do to go back.' }, sentence: '', forms: [] };
  assert.deepEqual(findQuote(text, spot), [6, 8]);
});

test('a page of 30,000 paragraphs is indexed in linear time', () => {
  const page: Tree = ['body', ...Array.from({ length: 30_000 }, (_, i): Tree => ['p', `Paragraph ${i} says something about the weather today.`])];
  const root = build(page) as unknown as Node;
  const started = performance.now();
  const index = indexText(root);
  const spent = performance.now() - started;
  assert.equal(index.nodes.length, 30_000);
  assert.ok(index.text.startsWith('Paragraph 0 says') && index.text.endsWith('Paragraph 29999 says something about the weather today.'));
  assert.equal(index.text.slice(index.starts[1]!, index.starts[1]! + 11), 'Paragraph 1');
  assert.ok(spent < 300, `indexing took ${Math.round(spent)} ms`);
});

test('caretAt: a caret inside a form field is no boundary point, so nothing is under the pointer', () => {
  class FakeCharacterData { constructor(readonly length: number) {} readonly nodeType = 3; readonly childNodes = []; }
  const field = { nodeType: 1, childNodes: [] };
  const text = new FakeCharacterData(5);
  const doctype = { nodeType: 10, childNodes: [] };
  let caret: { offsetNode: unknown; offset: number } | null = null;
  const saved = { document: globalThis.document, Node: globalThis.Node, CharacterData: globalThis.CharacterData };
  Object.assign(globalThis, { document: { caretPositionFromPoint: () => caret }, Node: { DOCUMENT_TYPE_NODE: 10 }, CharacterData: FakeCharacterData });
  try {
    caret = { offsetNode: field, offset: 7 };
    assert.equal(caretAt(1, 1), null, 'the offset counts characters of the value, the input has no children');
    caret = { offsetNode: field, offset: 0 };
    assert.deepEqual(caretAt(1, 1), { node: field, offset: 0 });
    caret = { offsetNode: text, offset: 5 };
    assert.deepEqual(caretAt(1, 1), { node: text, offset: 5 });
    caret = { offsetNode: text, offset: 6 };
    assert.equal(caretAt(1, 1), null);
    caret = { offsetNode: doctype, offset: 0 };
    assert.equal(caretAt(1, 1), null);
    caret = null;
    assert.equal(caretAt(1, 1), null);
  } finally {
    Object.assign(globalThis, saved);
  }
});
