import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorOf, fileKey, fileStateOf, inQuads, quadsOf, rgbOf, sameNote, signatureOf } from '../src/pages/pdf/file-notes.ts';
import type { PdfNote } from '../src/pages/pdf/notes.ts';

const note = (exact: string, extra: Partial<PdfNote> = {}): PdfNote =>
  ({ id: exact, pageIndex: 0, start: 0, anchor: { exact, prefix: '', suffix: '' }, color: 'yellow', note: '', createdAt: 0, ...extra });

test('a highlight color read from a file maps to the nearest Meng color, and each Meng color maps to itself', () => {
  for (const color of ['yellow', 'green', 'blue', 'pink'] as const) assert.equal(colorOf(rgbOf(color)), color);
  assert.equal(colorOf([255, 255, 0]), 'yellow');
  assert.equal(colorOf([255, 160, 160]), 'pink');
  assert.equal(colorOf(null), 'yellow');
  assert.equal(colorOf([]), 'yellow');
});

test('boxes on screen become quad points in the order PDF readers expect, with the rectangle around them', () => {
  // A page 100 points high: screen y grows down, PDF y grows up.
  const toPdf = (x: number, y: number): [number, number] => [x, 100 - y];
  const placed = quadsOf([{ left: 10, top: 20, right: 50, bottom: 30 }, { left: 10, top: 32, right: 30, bottom: 42 }, { left: 5, top: 5, right: 5.2, bottom: 9 }], toPdf);
  assert.deepEqual(placed, { quads: [10, 80, 50, 80, 10, 70, 50, 70, 10, 68, 30, 68, 10, 58, 30, 58], rect: [10, 58, 50, 80] });
  assert.equal(quadsOf([], toPdf), null);
  assert.ok(inQuads(20, 75, placed!.quads));
  assert.ok(inQuads(20, 60, placed!.quads));
  assert.ok(!inQuads(40, 60, placed!.quads));
});

test('two lists write the same file when they hold the same text, colors and notes, whatever their order and spacing', () => {
  const a = [note('tidal  power', { note: ' x ' }), note('grid', { color: 'blue' })];
  const b = [note('grid', { color: 'blue', id: 'other' }), note('tidal power', { note: 'x' })];
  assert.equal(signatureOf(a), signatureOf(b));
  assert.notEqual(signatureOf(a), signatureOf([note('grid', { color: 'pink' }), note('tidal power', { note: 'x' })]));
  assert.ok(sameNote(note('tidal\npower'), note('tidal power')));
  assert.ok(!sameNote(note('grid'), note('grid', { pageIndex: 1 })));
});

test('what a device knows of a file is read back safely', () => {
  assert.equal(fileKey('f00d'), 'pdfFile:f00d');
  assert.deepEqual(fileStateOf({ saved: '[]' }), { saved: '[]' });
  assert.equal(fileStateOf({ saved: 3 }), null);
  assert.equal(fileStateOf(undefined), null);
});
