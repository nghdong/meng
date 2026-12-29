import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarkView } from '@meng/client';
import { offPageRows, placedRows, rowOf, sentenceAdds, shownOf } from '../src/pages/panel-rows.ts';

// Lookup ids are UUIDv7, so a smaller id is an older lookup.
const mark = (id: string, text: string, mode: MarkView['mode'] = 'word'): MarkView => ({
  lookupId: id as never, pending: false, waiting: false, mode, text, anchor: null, pageIndex: null, sentence: '',
  lemma: null, status: null, forms: [], meaning: null, phonetic: null, senses: [], sections: [],
});
const byId = (...marks: MarkView[]) => new Map(marks.map((one) => [one.lookupId as string, one]));
const places = (...ids: string[]) => ids.map((id) => ({ lookupId: id as never }));

test('a word looked up in two places is one row, keyed by its oldest lookup, with its lookups in page order', () => {
  const old = mark('b-old', 'timeout');
  const again = mark('c-new', 'Timeout');
  const other = mark('a-other', 'ping');
  // The newer lookup stands above the older one on the page.
  const rows = placedRows(places('c-new', 'a-other', 'b-old'), byId(old, again, other));
  assert.deepEqual(rows.map((row) => [row.key, row.marks.map((one) => one.lookupId)]), [['b-old', ['c-new', 'b-old']], ['a-other', ['a-other']]]);
  assert.equal(rowOf(rows, 'c-new' as never)?.key, 'b-old', '"Chi tiết" on the newer place opens the row of the word');
  assert.equal(rowOf(rows, 'z' as never), null);
});

test('an open row shows the lookup its stepper stands on, and the first place on the page before it steps', () => {
  const [row] = placedRows(places('c', 'b'), byId(mark('b', 'run'), mark('c', 'run')));
  assert.equal(shownOf(row!, null).lookupId, 'c');
  assert.equal(shownOf(row!, 'b' as never).lookupId, 'b');
  assert.equal(shownOf(row!, 'gone' as never).lookupId, 'c', 'a lookup erased meanwhile');
});

test('passages are never grouped, and lookups off the page group by word too', () => {
  const rows = offPageRows([mark('b', 'run'), mark('c', 'the run', 'passage'), mark('a', 'RUN '), mark('d', 'the run', 'passage')]);
  assert.deepEqual(rows.map((row) => [row.key, row.marks.length]), [['a', 2], ['c', 1], ['d', 1]]);
});

test('a lookup the panel has no mark for joins no row', () => {
  assert.deepEqual(placedRows(places('a', 'b'), byId(mark('b', 'run'))).map((row) => row.key), ['b']);
});

test('a phrase keeps its sentence, and a whole sentence or a long passage does not read twice', () => {
  const sentence = 'The gulls had returned, and everyone went back to work again before the evening bell rang.';
  assert.equal(sentenceAdds({ text: 'gulls', sentence }), true);
  assert.equal(sentenceAdds({ text: 'went back to work again', sentence }), true, 'four words or more are a passage, and still a part of a sentence');
  assert.equal(sentenceAdds({ text: sentence, sentence }), false);
  assert.equal(sentenceAdds({ text: 'The gulls had returned, and everyone went back  to work again before the evening bell rang', sentence }), false, 'taken without its full stop');
  assert.equal(sentenceAdds({ text: `${sentence} Then it was dark.`, sentence }), false);
  assert.equal(sentenceAdds({ text: 'word '.repeat(100), sentence: 'word '.repeat(110) }), false);
  assert.equal(sentenceAdds({ text: 'gulls', sentence: '' }), false, 'a lookup saved with no sentence');
});
