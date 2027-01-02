import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelLike, layerOfLabels, lineAround } from '../src/content/control.ts';
import type { Spot } from '../src/content/surface.ts';
import { EDIT_QUIET_MS, caretAt, copiesOf, editableAt, selectedRange, editingQuiet, findQuote, indexText, likeness, likenessAtMost, movesSelection, nodeAt, onSelection, quietAt } from '../src/content/surface.ts';
import { looksLikeCode, pick, stray } from '../src/content/words.ts';
import { onPage } from './page-fake.ts';

interface Fake { nodeType: number; parentNode: Fake | null; tagName?: string; data?: string; firstChild: Fake | null; nextSibling: Fake | null }
type Tree = string | [string, ...Tree[]];
const build = (tree: Tree): Fake => {
  if (typeof tree === 'string') return { nodeType: 3, data: tree, parentNode: null, firstChild: null, nextSibling: null };
  const [tag, ...children] = tree;
  const built = children.map(build);
  const made: Fake = { nodeType: 1, tagName: tag, parentNode: null, firstChild: built[0] ?? null, nextSibling: null };
  built.forEach((child, i) => Object.assign(child, { parentNode: made, nextSibling: built[i + 1] ?? null }));
  return made;
};
const textOf = (tree: Tree): string => indexText(build(tree) as unknown as Node).text;
const wordAt = (text: string, word: string, occurrence = 0): string => {
  let at = -1;
  for (let i = 0; i <= occurrence; i++) at = text.indexOf(word, at + 1);
  const [from, to] = pick(text, at, at + word.length, true)!;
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

test('Test 50: a place saved by 0.5.2, whose anchor held the marks and hidden words between its ends, is found again', () => {
  const page = 'Your plan was postponed.\nCopy\nRetry\nToday 7:32 AM\nThe town flourished. It grew.';
  for (const exact of ['flourished.', 'postponed.\nCopy\nRetry\nToday 7:32 AM\nThe town', 'town']) {
    const at = page.indexOf(exact);
    const anchor = { exact, prefix: page.slice(Math.max(0, at - 32), at), suffix: page.slice(at + exact.length, at + exact.length + 32) };
    assert.deepEqual(findQuote(page, { anchor, sentence: 'The town flourished.', forms: [] }), [at, at + exact.length], exact);
  }
});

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

test('Test 63: of places that read the same, the one nearest to where the quote was saved is it, also once the text shifted or changed around them', () => {
  const row = 'The mark is not a question, it is a finger on the page. ';
  const page = row.repeat(4);
  const at = (copy: number): number => row.length * copy + row.indexOf('finger');
  const saved = (copy: number): Spot => ({ anchor: { exact: 'finger', prefix: page.slice(Math.max(0, at(copy) - 32), at(copy)), suffix: page.slice(at(copy) + 6, at(copy) + 38) }, sentence: '', forms: [], near: at(copy) });
  for (const copy of [0, 1, 2, 3]) {
    assert.equal(findQuote(page, saved(copy))?.[0], at(copy), `copy ${copy}, unchanged`);
    assert.equal(findQuote(`Page 7\n${page}`, saved(copy))?.[0], at(copy) + 7, `copy ${copy}, a little further on`);
    assert.equal(findQuote(page.slice(4), saved(copy))?.[0], at(copy) - 4, `copy ${copy}, a little before`);
    const changed = page.replaceAll('not a question', 'no question');
    assert.equal(findQuote(changed, saved(copy))?.[0], at(copy) - 3 * (copy + 1), `copy ${copy}, words changed around every copy`);
  }
  const { near: _near, ...unplaced } = saved(2);
  assert.equal(findQuote(page, unplaced)?.[0], at(0), 'with no saved place, the first');
  assert.equal(findQuote(row.repeat(40), { ...saved(0), near: row.length * 30 + row.indexOf('finger'), anchor: { ...saved(1).anchor, suffix: ' on the pages' } })?.[0], row.length * 30 + row.indexOf('finger'), 'past the shortlist');
});

test('Test 63: the surroundings of a quote count before how near it is', () => {
  const page = 'The vote was close.\nThe committee will postpone the vote until next week.';
  const at = page.lastIndexOf('vote');
  assert.equal(findQuote(page, { anchor: { exact: 'vote', prefix: 'The ', suffix: ' was close.' }, sentence: '', forms: [], near: at })?.[0], 4);
});

test('Test 63: a quote that repeats itself is found where it was saved, also over the match before it', () => {
  const row = 'Total 10 10 10 10 end';
  const spot: Spot = { anchor: { exact: '10 10', prefix: 'Total 10 ', suffix: ' 10 end' }, sentence: '', forms: [], near: 9 };
  assert.deepEqual(findQuote(row, spot), [9, 14]);
  assert.deepEqual(copiesOf(row, spot.anchor), [6, 9, 12]);
  assert.deepEqual(copiesOf(`ſ ${row}`, spot.anchor), [8, 11, 14], 'in a text scanned with the pattern alone');
  assert.deepEqual(findQuote(`A ${row}`, spot), [11, 16], 'also once the text shifted');
});

test('likeness is 1 for equal strings and falls with each edit', () => {
  assert.equal(likeness('abcd', 'abcd'), 1);
  assert.equal(likeness('abcd', 'abed'), 0.75);
  assert.equal(likeness('', 'abcd'), 0);
});

test('likenessAtMost is never below likeness', () => {
  let seed = 3;
  const next = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const text = (): string => Array.from({ length: Math.floor(next() * 12) }, () => 'ab cdé'[Math.floor(next() * 6)]).join('');
  for (let i = 0; i < 5000; i++) {
    const [a, b] = [text(), text()];
    assert.ok(likenessAtMost(a, b) >= likeness(a, b), `${a} / ${b}`);
  }
  assert.equal(likenessAtMost('abcd', 'dcba'), 1);
  assert.equal(likenessAtMost('abcd', 'wxyz'), 0);
});

test('on a page where many lookups are drawn, each finds its place as it would alone, also after a word, a case change, a cut word or a letter that folds apart', () => {
  const words = ['vote', 'votes', 'Vote', 'revote', 'vote-day', "vote's", 'the', 'until'];
  const page = Array.from({ length: 400 }, (_, i) => words[(i * 7) % words.length]).join(' ');
  const spots: Spot[] = [];
  for (let at = 0; at < page.length - 20; at += 37) {
    const start = page.lastIndexOf(' ', at) + 1;
    const end = page.indexOf(' ', start);
    const cut = at % 3 === 0 ? end - 1 : end;
    spots.push({ anchor: { exact: page.slice(start, cut), prefix: page.slice(Math.max(0, start - 32), start), suffix: page.slice(cut, cut + 32) }, sentence: '', forms: ['votes'] });
  }
  // Two texts in turn: each search starts afresh, as for a page that draws one lookup.
  const alone = spots.map((spot, i) => findQuote(i % 2 === 0 ? page : `${page} `, spot));
  assert.ok(alone.filter((at) => at !== null).length > spots.length / 2);
  assert.deepEqual(spots.map((spot) => findQuote(page, spot)), alone);
  const folded = `ſ ${page}`;
  assert.deepEqual(spots.map((spot) => findQuote(folded, spot)), alone.map((at) => (at === null ? null : [at[0] + 2, at[1] + 2])));
});

test('on a long page, whose letters are told apart piece by piece, a word keeps its place wherever a piece ends in it', () => {
  // U+1D44E, a letter of formulas, takes two places in a string, and the words stand at every distance from the end of a piece.
  const word = (i: number): string => `${'đ'.repeat(i % 3)}${'\u{1d44e}'.repeat(4)}${i}`;
  const spots: Spot[] = [];
  let page = '';
  for (let i = 0; i < 40; i++) {
    page = page.padEnd(8192 * (i + 1) - (i % 10), 'of ');
    page += ` ${word(i)} `;
    spots.push({ anchor: { exact: word(i), prefix: 'of ', suffix: ' of' }, sentence: '', forms: [] });
  }
  assert.deepEqual(spots.map((spot) => findQuote(page, spot)?.[0]), spots.map(({ anchor }) => page.indexOf(anchor.exact)));
});

test('a quote saved from inside a word may still match inside a word', () => {
  const text = 'Press undo to go back.';
  const spot: Spot = { anchor: { exact: 'un', prefix: 'Press ', suffix: 'do to go back.' }, sentence: '', forms: [] };
  assert.deepEqual(findQuote(text, spot), [6, 8]);
});

test('a whole-word quote skips its letters inside longer words, then finds the word, also next to accents, marks and letters outside the BMP', () => {
  const spot = (exact: string, prefix: string, suffix: string): Spot => ({ anchor: { exact, prefix, suffix }, sentence: '', forms: [] });
  assert.deepEqual(findQuote('aaa aa', spot('aa', 'aaa ', '')), [4, 6]);
  assert.deepEqual(findQuote('caf\u00e9 vote', spot('vote', 'café ', '')), [5, 9]);
  assert.equal(findQuote('re\u0301vote', spot('vote', ' ', '')), null);
  assert.equal(findQuote('\u{1d49c}vote', spot('vote', '', '')), null);
  assert.deepEqual(findQuote('\u{1d49c} vote', spot('vote', ' ', '')), [3, 7]);
  assert.equal(findQuote('votes', spot('vote', '', '')), null);
  assert.deepEqual(findQuote('voté, vote.', spot('vote', ' ', '.')), [6, 10]);
});

test('in a short text a quote is found whatever its case and spacing, and one with a word the text lacks is not, nor are its other forms', () => {
  const spot = (exact: string, forms: string[] = []): Spot => ({ anchor: { exact, prefix: 'the ', suffix: ' until' }, sentence: '', forms });
  assert.deepEqual(findQuote('Postpone THE Vote until May.', spot('vote')), [13, 17]);
  assert.deepEqual(findQuote('postpone the  vote\nuntil', spot('the vote')), [9, 18]);
  assert.deepEqual(findQuote('postpone the votes until', spot('vote', ['votes'])), [13, 18]);
  assert.equal(findQuote('postpone the ballot until', spot('vote', ['votes'])), null);
  assert.equal(findQuote('postpone the vote until', spot('the poll')), null);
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

const picked = (text: string, selected: string, snapToWord = true, occurrence = 0): string | null => {
  let at = -1;
  for (let i = 0; i <= occurrence; i++) at = text.indexOf(selected, at + 1);
  const range = pick(text, at, at + selected.length, snapToWord);
  return range === null ? null : text.slice(range[0], range[1]);
};

test('a selection with no letter of its own takes nothing, and never grows into the word next to it', () => {
  const text = 'The quick brown fox, jumps.\n\nOver the dog';
  assert.equal(picked(text, ' ', true, 1), null, 'a double click on the space between "quick" and "brown"');
  assert.equal(picked(text, ' ', false, 1), null, 'with snapping off too');
  assert.equal(picked(text, ','), null, 'a comma does not grow back into "fox"');
  assert.equal(picked(text, '.'), null);
  assert.equal(picked(text, '\n\n'), null, 'a blank line does not grow into "Over"');
  assert.equal(picked('Chapter 12 starts', '12'), null);
  assert.equal(picked('a — b', '—'), null);
});

test('one letter dragged inside a longer word is a slip, a whole word or a one-letter word is not', () => {
  const text = 'I read a book about the island';
  assert.equal(picked(text, 'o', true, 0), null, 'one letter of "book"');
  assert.equal(picked(text, 'o', false, 0), null);
  assert.equal(picked(text, 'oo'), 'book', 'two letters are on purpose and grow to the word');
  assert.equal(picked(text, 'a', true, 1), 'a', 'the word "a" itself');
  assert.equal(picked(text, 'I'), 'I');
  assert.equal(picked(text, 'book'), 'book');
  assert.equal(picked(text, ' book '), 'book');
  assert.equal(picked(text, 'read a b'), 'read a', 'one letter of the next word, dragged along with whole ones, is let go');
  assert.equal(picked(text, 'read a bo'), 'read a book');
  assert.equal(stray(text, text.indexOf('o'), text.indexOf('o') + 1), true);
  assert.equal(stray('page 7 of 9', 5, 6), false, 'a digit may be highlighted in a PDF');
});

test('Test 50: a word is taken whole: its hyphens, digits, dots and signs with it, in its own script', () => {
  assert.equal(picked('The state-owned firm', 'owned'), 'state-owned');
  assert.equal(picked("You don't say", 'don'), "don't");
  assert.equal(picked('New COVID-19 cases', 'COVID'), 'COVID-19');
  assert.equal(picked('Levels of TNF-α rose', 'TNF'), 'TNF-α');
  assert.equal(picked('She takes β-blockers daily', 'blockers'), 'β-blockers');
  assert.equal(picked('The B2B market', 'B', true), 'B2B', 'no letter stands beside it');
  assert.equal(picked('The B2B market', 'The B'), 'The B2B');
  assert.equal(picked('A 1.5-litre pan', 'litre'), '1.5-litre');
  assert.equal(picked('The U.S. economy', 'U'), 'U.S.');
  assert.equal(picked('The U.S. economy', '.'), 'U.S.', 'a double click on the dot in it');
  assert.equal(picked('Our R&D team', 'R'), 'R&D');
  assert.equal(picked('An A/B test', 'A/B'), 'A/B');
  assert.equal(picked('Written in C++ here', 'C'), 'C++');
  assert.equal(picked('An X-ray scan', 'X'), 'X-ray');
  assert.equal(picked('使用Kubernetes部署', 'Kuber'), 'Kubernetes');
  assert.equal(picked('The vote — postponed again', 'postponed'), 'postponed', 'a dash parts two words');
});

test('Test 50: the marks beside a word or two are let go, a short whole sentence and a passage keep theirs', () => {
  assert.equal(picked('The town flourished. Then', 'flourished.'), 'flourished', 'with its stop it would be a passage');
  assert.equal(picked('An “ambitious” plan', '“ambitious”'), 'ambitious');
  assert.equal(picked('The plan (see below) holds', '(see below)'), 'see below');
  assert.equal(picked('It was _serendipity_ then', '_serendipity_'), 'serendipity', 'stars and underscores mark a word in plain text');
  assert.equal(picked('The town grew and flourished. Then', 'town grew and flourished.'), 'town grew and flourished.');
  assert.equal(picked('It ended. The town grew and flourished.', '. The town grew and'), 'The town grew and', 'the stop of the word before');
  const text = 'It snowed. Nobody came. We left.';
  const at = text.indexOf('Nobody');
  assert.deepEqual(pick(text, at, at + 12, true, () => true), [at, at + 12]);
});

test('links, e-mail addresses, paths and code are left to copy', () => {
  for (const token of ['https://example.com/a', 'www.example.com', 'me@example.test', 'snake_case', 'a=b', 'src/content/page.ts', 'run()', '<div>', 'C:\\Users'])
    assert.equal(looksLikeCode(token), true, token);
  for (const token of ['well-being', "don't", 'and/or', 'e.g.', 'word(s)', 'COVID-19', 'U.S.', 'read the docs at home'])
    assert.equal(looksLikeCode(token), false, token);
  assert.equal(picked('see https://example.com/a now', 'example'), 'example', 'a word dragged inside a link is still a word');
  assert.equal(picked('call snake_case here', 'snake_case'), null);
});

interface Fake2 { tag: string; attrs: Record<string, string>; parent: Fake2 | null; text: string; editable: boolean }
const element = (tag: string, attrs: Record<string, string>, parent: Fake2 | null, text = '', editable = false): Fake2 => ({ tag, attrs, parent, text, editable });
const asNode = (one: Fake2): Node => {
  const matches = (el: Fake2, selector: string): boolean =>
    selector.split(',').map((part) => part.trim()).some((part) => {
      const role = /^\[role="(\w+)"\]$/.exec(part);
      return role === null ? part === el.tag : el.attrs['role'] === role[1];
    });
  const wrap = (el: Fake2): unknown => ({
    nodeType: 1, isContentEditable: el.editable, textContent: el.text, parentElement: el.parent === null ? null : wrap(el.parent),
    closest(selector: string) {
      for (let at: Fake2 | null = el; at !== null; at = at.parent) if (matches(at, selector)) return wrap(at);
      return null;
    },
  });
  return { nodeType: 3, parentElement: wrap(one) } as unknown as Node;
};

test('a selection in a short button label stays quiet, a long clickable card and an editor do not', () => {
  const body = element('body', {}, null, 'page');
  assert.equal(quietAt({ commonAncestorContainer: asNode(element('span', {}, element('button', {}, body, 'Subscribe'), 'Subscribe')) }), true);
  assert.equal(quietAt({ commonAncestorContainer: asNode(element('span', {}, element('div', { role: 'tab' }, body, 'Overview'))) }), true);
  const editor = { commonAncestorContainer: asNode(element('p', {}, body, 'Hello', true)) };
  assert.equal(quietAt(editor), false, 'a rich text editor follows the editing rule instead');
  assert.equal(editableAt(editor), true);
  assert.equal(editableAt({ commonAncestorContainer: asNode(element('p', {}, body, 'Plain text')) }), false);
  const card = element('div', { role: 'button' }, body, 'A long post that a feed wraps in one clickable card, which people read word by word and look words up in.');
  assert.equal(quietAt({ commonAncestorContainer: asNode(element('p', {}, card)) }), false);
  assert.equal(quietAt({ commonAncestorContainer: asNode(element('p', {}, body, 'Plain text')) }), false);
});

test('in a field or an editor the M dot waits for a mouse selection made a while after the last keystroke', () => {
  const now = 100_000;
  assert.equal(editingQuiet(true, now, null), false, 'nothing typed in this frame: a selection to read');
  assert.equal(editingQuiet(true, now, now - EDIT_QUIET_MS - 1), false, 'typed a while ago');
  assert.equal(editingQuiet(true, now, now - 500), true, 'a word selected right after typing is being edited');
  assert.equal(editingQuiet(false, now, null), true, 'Shift and the arrows select to edit');
});

test('only keys that move a selection offer the M dot again, not a capital typed with Shift', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) assert.equal(movesSelection(key), true, key);
  for (const key of ['A', 'Shift', 'Tab', 'Enter', 'm']) assert.equal(movesSelection(key), false, key);
});

type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
const textAt = (...rects: Edges[]): Parameters<typeof onSelection>[0] => ({
  getClientRects: () => rects as unknown as DOMRectList,
  getBoundingClientRect: () => ({
    left: Math.min(...rects.map((one) => one.left)), right: Math.max(...rects.map((one) => one.right)),
    top: Math.min(...rects.map((one) => one.top)), bottom: Math.max(...rects.map((one) => one.bottom)),
  }) as DOMRect,
});

test('a double click counts only when the pointer rests on the text it selected', () => {
  const brown = { left: 100, right: 150, top: 10, bottom: 34 };
  assert.equal(onSelection(textAt(brown), 2, 120, 20), true);
  assert.equal(onSelection(textAt(brown), 2, 150.5, 20), true, 'on the last pixel of the word');
  assert.equal(onSelection(textAt(brown), 2, 97, 20), false, 'on the space before it');
  assert.equal(onSelection(textAt(brown), 2, 120, 40), false, 'in the margin under the line');
  assert.equal(onSelection(textAt(brown, { left: 0, right: 40, top: 34, bottom: 58 }), 2, 20, 40), true, 'on the second line of a selection');
});

// On the page of `onPage` a letter is 8px wide and 16px high, and a line starts 40px under the one before: the gap between two lines is 24px. The first line lies from 164 to 180.
test('a triple click counts anywhere on the lines of its paragraph, the gaps between them included', () => {
  onPage([['p', 'The harbour town was resilient', ['br'], 'after every ', ['b', 'storm']], ['h2', 'Next']], ({ body, tripleClick }) => {
    const range = tripleClick('The harbour', 'Next');
    const on = (x: number, y: number, clicks = 3): boolean => onSelection(range, clicks, x, y, body.querySelector('p'));
    assert.equal(on(50, 170), true, 'on a word');
    assert.equal(on(50, 190), true, 'between two lines');
    assert.equal(on(50, 190, 2), false, 'a double click there took the nearest word');
    assert.equal(on(50, 190, 4), true, 'a fourth click keeps the paragraph');
    assert.equal(on(50, 152), true, 'above the letters of the first line');
    assert.equal(on(50, 232), true, 'under the letters of the last line');
    assert.equal(on(220, 215), true, 'after the end of a short last line');
    assert.equal(on(400, 170), false, 'in the margin of the page');
    assert.equal(on(50, 140), false, 'well above the paragraph');
  });
});

test('quick clicks on an icon near a text show no dot, though they take the text', () => {
  onPage([['p', ['i', { box: '0,120,20,140' }], 'The harbour town', ['br'], 'was resilient'], ['h2', 'Next']], ({ body, tripleClick }) => {
    const range = tripleClick('The harbour', 'Next');
    assert.equal(onSelection(range, 3, 50, 190, body.querySelector('i')), false, 'the pointer is on the icon');
    assert.equal(onSelection(range, 3, 50, 190, body.querySelector('p')), true, 'the pointer is on the paragraph');
  });
});

test('the elements between a paragraph and the next text are no part of it', () => {
  onPage([['p', 'OK, got it'], ['div', { box: '0,0,10,10' }, ['ul', { visibility: 'hidden' }, 'A hidden menu that is much wider than the button'], ['li', { userSelect: 'none' }, 'A label that is much wider than the button, and not for selecting']], ['h2', 'Next']], ({ body, tripleClick }) => {
    const range = tripleClick('OK', 'Next');
    assert.equal(onSelection(range, 3, 40, 150, body), true, 'just above its letters');
    assert.equal(onSelection(range, 3, 140, 170, body), false, 'beside it, in the blank of a wider box');
    assert.equal(onSelection(range, 3, 40, 240, body), false, 'under it, over what cannot be selected');
  });
});

test('a triple click in a field, whose text is no range of the page, counts in the box around its lines', () => {
  onPage([['p', 'A page']], () => {
    const text = textAt({ left: 20, right: 500, top: 26, bottom: 44 }, { left: 20, right: 90, top: 56, bottom: 74 });
    assert.equal(onSelection(text, 3, 100, 50), true, 'between two lines');
    assert.equal(onSelection(text, 3, 700, 50), false, 'beside them');
  });
});

test('the first letter taken belongs to the node that holds it, not to the line the selection started on', () => {
  const index = indexText(build(['div', ['div', 'oke anh êi'], ['div', 'Copy message link']]) as unknown as Node);
  assert.equal(index.text, 'oke anh êi\nCopy message link');
  const start = index.text.indexOf('\n');
  const [from, to] = pick(index.text, start, index.text.indexOf(' message'), true)!;
  assert.equal(index.text.slice(from, to), 'Copy');
  const [node, offset] = nodeAt(index, from, false)!;
  assert.deepEqual([(node as unknown as Fake).data, offset], ['Copy message link', 0], 'a drag from the end of "oke anh êi" reads its sentence from the line it took');
  assert.equal((nodeAt(index, 10, true)![0] as unknown as Fake).data, 'oke anh êi', 'as the end of a range, the boundary belongs to the first node');
});

test('a label is short and has no stop at its end; a comment without one reads the same, so its place decides', () => {
  for (const line of ['Copy message link', 'Confirm permanent deletion', 'Save as…', 'Open file...', 'That sunset is breathtaking']) assert.equal(labelLike(line), true, line);
  for (const line of ['You will lose every word you saved.', 'Delete it?', '“Wait!”', 'By continuing you agree to the terms of service and the privacy policy of this site'])
    assert.equal(labelLike(line), false, line);
  assert.equal(lineAround('Title\nFirst line\nLast', 8), 'First line');
  assert.equal(lineAround('One line', 0), 'One line');
});

test('a layer of short labels may be a menu or a toast, one that holds a sentence or much text is not', () => {
  assert.equal(layerOfLabels('Copy message link\nPin message\nDelete permanently'), true);
  assert.equal(layerOfLabels('Conversation archived\nUndo'), true);
  assert.equal(layerOfLabels('Read the full story\nThe merger was approved by regulators after a lengthy review that lasted two years.'), false);
  assert.equal(layerOfLabels('Pin message\n'.repeat(40)), false);
});

test('selectedRange follows a selection into the open shadow roots of the page, one root at a time', () => {
  class FakeElement { shadowRoot: { name: string } | null = null; childNodes: unknown[] = []; }
  const saved = { Element: globalThis.Element };
  Object.assign(globalThis, { Element: FakeElement });
  try {
    // body > example (open root A) > editor (open root B) > text "stubborn child"
    const text = { childNodes: [] };
    const rootB = { name: 'B', childNodes: [text] };
    const editor = new FakeElement();
    editor.shadowRoot = rootB;
    const rootA = { name: 'A', childNodes: [editor] };
    const example = new FakeElement();
    example.shadowRoot = rootA;
    const body = { childNodes: [example] };
    const asked: string[][] = [];
    const range = (startContainer: unknown, startOffset: number, endContainer: unknown, endOffset: number) =>
      ({ startContainer, startOffset, endContainer, endOffset, collapsed: startContainer === endContainer && startOffset === endOffset });
    const selection = {
      rangeCount: 1,
      isCollapsed: true,
      getRangeAt: () => range(body, 0, body, 0),
      getComposedRanges: ({ shadowRoots }: { shadowRoots: { name: string }[] }) => {
        asked.push(shadowRoots.map((root) => root.name));
        return [shadowRoots.length === 1 ? range(rootA, 0, rootA, 1) : range(text, 0, text, 8)];
      },
    };
    const made: unknown[] = [];
    const make = () => ({ setStart: (...at: unknown[]) => made.push(['start', ...at]), setEnd: (...at: unknown[]) => made.push(['end', ...at]) }) as unknown as Range;
    assert.notEqual(selectedRange(selection as unknown as Selection, make), null);
    assert.deepEqual(asked, [['A'], ['A', 'B']], 'the first answer is the inner host, so its root is given next');
    assert.deepEqual(made, [['start', text, 0], ['end', text, 8]]);

    const old = { ...selection, getComposedRanges: undefined };
    assert.equal(selectedRange(old as unknown as Selection, make), null, 'before Chrome 137 such a selection stays unread, as it did');
    const caret = { ...selection, getRangeAt: () => range(text, 3, text, 3) };
    assert.equal(selectedRange(caret as unknown as Selection, make), null, 'a caret in plain text is no selection');
    const closed = new FakeElement();
    const inClosed = { ...selection, getRangeAt: () => range({ childNodes: [closed] }, 0, {}, 0) };
    assert.equal(selectedRange(inClosed as unknown as Selection, make), null, 'a closed shadow root is not walked into');
    const plain = { rangeCount: 1, isCollapsed: false, getRangeAt: () => 'page range' };
    assert.equal(selectedRange(plain as unknown as Selection, make), 'page range' as unknown as Range);
    assert.equal(selectedRange(null, make), null);
  } finally {
    Object.assign(globalThis, saved);
  }
});
