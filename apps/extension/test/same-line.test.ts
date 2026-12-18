import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameLine } from '../src/content/page.ts';

const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, bottom: top + height, height }) as DOMRect });

test('the hover card switches at once only to a place on the same line, not to one the pointer crosses on its way to the card', () => {
  assert.equal(sameLine(box(100, 20), box(102, 18)), true, 'two words of one line');
  assert.equal(sameLine(box(100, 20), box(78, 20)), false, 'the line above');
  assert.equal(sameLine(box(100, 20), box(111, 20)), false, 'boxes that touch by less than half a line');
});
