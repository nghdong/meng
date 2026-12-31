import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PART } from '../src/content/sentence.ts';
import type { Line, Sheet } from '../src/pages/pdf/printed.ts';
import { readLines, segments } from '../src/pages/pdf/printed.ts';

/** A page 600 high whose letters are half as wide as they are high. A run is its text, where it starts, how high its letters are; a line of the file is one
 *  run or several. */
type Run = [text: string, left: number, top: number, height?: number, code?: boolean];
const page = (...lines: (Run | Run[])[]): Sheet => {
  let text = '';
  const runs: Line[] = [];
  lines.forEach((line, i) => {
    if (i > 0) text += '\n';
    for (const [own, left, top, height = 10, code = false] of Array.isArray(line[0]) ? line as Run[] : [line as Run]) {
      runs.push({ text: own, at: text.length, left, right: left + own.length * height / 2, top, height, code, notes: [] });
      text += own;
    }
  });
  return { text, lines: segments(text, runs), height: 600 };
};
/** A column of lines one under the other from `top`, `left` from the page's edge. */
const column = (left: number, top: number, lines: readonly string[], height = 10): Run[] => lines.map((line, i) => [line, left, top + i * 1.2 * height, height]);
const paragraphs = (...sheets: Sheet[]): string[] => readLines(sheets, 0, 0).text.split(PART);
/** What a selection from the first `from` to the last `to` takes, and its paragraph. */
const taken = (sheets: Sheet[], from: string, to = from): { text: string; paragraph: string; raw: string } => {
  const raw = sheets.map((sheet) => sheet.text).join('');
  const read = readLines(sheets, raw.indexOf(from), raw.lastIndexOf(to) + to.length);
  return { text: read.text.slice(read.start, read.end), paragraph: read.text.slice(...read.bounds), raw: raw.slice(read.at[read.start], read.at[read.end - 1]! + 1) };
};

const FOG = [
  'The keeper had not spoken to anyone since the storm. He',
  'counted the ships that passed and wrote their names in a',
  'ledger, and he waited for the supply boat, which was now',
  'nine days late.',
];
const whole = FOG.join(' ');

test('Test 51: lines printed one under the other are one paragraph, and one starts after an indent, a gap or a short last line', () => {
  assert.deepEqual(paragraphs(page(...column(50, 200, FOG))), [whole]);
  const next = ['Nobody on the mainland seemed to notice, or they did not', 'say so.'];
  const said = next.join(' ');
  assert.deepEqual(paragraphs(page(...column(50, 200, FOG), ...column(50, 260, next))), [whole, said], 'a gap');
  assert.deepEqual(paragraphs(page(...column(50, 200, FOG), [next[0]!, 65, 248], [next[1]!, 50, 260])), [whole, said], 'an indent');
  assert.deepEqual(paragraphs(page(...column(50, 200, FOG).map(([text, left], i): Run => [text, left, 200 + i * 25]))), [whole], 'a page set wide');
  assert.deepEqual(paragraphs(page(['A Winter at the', 50, 150, 18], ['Lighthouse', 50, 171, 18], ...column(50, 200, FOG))), ['A Winter at the Lighthouse', whole], 'a title');
});

test('Test 51: a list, a table and code are not one paragraph', () => {
  const items = ['Unclear ownership', 'Scope creeps in quietly', 'Nobody owns the plan'];
  assert.deepEqual(paragraphs(page(...column(50, 200, items))), items);
  assert.deepEqual(paragraphs(page(...column(50, 200, ['• Estimates ignore interruptions and', 'nobody revises them', '• Scope creeps in']))), ['• Estimates ignore interruptions and nobody revises them', '• Scope creeps in']);
  assert.deepEqual(paragraphs(page(...column(50, 200, ['andreas', 'applecuckoo', 'atalakam']))), ['andreas', 'applecuckoo', 'atalakam'], 'names');
  assert.deepEqual(paragraphs(page(['let total = 0;', 50, 200, 10, true], ['for (const one of all) total += one;', 50, 212, 10, true])), ['let total = 0;', 'for (const one of all) total += one;']);
  const table = page([['One', 50, 206], ['Acquire the derelict', 120, 200]], [['warehouse', 120, 212], ['Lengthy litigation', 300, 206]]);
  assert.deepEqual(paragraphs(table), ['One', 'Acquire the derelict warehouse', 'Lengthy litigation'], 'a cell of two lines');
  const spread = page([['A ', 50, 200], ['line ', 85, 200], ['set ', 135, 200], ['wide', 180, 200]], ['goes on here', 50, 212]);
  assert.deepEqual(paragraphs(spread), ['A line set wide goes on here'], 'words set apart evenly are one line');
});

test('Test 51: a sentence goes on in the next column, over a footnote, and on the next page, over the margins', () => {
  const foot: Run = ['Permission to copy this work is granted without fee.', 50, 250, 8];
  const columns = page(...column(50, 200, FOG.slice(0, 2)), foot, ...column(350, 200, FOG.slice(2)));
  assert.deepEqual(paragraphs(columns), [whole]);
  assert.equal(taken([columns], 'passed', 'ledger').text, 'passed and wrote their names in a ledger');
  assert.equal(taken([columns], 'Permission').paragraph, foot[0], 'the footnote itself is read when the selection is in it');
  const pages = [
    page(['THE KEEPER', 50, 20], ...column(50, 500, FOG.slice(0, 2)), ['12', 250, 570]),
    page(['A Winter by the Sea', 50, 20, 8], ...column(50, 60, FOG.slice(2)), ['13', 250, 570]),
  ];
  assert.equal(taken(pages, 'counted').paragraph, whole);
  assert.equal(taken(pages, 'wrote', 'boat').text, 'wrote their names in a ledger, and he waited for the supply boat');
  const byline = page(['A. Whitfield and R. Osei', 50, 100], ...column(50, 150, FOG), ...column(350, 100, ['and the lamp was lit, and nobody saw it but', 'him.']));
  assert.ok(paragraphs(byline).includes(whole), 'a lone line does not jump over a paragraph');
});

test('Test 51: a word cut at the end of a line is whole, and a hyphen of its own stays', () => {
  const cut = (first: string, second: string, more = 'and it is all there is to say.'): string => paragraphs(page(...column(50, 200, [`It was an old and ${first}`, `${second} ${more}`])))[0]!;
  assert.match(cut('institu-', 'tional rule'), /old and institutional rule/);
  assert.match(cut('misinter\u2010', 'pretation'), /misinterpretation/);
  assert.match(cut('self-', 'employed man'), /self-employed man/);
  assert.match(cut('mixed-', 'mode engine', 'of mixed parts and one mode.'), /mixed-mode engine/);
  assert.match(cut('Franco-', 'German plan'), /Franco-German plan/);
  assert.match(cut('English-', 'to-German engine'), /old and English-to-German engine/);
  assert.match(cut('state-', 'of-the-art lamp'), /state-of-the-art lamp/);
  assert.match(cut('left-to-', 'right script'), /left-to-right script/);
  assert.match(cut('stop-the-', 'world pause'), /stop-the-world pause/);
  assert.match(cut('self-atten-', 'tion layer'), /self-attention layer/, 'a chain whose last word is cut');
  assert.match(cut('mono-', 'crystalline-silicon cell'), /monocrystalline-silicon cell/, 'a chain whose first word is cut');
  assert.match(cut('end-', 'to-end test'), /end-to-end test/);
  assert.match(cut('pho-', 'to-realistic view'), /photo-realistic view/);
  const pages = [page(...column(50, 500, ['The evidence is that every small town becomes re-']), ['1', 250, 570]), page(...column(50, 60, ['silient long before the water arrives.']), ['2', 250, 570])];
  const word = taken(pages, 'silient');
  assert.equal(word.paragraph, 'The evidence is that every small town becomes resilient long before the water arrives.');
});

test('Test 51: a hyphen beside a number stays, and one before "and" or "or" only where a word is said later', () => {
  const read = (first: string, second: string): string[] => paragraphs(page(...column(50, 200, [`It was an old and deep ${first}`, `${second} and it is all there is to say.`])));
  assert.deepEqual(read('34-', 'layer net'), ['It was an old and deep 34-layer net and it is all there is to say.']);
  assert.deepEqual(read('IEEE-', '754 number'), ['It was an old and deep IEEE-754 number and it is all there is to say.']);
  assert.deepEqual(read('ResNet-', '34. It ran'), ['It was an old and deep ResNet-34. It ran and it is all there is to say.'], 'a number after a hyphen opens no list');
  assert.deepEqual(read('6-', 'to 8-inch pipe'), ['It was an old and deep 6- to 8-inch pipe and it is all there is to say.']);
  assert.deepEqual(read('10-', 'by 12-foot room'), ['It was an old and deep 10- by 12-foot room and it is all there is to say.']);
  assert.deepEqual(read('10-', 'by-12 room'), ['It was an old and deep 10-by-12 room and it is all there is to say.']);
  assert.deepEqual(read('pre-', 'and post-war house'), ['It was an old and deep pre- and post-war house and it is all there is to say.']);
  assert.deepEqual(read('old-', 'or new house'), ['It was an old and deep old- or new house and it is all there is to say.']);
  for (const [first, second] of [['thou-', 'sand'], ['superi-', 'or'], ['pri-', 'or'], ['col-', 'or']] as const)
    assert.deepEqual(read(first, `${second} number`), [`It was an old and deep ${first.slice(0, -1)}${second} number and it is all there is to say.`]);
});

test('Test 51: letters are read as letters, note marks go, and each letter keeps its place in the page', () => {
  const line = page([['An e\ufb03cient and inter\u00adviewed crew was near', 50, 200], ['3', 262, 198, 6]]);
  assert.deepEqual(paragraphs(line), ['An efficient and interviewed crew was near']);
  const word = taken([line], 'e\ufb03cient');
  assert.deepEqual([word.text, word.raw], ['efficient', 'e\ufb03cient']);
  assert.deepEqual(paragraphs(page([['It rises to 10', 50, 200], ['7 ', 121, 197, 6], ['dollars.', 128, 200]])), ['It rises to 107 dollars.'], 'a power is no note');
});
