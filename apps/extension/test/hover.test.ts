import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameLine, stillPointer } from '../src/content/page.ts';
import { hoverPress } from '../src/content/popup.ts';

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

const MOVE = { movementX: 3, movementY: 0, buttons: 0 };
const STILL = { movementX: 0, movementY: 0, buttons: 0 };
const REST_MS = 20;
const rested = () => new Promise((resolve) => setTimeout(resolve, REST_MS * 3));
const hovering = (released: { x: number; y: number } | null = null) => {
  const seen = { lookups: 0 };
  return { seen, hover: hoverPress(() => { seen.lookups += 1; }, released, REST_MS) };
};

test('a pointer that comes onto the M dot and stays looks up once, however much it moves there', async () => {
  const { seen, hover } = hovering();
  hover.moved(MOVE);
  hover.moved(MOVE);
  assert.equal(seen.lookups, 0, 'not at once');
  await rested();
  hover.moved(MOVE);
  await rested();
  assert.equal(seen.lookups, 1);
});

test('a pointer that only passes over the M dot, or clicks it first, spends no hover lookup', async () => {
  const passing = hovering();
  passing.hover.moved(MOVE);
  passing.hover.left();
  const clicking = hovering();
  clicking.hover.moved(MOVE);
  clicking.hover.pressed();
  await rested();
  assert.equal(passing.seen.lookups, 0);
  assert.equal(clicking.seen.lookups, 0, 'the click itself looks up');
});

test('a drag that ends beside the M dot looks nothing up while the hand only slips, and does once the pointer goes to the dot', async () => {
  const { seen, hover } = hovering({ x: 100, y: 100 });
  assert.equal(hover.travelled({ x: 103, y: 102 }), false);
  hover.moved(MOVE);
  await rested();
  assert.equal(seen.lookups, 0);
  assert.equal(hover.travelled({ x: 106, y: 104 }), true);
  assert.equal(hover.travelled({ x: 100, y: 100 }), true, 'it has gone away once, so it may come back to the same point');
  hover.moved(MOVE);
  await rested();
  assert.equal(seen.lookups, 1);
});

test('an M dot that a scroll brings under the pointer, or a pointer with a button down, looks nothing up until the pointer has left and come back', async () => {
  const scrolled = hovering();
  const dragging = hovering();
  scrolled.hover.moved(STILL);
  scrolled.hover.moved(MOVE);
  dragging.hover.moved({ ...MOVE, buttons: 1 });
  await rested();
  for (const { seen } of [scrolled, dragging]) assert.equal(seen.lookups, 0);
  for (const { hover } of [scrolled, dragging]) {
    hover.left();
    hover.moved(MOVE);
  }
  await rested();
  for (const { seen } of [scrolled, dragging]) assert.equal(seen.lookups, 1);
});
