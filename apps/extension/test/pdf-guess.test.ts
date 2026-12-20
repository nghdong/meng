import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Capture, LookupId, Timestamp } from '@meng/domain';
import { retyped } from '../src/content/retype.ts';
import { guessWord, readingDistance, vocabularyOf } from '../src/pages/pdf/guess.ts';
import type { PageScan } from '../src/pages/pdf/scan-text.ts';
import { scanOfStored, storedOf, turnBox, turnOf, turnPoint, unturnPoint } from '../src/pages/pdf/scan-text.ts';

const book = vocabularyOf([
  'The modern world is modern because modern people read. Clear words, clean pages.',
  'A modest model of the world. The modern reader reads.',
]);

test('a word read unsure is most likely the word of the file read clearly that looks like it', () => {
  assert.equal(guessWord('rnodern', book), 'modern');
  assert.equal(guessWord('Rnodern', book), 'Modern');
  assert.equal(guessWord('RNODERN', book), 'MODERN');
  assert.equal(guessWord('c1ear', book), 'clear');
  // Shapes that look alike cost less than other letters.
  assert.ok(readingDistance('rnodern', 'modern') < readingDistance('nodern', 'modern') + 1);
  assert.ok(readingDistance('rn', 'm') < 1);
});

test('no guess for a word the file has, a word too short, or a word nothing comes close to', () => {
  assert.equal(guessWord('modern', book), null);
  assert.equal(guessWord('a', book), null);
  assert.equal(guessWord('zebra', book), null);
  assert.equal(guessWord('anything', new Map()), null);
});

test('of two words as close, the one the file uses more is the guess', () => {
  const words = vocabularyOf(['carts carts carts cards']);
  assert.equal(guessWord('carxs', words), 'carts');
});

test('a point turns upright with the page and back', () => {
  assert.equal(turnOf(0), 0);
  assert.equal(turnOf(-90), 270);
  assert.equal(turnOf(450), 90);
  for (const turn of [0, 90, 180, 270] as const) {
    const [x, y] = turnPoint(0.2, 0.7, turn);
    const [backX, backY] = unturnPoint(x, y, turn);
    assert.ok(Math.abs(backX - 0.2) < 1e-9 && Math.abs(backY - 0.7) < 1e-9, `turn ${turn}`);
  }
  // The top left corner of a page turned a quarter right is its top right corner upright.
  assert.deepEqual(turnPoint(0, 0, 90), [1, 0]);
  // A box of the whole page stays the whole page, whichever way it turns.
  for (const turn of [90, 180, 270] as const) assert.deepEqual(turnBox([0, 0, 1, 1], turn).map((value) => Math.round(value * 1e9) / 1e9), [0, 0, 1, 1]);
});

test('a scan read on a turned page keeps its turn on the device; an upright one stores none', () => {
  const lines = [[{ text: 'turned', box: [0.1, 0.2, 0.3, 0.04] as [number, number, number, number], unsure: false }]];
  const turned: PageScan = { lines, turn: 90 };
  assert.deepEqual(scanOfStored(storedOf(turned)), turned);
  assert.equal('turn' in storedOf({ lines }), false);
  assert.deepEqual(scanOfStored({ ...storedOf({ lines }), turn: 45 }), { lines });
});

const capture: Capture = {
  id: 'L1' as LookupId,
  text: 'rnodern',
  context: { sentence: 'The rnodern world reads the rnodern way.', paragraph: 'Intro. The rnodern world reads the rnodern way.', before: 'Intro.', after: '' },
  page: { kind: 'pdf', fingerprint: 'f', url: null, title: 't', pageIndex: 0 },
  anchor: { exact: 'rnodern', prefix: 'world reads the ', suffix: ' way.' },
  capturedAt: 1 as Timestamp,
};

test('the word typed takes the place of the word read, in its own spot of the sentence, and the place stays the same', () => {
  const next = retyped(capture, 'rnodern', 'modern', 'L2' as LookupId, 2 as Timestamp);
  assert.equal(next.text, 'modern');
  assert.equal(next.id, 'L2');
  assert.equal(next.context.sentence, 'The rnodern world reads the modern way.');
  assert.equal(next.context.paragraph, 'Intro. The rnodern world reads the modern way.');
  assert.deepEqual(next.anchor, capture.anchor);
  assert.equal(retyped({ ...capture, context: { ...capture.context, sentence: 'nothing here' } }, 'rnodern', 'modern', 'L3' as LookupId, 3 as Timestamp).context.sentence, 'nothing here');
});
