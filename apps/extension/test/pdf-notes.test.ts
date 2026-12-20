import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinNotes, lineBoxes, notesKey, notesOf } from '../src/pages/pdf/notes.ts';

const anchor = { exact: 'harvest', prefix: 'The tidal ', suffix: ' came' };

test('notes read back in reading order, keyed by the file fingerprint', () => {
  const stored = [
    { id: 'b', pageIndex: 3, start: 40, anchor, color: 'green', note: 'later', createdAt: 2 },
    { id: 'a', pageIndex: 3, start: 10, anchor, color: 'blue', note: '', createdAt: 1 },
    { id: 'c', pageIndex: 0, start: 99, anchor, color: 'pink', note: 'first page', createdAt: 3 },
  ];
  assert.deepEqual(notesOf(stored).map((note) => note.id), ['c', 'a', 'b']);
  assert.equal(notesKey('f00d'), 'pdfNotes:f00d');
});

test('a stored entry this version cannot read is dropped, and an unknown color is shown yellow', () => {
  const read = notesOf([
    { id: 'ok', pageIndex: 1, anchor: { exact: 'tide' }, color: 'violet' },
    { id: 'no page', anchor },
    { id: 'empty quote', pageIndex: 0, anchor: { exact: '' } },
    null,
    'text',
  ]);
  assert.deepEqual(read, [{ id: 'ok', pageIndex: 1, start: 0, anchor: { exact: 'tide', prefix: '', suffix: '' }, color: 'yellow', note: '', createdAt: 0 }]);
  assert.deepEqual(notesOf(undefined), []);
  assert.deepEqual(notesOf({ notes: [] }), []);
});

test('a highlight made over others keeps all their notes, in reading order, and the oldest age', () => {
  const made = { id: 'new', pageIndex: 2, start: 5, anchor, color: 'green' as const, note: '', createdAt: 30 };
  const covered = [
    { id: 'b', pageIndex: 2, start: 20, anchor, color: 'pink' as const, note: ' second ', createdAt: 10 },
    { id: 'a', pageIndex: 2, start: 8, anchor, color: 'yellow' as const, note: 'first', createdAt: 20 },
    { id: 'c', pageIndex: 2, start: 25, anchor, color: 'blue' as const, note: '', createdAt: 25 },
  ];
  assert.deepEqual(joinNotes(made, covered), { ...made, note: 'first\n\nsecond', createdAt: 10 });
  assert.equal(joinNotes(made, []), made);
});

test('lineBoxes joins the words of a justified line into one band, and keeps lines, columns and turned text apart', () => {
  const word = (left: number, top: number, right: number, bottom = top + 12) => ({ left, top, right, bottom });
  assert.deepEqual(lineBoxes([word(10, 100, 40), word(48, 100, 90), word(97, 101, 130, 112), word(10, 116, 60)]),
    [{ left: 10, top: 100, right: 130, bottom: 112 }, { left: 10, top: 116, right: 60, bottom: 128 }]);
  assert.equal(lineBoxes([word(10, 100, 40), word(300, 100, 340)]).length, 2, 'a word far along the line (another column) stays apart');
  assert.deepEqual(lineBoxes([{ left: 100, top: 10, right: 112, bottom: 40 }, { left: 100, top: 46, right: 112, bottom: 90 }]),
    [{ left: 100, top: 10, right: 112, bottom: 90 }], 'text running down a turned page joins down the page');
  assert.deepEqual(lineBoxes([word(10, 100, 10), word(20, 100, 30)]), [word(20, 100, 30)], 'an empty rectangle is dropped');
  assert.equal(lineBoxes([word(10, 200, 60), word(10, 240, 410), word(10, 262, 410)]).length, 3, 'the short last line of a paragraph stays apart from the next paragraph');
});
