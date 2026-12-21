import assert from 'node:assert/strict';
import { test } from 'node:test';
import { footEnd, headStart, joinPages, spanFits } from '../src/pages/pdf/across.ts';
import { besideNote, peekPlace } from '../src/pages/pdf/place.ts';
import type { ReadNote } from '../src/pages/pdf/notes.ts';
import { notesOf, piecesOf, rejoin } from '../src/pages/pdf/notes.ts';
import { signatureOf } from '../src/pages/pdf/file-notes.ts';

test('a word a hyphen cut at the page break is whole again, a sentence meets with a space', () => {
  assert.equal(joinPages('proved remarkably re-', 'silient when a method failed them.'), 'proved remarkably resilient when a method failed them.');
  assert.equal(joinPages('the end of a line.  \n', '\n The next'), 'the end of a line. The next');
  assert.equal(joinPages('a well-', 'Known name'), 'a well- Known name');
  assert.equal(joinPages('', 'only the head'), 'only the head');
});

test('a selection fits on one page or on two pages in a row', () => {
  assert.equal(spanFits({ pane: 0, from: 3, to: 3 }), true);
  assert.equal(spanFits({ pane: 0, from: 3, to: 4 }), true);
  assert.equal(spanFits({ pane: 0, from: 3, to: 5 }), false);
  assert.equal(spanFits({ pane: 0, from: 4, to: 3 }), false);
});

const piece = (exact: string) => ({ exact, prefix: '', suffix: '' });
const read = (patch: Partial<ReadNote>): ReadNote => ({ id: 'x', pageIndex: 0, start: 0, anchor: piece('q'), color: 'yellow', note: '', createdAt: 1, lead: 500, trail: 500, ...patch });

test('a highlight over a page break, written as one per page, is read back as one', () => {
  const foot = read({ id: 'a', pageIndex: 4, start: 900, anchor: piece('proved remarkably re-'), trail: 3 });
  const head = read({ id: 'b', pageIndex: 5, start: 0, anchor: piece('silient'), lead: 12, note: 'quote this' });
  const [one, ...rest] = rejoin([head, foot]);
  assert.equal(rest.length, 0);
  assert.deepEqual(one, { id: 'a', pageIndex: 4, start: 900, anchor: piece('proved remarkably re-'), color: 'yellow', note: 'quote this', createdAt: 1, next: { start: 0, anchor: piece('silient') } });
  assert.deepEqual(piecesOf(one!).map((part) => part.pageIndex), [4, 5]);
  // The signature is the same as for the two highlights the file holds.
  assert.equal(signatureOf([one!]), signatureOf([{ ...foot, note: '' }, { ...head }]));
});

test('two highlights that do not meet at the break stay two', () => {
  const far = rejoin([read({ id: 'a', pageIndex: 1, trail: 300 }), read({ id: 'b', pageIndex: 2, lead: 0 })]);
  assert.equal(far.length, 2);
  const colors = rejoin([read({ id: 'a', pageIndex: 1, trail: 0 }), read({ id: 'b', pageIndex: 2, lead: 0, color: 'blue' })]);
  assert.equal(colors.length, 2);
  const noted = rejoin([read({ id: 'a', pageIndex: 1, trail: 0, note: 'mine' }), read({ id: 'b', pageIndex: 2, lead: 0 })]);
  assert.equal(noted.length, 2);
  const gap = rejoin([read({ id: 'a', pageIndex: 1, trail: 0 }), read({ id: 'b', pageIndex: 3, lead: 0 })]);
  assert.equal(gap.length, 2);
});

test('the part on the next page is stored and read back', () => {
  const [one] = notesOf([{ id: 'a', pageIndex: 2, start: 5, anchor: piece('foot'), color: 'green', note: '', createdAt: 1, next: { start: 0, anchor: piece('head') } }]);
  assert.deepEqual(one?.next, { start: 0, anchor: piece('head') });
  const [broken] = notesOf([{ id: 'a', pageIndex: 2, anchor: piece('foot'), next: { anchor: { exact: '' } } }]);
  assert.equal(broken?.next, undefined);
});

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const view = { width: 1200, height: 800 };

test('the card goes under the last line, or over the first line near the bottom, never on the highlight', () => {
  const size = { width: 300, height: 170 };
  assert.deepEqual(besideNote(box(100, 200, 400, 220), box(100, 240, 300, 260), size, view, 100), { left: 100, top: 268 });
  const low = besideNote(box(100, 600, 400, 620), box(100, 680, 300, 700), size, view, 100);
  assert.deepEqual(low, { left: 100, bottom: 208 });
  // Kept in the window on the right.
  assert.equal((besideNote(box(1000, 100, 1190, 120), box(1000, 100, 1190, 120), size, view, 100) as { left: number }).left, 892);
  assert.deepEqual(besideNote(box(100, 200, 400, 220), box(140, 240, 300, 260), size, view, 'start'), { left: 140, top: 268 }, 'a toolbar starts where the last line starts');
});

test('the preview stands over the highlight and its bubble, or under the last line at the top of the window', () => {
  const size = { width: 240, height: 70 };
  assert.deepEqual(peekPlace(box(300, 300, 321, 315), box(100, 312, 302, 330), box(100, 312, 302, 330), size, view), { left: 110, bottom: 506 });
  assert.deepEqual(peekPlace(box(300, 20, 321, 35), box(100, 32, 302, 50), box(100, 32, 302, 50), size, view), { left: 110, top: 58 });
  // Three lines: the preview stands over the first one, not over the bubble at the end of the last, which would cover the two lines above it.
  const first = box(100, 272, 500, 290);
  const last = box(100, 312, 302, 330);
  const place = peekPlace(box(300, 300, 321, 315), first, last, size, view) as { left: number; bottom: number };
  assert.equal(view.height - place.bottom, first.top - 6);
  assert.ok(view.height - place.bottom <= first.top);
});

test('a sentence over a page break skips the page number and the running head between the pages', () => {
  assert.equal(joinPages('learners who failed\nproved remarkably re-\n1', 'Chapter 2\nsilient when a method failed them.'), 'learners who failed\nproved remarkably resilient when a method failed them.');
  assert.equal(joinPages('the end of the line\n- 12 -', 'THE ART OF READING\n13\nand so it went'), 'the end of the line and so it went');
  assert.equal(joinPages('a short paragraph\nmild', 'Yes.'), 'a short paragraph\nmild Yes.');
  assert.equal(footEnd('one line only 12'), 'one line only 12'.length);
  assert.equal(footEnd('text\nxiv'), 4);
  assert.equal(footEnd('text\ncivil'), 10);
  // A head line that goes on in lower case is the sentence itself; one long line is text, not a title.
  assert.equal(headStart('silient when\nmore'), 0);
  assert.equal(headStart('This first line of the page is long enough to be text\nmore'), 0);
  assert.equal(headStart('Chapter 2\nThe text'), 10);
});
