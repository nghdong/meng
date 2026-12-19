import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameLine, stillPointer } from '../src/content/page.ts';

const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, bottom: top + height, height }) as DOMRect });

test('the hover card switches at once only to a place on the same line, not to one the pointer crosses on its way to the card', () => {
  assert.equal(sameLine(box(100, 20), box(102, 18)), true, 'two words of one line');
  assert.equal(sameLine(box(100, 20), box(78, 20)), false, 'the line above');
  assert.equal(sameLine(box(100, 20), box(111, 20)), false, 'boxes that touch by less than half a line');
});

test('a mousemove that Chrome sends when the layout changes under a still pointer is not a move, so it does not close the hover card', () => {
  assert.equal(stillPointer({ x: 40, y: 300 }, { clientX: 40, clientY: 300 }), true, 'the subtitle grew under the pointer');
  assert.equal(stillPointer({ x: 40, y: 300 }, { clientX: 41, clientY: 300 }), false, 'the pointer moved');
  assert.equal(stillPointer(null, { clientX: 40, clientY: 300 }), false, 'the first move');
});
