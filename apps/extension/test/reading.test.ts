import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chipSpot } from '../src/content/reading.ts';

const VIEW = { width: 1280, height: 800 };
const SIZE = { width: 292, height: 120 };
type Spot = { left: number; top: number };
const box = (left: number, top: number, size = 30) => ({ left, top, right: left + size, bottom: top + size });
const overlaps = (spot: Spot, dot: ReturnType<typeof box>): boolean =>
  dot.right > spot.left && dot.left < spot.left + SIZE.width && dot.bottom > spot.top && dot.top < spot.top + SIZE.height;

test('the note of unread images sits below and right of the pointer when no red dot is there', () => {
  assert.deepEqual(chipSpot({ x: 100, y: 40 }, SIZE, VIEW, [box(900, 300)]), { left: 114, top: 58 });
});

test('the note moves off the red dot of the first image instead of covering it', () => {
  const dot = box(340, 66);
  const spot = chipSpot({ x: 120, y: 40 }, SIZE, VIEW, [dot]);
  assert.equal(overlaps(spot, dot), false);
  assert.ok(spot.left >= 8 && spot.top >= 8 && spot.left + SIZE.width <= VIEW.width - 8 && spot.top + SIZE.height <= VIEW.height - 8, 'inside the window');
});

test('the note goes above the pointer when the dots fill the row below it, and keeps its first place when every place covers one', () => {
  const below = [box(80, 70), box(400, 70)];
  const spot = chipSpot({ x: 300, y: 400 }, SIZE, VIEW, below.map((dot) => ({ ...dot, top: dot.top + 360, bottom: dot.bottom + 360 })));
  assert.equal(spot.top < 400, true);
  const everywhere = Array.from({ length: 40 }, (_, at) => box((at % 8) * 160, Math.floor(at / 8) * 160, 150));
  assert.deepEqual(chipSpot({ x: 300, y: 400 }, SIZE, VIEW, everywhere), { left: 314, top: 418 });
});

test('with no pointer the note takes the top right corner, or another corner clear of the dots', () => {
  assert.deepEqual(chipSpot(null, SIZE, VIEW, []), { left: 972, top: 16 });
  const corner = box(1100, 40);
  const spot = chipSpot(null, SIZE, VIEW, [corner]);
  assert.equal(overlaps(spot, corner), false);
});
