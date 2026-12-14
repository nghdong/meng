import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notesKey, notesOf } from '../src/pages/pdf/notes.ts';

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
