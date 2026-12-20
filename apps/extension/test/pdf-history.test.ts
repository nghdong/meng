import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PdfNote } from '../src/pages/pdf/notes.ts';
import { HISTORY_STEPS, changesOf, emptyHistory, focusOf, historyKey, record, redo, undo } from '../src/pages/pdf/history.ts';

const note = (id: string, patch: Partial<PdfNote> = {}): PdfNote => ({
  id, pageIndex: 0, start: Number(id.charCodeAt(0)), anchor: { exact: `quote ${id}`, prefix: '', suffix: '' }, color: 'yellow', note: '', createdAt: 1, ...patch,
});

test('a step is the highlights it changed, and undo then redo goes back and forth', () => {
  const a = note('a');
  const b = note('b');
  const before = [a];
  const after = [a, b];
  let history = record(emptyHistory(), { kind: 'highlight', changes: changesOf(before, after) });
  const back = undo(history, after)!;
  assert.deepEqual(back.notes, [a]);
  assert.equal(back.step.kind, 'highlight');
  history = back.history;
  const again = redo(history, back.notes)!;
  assert.deepEqual(again.notes, [a, b]);
  assert.equal(redo(again.history, again.notes), null);
});

test('undo takes back only its own highlight: a change another tab made meanwhile stays', () => {
  const a = note('a');
  const b = note('b');
  const history = record(emptyHistory(), { kind: 'color', changes: changesOf([a], [{ ...a, color: 'blue' }]) });
  const elsewhere: PdfNote[] = [{ ...a, color: 'blue' }, b];
  assert.deepEqual(undo(history, elsewhere)!.notes, [a, b]);
});

test('a highlight made over others brings them back on undo, and a delete undone shows the highlight', () => {
  const a = note('a', { note: 'first' });
  const b = note('b');
  const joined = note('c', { note: 'first' });
  const history = record(emptyHistory(), { kind: 'highlight', changes: changesOf([a, b], [joined]) });
  const back = undo(history, [joined])!;
  assert.deepEqual(back.notes.map((one) => one.id), ['a', 'b']);
  assert.equal(focusOf(back.step, true)?.note.id, 'a');
  const gone = record(emptyHistory(), { kind: 'delete', changes: changesOf([a], []) });
  assert.deepEqual(focusOf(gone.done[0]!, true), { note: a, present: true });
  assert.deepEqual(focusOf(gone.done[0]!, false), { note: a, present: false });
});

test('a new step drops what was undone, a step with no change is left out, and only the last steps are kept', () => {
  const a = note('a');
  let history = record(emptyHistory(), { kind: 'highlight', changes: changesOf([], [a]) });
  history = undo(history, [a])!.history;
  assert.equal(history.undone.length, 1);
  history = record(history, { kind: 'color', changes: changesOf([a], [{ ...a, color: 'pink' }]) });
  assert.equal(history.undone.length, 0);
  assert.equal(record(history, { kind: 'note', changes: changesOf([a], [a]) }), history);
  for (let at = 0; at < HISTORY_STEPS + 10; at++) history = record(history, { kind: 'note', changes: changesOf([a], [{ ...a, note: String(at) }]) });
  assert.equal(history.done.length, HISTORY_STEPS);
  assert.equal(undo(emptyHistory(), []), null);
});

test('the keys: Cmd or Ctrl+Z undoes, with Shift or Ctrl+Y it redoes', () => {
  const key = (key: string, mods: Partial<KeyboardEvent> = {}) => historyKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
  assert.equal(key('z', { metaKey: true }), 'undo');
  assert.equal(key('Z', { metaKey: true, shiftKey: true }), 'redo');
  assert.equal(key('z', { ctrlKey: true }), 'undo');
  assert.equal(key('y', { ctrlKey: true }), 'redo');
  assert.equal(key('y', { metaKey: true }), null);
  assert.equal(key('z'), null);
  assert.equal(key('z', { ctrlKey: true, altKey: true }), null);
});
