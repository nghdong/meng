import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameLine, stillPointer } from '../src/content/page.ts';
import { hoverPress, onM } from '../src/content/popup.ts';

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

const REST_MS = 20;
const rested = () => new Promise((resolve) => setTimeout(resolve, REST_MS * 3));
/** A move to `x`, along the middle of the M. */
const to = (x: number, more: Partial<MouseEvent> = {}) => ({ clientX: x, clientY: 10, movementX: 3, movementY: 0, buttons: 0, ...more });
const UNMOVED = { movementX: 0, movementY: 0 };
const hovering = (released: { x: number; y: number } | null = null, inside = false) => {
  const seen = { lookups: 0, ring: [] as boolean[] };
  return { seen, hover: hoverPress(() => { seen.lookups += 1; }, { released, inside, rest: REST_MS, counting: (on) => { seen.ring.push(on); } }) };
};

test('a pointer that comes onto the M and stands still looks up once, and a hand that trembles stands still', async () => {
  const { seen, hover } = hovering();
  hover.moved(to(4));
  hover.moved(to(6));
  hover.moved(to(7));
  assert.equal(seen.lookups, 0, 'not at once');
  assert.deepEqual(seen.ring, [true], 'moves of up to 3px do not start the count again');
  await rested();
  hover.moved(to(15));
  await rested();
  assert.equal(seen.lookups, 1);
});

test('a pointer that crosses the M, however slowly, looks nothing up: each move longer than 3px starts the count again', async () => {
  const { seen, hover } = hovering();
  const crossing = Date.now();
  for (let x = 0; Date.now() - crossing < REST_MS * 4; x += 4) {
    hover.moved(to(x));
    await new Promise((resolve) => setTimeout(resolve, REST_MS / 10));
  }
  assert.equal(seen.lookups, 0, 'it was on the M four times as long as the wait');
  hover.left();
  await rested();
  assert.equal(seen.lookups, 0);
  assert.equal(seen.ring.at(-1), false, 'the ring empties');
});

test('a key, a press or a scroll while the pointer is on the M silences the hover until the pointer has left and come back', async () => {
  const { seen, hover } = hovering();
  hover.moved(to(4));
  hover.busy();
  hover.moved(to(12));
  await rested();
  assert.equal(seen.lookups, 0);
  assert.deepEqual(seen.ring, [true, false]);
  hover.left();
  hover.busy();
  hover.moved(to(4));
  await rested();
  assert.equal(seen.lookups, 1, 'a key pressed while the pointer was elsewhere does not count');
});

test('a drag that ends beside the M looks nothing up while the hand only slips, and does once the pointer goes to the M', async () => {
  const { seen, hover } = hovering({ x: 100, y: 100 });
  assert.equal(hover.travelled({ x: 103, y: 102 }), false);
  hover.moved(to(4));
  await rested();
  assert.equal(seen.lookups, 0);
  assert.equal(hover.travelled({ x: 106, y: 104 }), true);
  assert.equal(hover.travelled({ x: 100, y: 100 }), true, 'it has gone away once, so it may come back to the same point');
  hover.moved(to(9));
  await rested();
  assert.equal(seen.lookups, 1);
});

test('a key pressed right after a drag that ended on the M itself silences it too, before any move', async () => {
  const { seen, hover } = hovering({ x: 100, y: 100 }, true);
  hover.busy();
  hover.travelled({ x: 110, y: 100 });
  hover.moved(to(10));
  await rested();
  assert.equal(seen.lookups, 0);
});

test('an M that a scroll brings under the pointer, or a pointer with a button down, looks nothing up until the pointer has left and come back', async () => {
  const scrolled = hovering();
  const dragging = hovering();
  scrolled.hover.moved(to(4, UNMOVED));
  scrolled.hover.moved(to(9));
  dragging.hover.moved(to(4, { buttons: 1 }));
  await rested();
  for (const { seen } of [scrolled, dragging]) assert.equal(seen.lookups, 0);
  for (const { hover } of [scrolled, dragging]) {
    hover.left();
    hover.moved(to(4));
  }
  await rested();
  for (const { seen } of [scrolled, dragging]) assert.equal(seen.lookups, 1);
});

test('only the 20px M listens for a hover, not the rest of the 28px box that takes its clicks', () => {
  const spot = { left: 100, top: 200 };
  assert.equal(onM(spot, { x: 119, y: 219 }), true);
  assert.equal(onM(spot, { x: 124, y: 210 }), false);
  assert.equal(onM(spot, { x: 110, y: 224 }), false);
});
