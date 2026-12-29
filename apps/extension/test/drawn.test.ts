import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Capture } from '@meng/domain';
import { runsOf } from '../src/content/marks.ts';
import { textSurface } from '../src/content/surface.ts';
import type { Tree } from './page-fake.ts';
import { onPage } from './page-fake.ts';

const capture = (trees: Tree[], from: string, to = from): Capture | null => onPage(trees, ({ body, select }) =>
  textSurface(() => body, () => ({ kind: 'web', url: 'https://x.test/', title: 'T' }), { snapToWord: () => true, version: () => 0 }).captureSelection(select(from, to)));
/** The text a lookup takes, or null. */
const taken = (trees: Tree[], from: string, to = from): string | null => capture(trees, from, to)?.text ?? null;
const sentence = (trees: Tree[], from: string, to = from): string | undefined => capture(trees, from, to)?.context.sentence;

test('Test 50: what the page keeps from being selected or out of sight is not part of a selection over it', () => {
  const said: Tree = ['p', 'Your plan was postponed.'];
  const reply: Tree = ['p', 'We will let you know.'];
  const over = (between: Tree): string | null => taken([said, between, reply], 'Your plan', 'let you know.');
  const whole = 'Your plan was postponed.\nWe will let you know.';
  assert.equal(over(['div', { userSelect: 'none' }, 'Copy']), whole, 'the buttons under a message');
  assert.equal(over(['div', { opacity: '0' }, 'Today 7:32 AM']), whole, 'a time shown on hover');
  assert.equal(over(['div', { visibility: 'hidden' }, 'Retry']), whole);
  assert.equal(over(['div', { width: '1px', overflow: 'hidden' }, 'Message from Meng']), whole, 'words for screen readers');
  assert.equal(over(['div', { textIndent: '1' }, 'Logo']), whole, 'text pushed off the page');
  assert.equal(over(['div', { '-webkit-text-security': 'disc' }, 'hunter2']), whole, 'letters drawn as dots');
  assert.equal(over(['div', 'See more']), 'Your plan was postponed.\nSee more\nWe will let you know.', 'text that is plainly there stays');
});

test('Test 50: a page may lay unseen text over a picture of it, and it is read when nothing else is selected, but never letters drawn as dots', () => {
  assert.equal(taken([['p', { opacity: '0' }, 'A scanned page about frost.']], 'frost'), 'frost');
  assert.equal(taken([['p', { '-webkit-text-security': 'disc' }, 'correct horse']], 'horse'), null);
  assert.equal(taken([['p', { width: '1px', overflow: 'hidden' }, 'Message from Meng']], 'Message'), null);
});

test('Test 50: a name set in the line that cannot be selected is read as part of its sentence', () => {
  assert.equal(sentence([['p', 'Ask ', ['span', { userSelect: 'none' }, '@Linh'], ' whether the clause holds.']], 'clause'), 'Ask @Linh whether the clause holds.');
  assert.equal(sentence([['p', ['button', { userSelect: 'none' }, 'Edit'], ' The clause holds.']], 'clause'), 'The clause holds.', 'a button is not');
});

test('Test 50: two texts are one word when the page draws them together, and two when it draws a space', () => {
  assert.equal(taken([['p', 'The ', ['b', 'state'], '-owned firm grew.']], 'state'), 'state-owned', 'a word that is part bold');
  assert.equal(taken([['p', 'Use ', ['code', { paddingLeft: '4px', paddingRight: '4px' }, 'map'], 's here.']], 'map'), 'maps', 'the padding of a box is no space');
  assert.equal(sentence([['div', ['span', { marginRight: '6px' }, 'Prices'], ['span', 'fell sharply.']]], 'sharply'), 'Prices fell sharply.');
  assert.equal(taken([['div', ['span', { marginRight: '6px' }, 'Prices'], ['span', 'fell sharply.']]], 'Prices'), 'Prices');
  assert.equal(sentence([['p', ['span', { float: 'left', display: 'block', fontSize: '48px' }, 'T'], 'he frost came early.']], 'frost'), 'The frost came early.', 'a drop cap');
});

test('Test 50: blocks and line breaks part sentences, a block inside a box of the line does not', () => {
  assert.equal(sentence([['h1', 'Frost warning'], ['p', 'Cover the seedlings tonight.']], 'seedlings'), 'Cover the seedlings tonight.');
  assert.equal(sentence([['ul', ['li', 'Message length'], ['li', 'Tool usage']]], 'length'), 'Message length');
  const chip: Tree = ['span', { display: 'inline-flex' }, ['div', 'Linh']];
  assert.equal(sentence([['p', 'Ask ', chip, ' whether the clause holds.']], 'clause'), 'Ask Linh whether the clause holds.');
  assert.equal(sentence([['p', 'The loss is given by', ['span', { display: 'block' }, 'x + y'], 'which we minimise.']], 'minimise'), 'The loss is given by x + y which we minimise.', 'a formula on a line of its own');
});

test('Test 50: a line break in the source is a space, and a line kept in `pre` ends a sentence of code', () => {
  assert.equal(sentence([['p', 'The committee will postpone\nthe vote. Critics\nobject.']], 'vote'), 'The committee will postpone the vote.');
  const code: Tree = ['pre', { 'white-space-collapse': 'preserve' }, 'const retries = 3;\n// retries are exhausted\nsend(payload);'];
  assert.equal(sentence([code], 'exhausted'), '// retries are exhausted');
});

test('Test 50: a note mark is not part of the text, the figure of a power is', () => {
  const cited: Tree = ['p', 'Friction slows the spin.', ['sup', ['a', '[3]']], ' Moons lock.'];
  assert.equal(taken([cited], 'Friction', 'Moons lock.'), 'Friction slows the spin. Moons lock.');
  assert.equal(taken([['p', 'It slowed ', ['sup', ['a', '[4]']], '. Then it stopped.']], 'slowed', 'Then'), 'slowed. Then', 'nor is the space before it');
  assert.equal(sentence([['p', 'Drop the ', ['code', '..'], ' part of the path.']], 'Drop'), 'Drop the .. part of the path.', 'a space before dots of their own stays');
  assert.equal(taken([['p', 'It covers 40 m', ['sup', '2'], ' of land.']], 'covers', 'of land.'), 'covers 40 m2 of land.');
  assert.equal(taken([['h2', 'Set up retries', ['a', '#']]], 'Set up', '#'), 'Set up retries', 'the link of a heading to itself');
});

test('Test 50: a menu beside paragraphs is refused by its role or by its rows, a post that floats is read', () => {
  const beside: Tree[] = [['p', 'The committee spent weeks on the budget and nobody was satisfied with it.'], ['p', 'It meets again in the spring, and the treasurer will be there.']];
  const row = (label: string): Tree => ['div', { cursor: 'pointer' }, label];
  const menu = (style: Record<string, string>): Tree[] => [beside[0]!, ['div', style, row('Rename file'), row('Duplicate page')], beside[1]!];
  assert.equal(taken(menu({ role: 'menu' }), 'Duplicate'), null);
  assert.equal(taken(menu({ position: 'absolute' }), 'Duplicate'), null, 'rows of plain boxes, with nothing under them');
  assert.equal(taken(menu({ role: 'dialog', position: 'fixed' }), 'Duplicate'), null, 'a menu that calls itself a dialog');
  assert.equal(taken(menu({}), 'Duplicate'), 'Duplicate', 'rows of the page itself');
  const post: Tree = ['div', { position: 'absolute', cursor: 'pointer' }, ['div', 'Maya Ortiz'], ['div', 'Honestly a masterpiece']];
  assert.equal(taken([beside[0]!, post, beside[1]!], 'masterpiece'), 'masterpiece');
});

test('Test 50: a small box fixed to the window is a notice, the bubbles of a chat fixed there are not', () => {
  const fixed = (...lines: string[]): Tree => ['div', { position: 'fixed' }, ...lines.map((line): Tree => ['div', { backgroundColor: 'rgb(230, 230, 230)' }, line])];
  assert.equal(taken([fixed('Conversation archived')], 'archived'), null);
  assert.equal(taken([fixed('any news from the landlord', 'he is being stubborn again', 'did you show him the lease', 'twice and he shrugged', 'so what now', 'we keep paying and keep every receipt', 'fine but call him on Monday')], 'stubborn'), 'stubborn');
});

test('Test 50: text that cannot be selected counts too in how much one selection reads', () => {
  const notes = Array.from({ length: 40 }, (_, at): Tree => ['div', { userSelect: 'none' }, `note ${at} ${'of the house '.repeat(24)}`]);
  assert.equal(taken([['p', 'Ask first.'], ...notes.slice(0, 5), ['p', 'Then leave.']], 'Ask', 'leave.'), 'Ask first.\nThen leave.');
  assert.equal(taken([['p', 'Ask first.'], ...notes, ['p', 'Then leave.']], 'Ask', 'leave.'), null, 'over the limit, where joining them would take seconds');
});

test('Test 50: a blank line of a chat parts two sentences, and stays in a passage', () => {
  const chat: Tree = ['div', { 'white-space-collapse': 'preserve' }, 'hot take: brevity is so very much overrated these days\n\nlong emails are fine'];
  assert.equal(sentence([chat], 'brevity'), 'hot take: brevity is so very much overrated these days');
  assert.equal(taken([['p', 'first of two thoughts', ['br'], ['br'], 'second of two']], 'first', 'second'), 'first of two thoughts\n\nsecond');
});

test('Test 50: a pull quote beside the line does not cut its sentence', () => {
  const quote: Tree = ['span', { float: 'right', display: 'block' }, '“We failed them”'];
  assert.equal(sentence([['p', 'Officials said the plan ', quote, ' had collapsed.']], 'collapsed'), 'Officials said the plan had collapsed.');
});

test('Test 50: the reading of a word set above it is left out, and characters nobody sees with it', () => {
  assert.equal(taken([['p', 'She is ', ['ruby', 'ambitious', ['rt', 'tham vọng']], ' and calm.']], 'ambitious', 'calm.'), 'ambitious and calm');
  assert.equal(taken([['p', 'an inter\u00adna\u00adtional law\u{f0001}']], 'inter'), 'international');
});

test('Test 50: the anchor stays the raw text of the page between the ends of what was taken', () => {
  const trees: Tree[] = [['p', 'Your plan was postponed.'], ['div', { userSelect: 'none' }, 'Copy'], ['p', 'We will let you know.']];
  const { anchor, text } = capture(trees, 'Your plan', 'let you know.')!;
  assert.equal(text, 'Your plan was postponed.\nWe will let you know.');
  assert.equal(anchor?.exact, 'Your plan was postponed.\nCopy\nWe will let you know.');
  assert.equal(capture([['p', 'The ', ['b', 'state'], '-owned firm grew.']], 'state')!.anchor?.exact, 'state-owned');
  const buried: Tree[] = [['p', 'One plan.'], ['div', { opacity: '0' }, 'x'.repeat(3_000)], ['p', 'One reply.']];
  assert.deepEqual([capture(buried, 'One plan', 'One reply.')?.text, capture(buried, 'One plan', 'One reply.')?.anchor], ['One plan.\nOne reply.', null], 'more raw text than an anchor may hold');
});

test('Test 50: the text on each side of a selection leaves out what the reader does not see', () => {
  const context = capture([['p', 'Before it.'], ['div', { opacity: '0' }, 'Unseen'], ['p', 'The frost came.'], ['div', { userSelect: 'none' }, 'Copy'], ['p', 'After it.']], 'frost')!.context;
  assert.deepEqual([context.before, context.after, context.paragraph], ['Before it. The', 'came. After it.', 'The frost came.']);
});

test('Test 50: letters drawn as dots stay out of all that is kept of a lookup, its anchor too', () => {
  const dots = (text: string): Tree => ['span', { '-webkit-text-security': 'disc' }, text];
  const trees: Tree[] = [['div', dots('hunter1'), ' The frost came. ', dots('hunter2'), ' It stayed.'], ['p', dots('hunter3')]];
  const kept = capture(trees, 'frost')!;
  assert.doesNotMatch(JSON.stringify(kept), /hunter/);
  assert.deepEqual(kept.anchor, { exact: 'frost', prefix: ' The ', suffix: ' came. ' });
  assert.deepEqual([capture(trees, 'frost', 'stayed')?.text, capture(trees, 'frost', 'stayed')?.anchor], ['frost came. It stayed', null]);
});

test('Test 50: the underline of a passage skips what the page keeps from being selected', () => {
  const trees: Tree[] = [['p', 'Your plan was postponed.'], ['div', { userSelect: 'none' }, 'Copy'], ['p', 'We will let you know.']];
  onPage(trees, ({ select }) => {
    const parts = runsOf(select('plan was', 'We will'));
    assert.deepEqual(parts.map((part) => [(part.startContainer as Text).data.slice(part.startOffset), (part.endContainer as Text).data.slice(0, part.endOffset)]),
      [['plan was postponed.', 'Your plan was postponed.'], ['We will let you know.', 'We will']]);
    const word = select('plan');
    assert.deepEqual(runsOf(word), [word]);
  });
});
