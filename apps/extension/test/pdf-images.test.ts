import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Box, ImageOps } from '../src/pages/pdf/images.ts';
import { imageBoxes, isPicturePage, pictureAt, textless } from '../src/pages/pdf/images.ts';

const OPS: ImageOps = { save: 10, restore: 11, transform: 12, formBegin: 74, formEnd: 75, single: [85, 86, 83, 90], many: [84, 87, 88, 89] };
const A4: Box = [0, 0, 595, 842];

test('a scanned page paints one picture over the whole page', () => {
  const boxes = imageBoxes([10, 12, 85, 11], [null, [595, 0, 0, 842, 0, 0], ['img_p0_1'], null], OPS, A4);
  assert.deepEqual(boxes, [[0, 0, 595, 842]]);
});

test('the matrix of a picture follows save, restore, transforms and form XObjects', () => {
  const fn = [10, 12, 74, 12, 85, 75, 11, 86];
  const args = [null, [1, 0, 0, 1, 100, 200], [[2, 0, 0, 2, 0, 0], [0, 0, 100, 100]], [50, 0, 0, 25, 0, 0], ['img'], null, null, [{}]];
  const boxes = imageBoxes(fn, args, OPS, A4);
  assert.deepEqual(boxes[0], [100, 200, 200, 250], 'translated, then scaled twice by the form, then 50 by 25');
  assert.equal(boxes.length, 1, 'the inline picture after restore stands in the unit square at the origin, too small to count');
});

test('a picture turned 90° gets its box, a group counts as the whole page, and boxes are clipped to the page', () => {
  assert.deepEqual(imageBoxes([12, 85], [[0, 300, -400, 0, 500, 100], ['img']], OPS, A4), [[100, 100, 500, 400]]);
  assert.deepEqual(imageBoxes([84], [[]], OPS, A4), [A4]);
  assert.deepEqual(imageBoxes([12, 85], [[1000, 0, 0, 1000, -100, -100], ['img']], OPS, A4), [A4]);
  assert.deepEqual(imageBoxes([12, 85], [['bad'], ['img']], OPS, A4), [], 'an argument of an unknown shape changes no matrix');
});

test('a page whose text holds no word is textless: blank, a page number or a stamp', () => {
  assert.equal(textless(''), true);
  assert.equal(textless('  12 \n'), true);
  assert.equal(textless('p. 4'), true);
  assert.equal(textless('Chapter one'), false);
});

test('pictureAt tells a picture page from a picture on a page with text, and leaves out backgrounds and icons', () => {
  const scan = { boxes: [[0, 0, 1, 1]] as Box[], textless: true };
  assert.equal(isPicturePage(scan), true);
  assert.equal(pictureAt(scan, 0.5, 0.5), 'page');
  assert.equal(isPicturePage({ boxes: [], textless: true }), false, 'a blank page is no picture');
  assert.equal(pictureAt({ boxes: [], textless: true }, 0.5, 0.5), null);
  const article = { boxes: [[0.1, 0.1, 0.6, 0.4], [0, 0, 1, 1], [0.9, 0.9, 0.95, 0.92]] as Box[], textless: false };
  assert.equal(pictureAt(article, 0.3, 0.2), 'image');
  assert.equal(pictureAt(article, 0.5, 0.8), null, 'only the background is there');
  assert.equal(pictureAt(article, 0.92, 0.91), null, 'an icon is not a picture to read');
  assert.equal(pictureAt({ ...article, textless: null }, 0.3, 0.2), null, 'nothing is said before the text is read');
});
