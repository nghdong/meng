import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorOf, fileKey, fileStateOf, inQuads, isMengColor, knownHere, quadsOf, rgbOf, sameBytes, sameNote, signatureOf, signedToEnd } from '../src/pages/pdf/file-notes.ts';
import type { FoundNote } from '../src/pages/pdf/file-notes.ts';
import type { PdfNote } from '../src/pages/pdf/notes.ts';

const note = (exact: string, extra: Partial<PdfNote> = {}): PdfNote =>
  ({ id: exact, pageIndex: 0, start: 0, anchor: { exact, prefix: '', suffix: '' }, color: 'yellow', note: '', createdAt: 0, ...extra });
/** A highlight as read from the file, on a page that holds its text at `copies`. */
const read = (one: PdfNote, copies: number[] = [one.start]): FoundNote => ({ note: one, copies });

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
  assert.ok(sameNote(read(note('tidal\npower')), note('tidal power')));
  assert.ok(!sameNote(read(note('grid')), note('grid', { pageIndex: 1 })));
});

test('what a device knows of a file is read back safely', () => {
  assert.equal(fileKey('f00d'), 'pdfFile:f00d');
  assert.deepEqual(fileStateOf({ saved: '[]' }), { saved: '[]' });
  assert.equal(fileStateOf({ saved: 3 }), null);
  assert.equal(fileStateOf(undefined), null);
});

test('only the colors Meng writes count as Meng highlights, within the rounding of a reader', () => {
  for (const color of ['yellow', 'green', 'blue', 'pink'] as const) {
    assert.equal(isMengColor(rgbOf(color)), true);
    assert.equal(isMengColor(rgbOf(color).map((part) => Math.max(0, part - 1))), true);
  }
  assert.equal(isMengColor([255, 0, 0]), false);
  assert.equal(isMengColor([255, 255, 0]), false);
  assert.equal(isMengColor(null), false);
});

test('a highlight this device last knew in the file is told apart, by page and text', () => {
  const state = { saved: signatureOf([note('the  tide', { pageIndex: 2 }), note('moon', { color: 'blue', note: 'x' })]) };
  assert.equal(knownHere(state, read(note('the tide', { pageIndex: 2 }))), true);
  assert.equal(knownHere(state, read(note('moon', { color: 'green' }))), true);
  assert.equal(knownHere(state, read(note('moon', { pageIndex: 1 }))), false);
  assert.equal(knownHere(state, read(note('sun'))), false);
  assert.equal(knownHere(null, read(note('moon'))), false);
  assert.equal(knownHere({ saved: 'not json' }, read(note('moon'))), false);
});

test('Test 63: a highlight moved to another copy of its text is a change to the file, and the copies are told apart in it', () => {
  const [first, third] = [note('hold it', { start: 40 }), note('hold it', { start: 240 })];
  const copies = [40, 140, 240, 340];
  assert.notEqual(signatureOf([first]), signatureOf([third]));
  assert.ok(sameNote(read(third, copies), third));
  assert.ok(!sameNote(read(third, copies), first), 'the same text highlighted elsewhere, on another device, joins in');
  assert.ok(sameNote(read(note('hold it', { start: 255 }), copies.map((at) => at + 15)), third), 'the same copy in a text that shifted');
  assert.ok(sameNote(read(note('hold it', { start: 900 })), first), 'the only copy on the page, however far it moved');
  const state = { saved: signatureOf([first]) };
  assert.equal(knownHere(state, read(first, copies)), true);
  assert.equal(knownHere(state, read(third, copies)), false);
  const before = { saved: JSON.stringify([[0, 'hold it', 'yellow', '']]) };
  assert.equal(knownHere(before, read(third, copies)), true, 'a signature of an earlier version holds no place');
});

test('two files are the same only byte for byte, at any offset into their buffers', () => {
  const a = new TextEncoder().encode('%PDF-1.7 one two three');
  assert.equal(sameBytes(a, a.slice()), true);
  assert.equal(sameBytes(a, new TextEncoder().encode('%PDF-1.7 one two threE')), false);
  assert.equal(sameBytes(a, a.subarray(0, 10)), false);
  const shifted = new Uint8Array(a.length + 1);
  shifted.set(a, 1);
  assert.equal(sameBytes(a, shifted.subarray(1)), true);
  shifted[5] = 0;
  assert.equal(sameBytes(a, shifted.subarray(1)), false);
});

test('a file counts as signed only while a signature still reaches its end', () => {
  const file = (head: string, total: number): Uint8Array => {
    const bytes = new Uint8Array(total).fill(0x20);
    bytes.set(new TextEncoder().encode(head));
    return bytes;
  };
  assert.equal(signedToEnd(file('%PDF /Type /Sig /ByteRange [0 100 300 700] /Contents <00>', 1000)), true);
  assert.equal(signedToEnd(file('%PDF /ByteRange[ 0 100 300 700 ]', 1010)), true);
  assert.equal(signedToEnd(file('%PDF /ByteRange [0 100 300 700]', 4000)), false);
  assert.equal(signedToEnd(file('%PDF /ByteRange [0 100 300 700] /ByteRange [0 2000 3000 1000]', 4000)), true);
  assert.equal(signedToEnd(file('%PDF /ByteRanges /ByteRange [0 a]', 1000)), false);
  assert.equal(signedToEnd(file('%PDF no signature', 1000)), false);
});
