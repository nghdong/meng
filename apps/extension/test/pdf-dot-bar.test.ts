import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BarState } from '../src/pages/pdf/dot-bar.ts';
import { BAR_MS, FIRST_BARS, barAt, barBy, barPrefsOf, barSize, barWatch, hoverGate, noteKey } from '../src/pages/pdf/dot-bar.ts';

const view = { width: 1000, height: 700 };
/** Where the 20px M of a bar stands: past the bar's edge, its padding and the room round the M in its button. */
const mLeft = (place: ReturnType<typeof barAt>, button = 28): number => {
  const inset = 5 + (button - 20) / 2;
  return 'left' in place ? place.left + inset : view.width - place.right - inset - 20;
};

test('the bar is as wide as its buttons: three at first, seven for a highlight, one fewer each where Meng looks nothing up', () => {
  assert.deepEqual(barSize(28, true), { height: 38, short: 98, full: 225 });
  assert.deepEqual(barSize(28, false), { height: 38, short: 68, full: 195 });
  assert.equal(barSize(44, true).height, 54, 'on a touch screen');
});

test('the M of the bar stands in the column of the dot, 1px under the line, whichever side the bar opens to', () => {
  assert.deepEqual(barAt({ left: 400, top: 202 }, 28, true, view), { top: 201, left: 391 });
  for (const button of [28, 44]) for (const left of [60, 400, 760, 900, 968]) assert.equal(mLeft(barAt({ left, top: 202 }, button, true, view), button), left);
});

test('near the right edge the bar is turned round, and growing moves nothing', () => {
  const dot = { left: 900, top: 202 };
  assert.ok('right' in barAt(dot, 28, true, view));
  for (const left of [400, 766, 767, 768, 900]) assert.deepEqual(barAt({ left, top: 202 }, 28, true, view, true), barAt({ left, top: 202 }, 28, true, view), `dot at ${left}`);
  const tight = { width: 300, height: 700 };
  const grown = barAt({ left: 140, top: 202 }, 28, true, tight, true);
  assert.ok((('left' in grown ? grown.left : grown.right) + 225) <= 300 - 8, 'where neither side holds it, the whole bar is pushed into the window');
});

test('at the bottom of the window the bar stays in it and still holds the place of the dot', () => {
  const place = barAt({ left: 400, top: 676 }, 28, true, view);
  assert.equal(place.top, 654);
  assert.ok(676 + 1 >= place.top && 676 + 9 <= place.top + 38, 'the 8px dot lies inside the bar');
});

test('the bar of a highlight stands where the dot of its text would be, or over its first line with no room under', () => {
  assert.deepEqual(barBy({ top: 200 }, { right: 400, bottom: 260 }, 24, 28, true, view), { left: 415, top: 261 });
  assert.deepEqual(barBy({ top: 600 }, { right: 400, bottom: 680 }, 24, 28, true, view), { left: 415, top: 561 });
  assert.equal((barBy({ top: 200 }, { right: 980, bottom: 260 }, 24, 28, true, view) as { left: number }).left, 767, 'whole in the window');
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const watching = () => {
  const seen = { state: 'dot' as BarState, opened: 0, folded: 0, taught: 0, byPointer: [] as boolean[] };
  const watch = barWatch({
    state: () => seen.state,
    open: (byPointer) => { seen.byPointer.push(byPointer); seen.opened += 1; seen.state = 'bar'; },
    fold: () => { seen.folded += 1; seen.state = 'dot'; },
    taught: () => { seen.taught += 1; },
  });
  return { seen, watch };
};
const at = (x: number, y = 0) => ({ x, y });

test('the bar opens as the pointer comes onto the dot, stays over a short slip off it and folds once the pointer is gone', async () => {
  const { seen, watch } = watching();
  watch.offered(at(0), false);
  watch.moved(at(10), false, false);
  assert.equal(seen.opened, 0);
  watch.moved(at(30), true, false);
  assert.equal(seen.opened, 1);
  watch.moved(at(80), false, false);
  await sleep(BAR_MS.fold / 2);
  watch.moved(at(40), true, false);
  await sleep(BAR_MS.fold * 1.5);
  assert.equal(seen.folded, 0);
  watch.moved(at(80), false, false);
  await sleep(BAR_MS.fold * 1.5);
  assert.equal(seen.folded, 1);
});

test('a dot under the mouse that made the selection waits: until the pointer has left it, or with the hover lookup on until it has gone 5px', () => {
  const off = watching();
  off.watch.offered(at(30), true);
  off.watch.moved(at(33), true, false);
  off.watch.moved(at(40), true, false);
  assert.equal(off.seen.opened, 0);
  off.watch.moved(at(80), false, false);
  off.watch.moved(at(40), true, false);
  assert.equal(off.seen.opened, 1);
  const on = watching();
  on.watch.offered(at(30), true);
  on.watch.moved(at(33), true, true);
  assert.equal(on.seen.opened, 0);
  assert.deepEqual(on.watch.released(), at(30));
  on.watch.moved(at(36), true, true);
  assert.equal(on.seen.opened, 1);
  assert.equal(on.watch.released(), null);
});

test('a bar put away under the pointer stays away until the pointer has left and come back', () => {
  const { seen, watch } = watching();
  watch.offered(null, false);
  watch.moved(at(30), true, false);
  seen.state = 'dot';
  watch.away();
  watch.moved(at(32), true, false);
  assert.equal(seen.opened, 1);
  watch.moved(at(80), false, false);
  watch.moved(at(32), true, false);
  assert.equal(seen.opened, 2);
});

test('the bar\'s M, drawn lower than the dot\'s, looks nothing up under a pointer that came to the dot and stopped below its M, as on a web page', () => {
  const dot = { left: 100, top: 200 };
  const under = at(104, 225);
  const counts = hoverGate(dot, 350);
  assert.equal(counts(at(102, 227), 0, true), false);
  assert.equal(counts(under, 20, true), false);
  assert.equal(counts(at(105, 226), 900, true), false, 'a hand at rest still trembles');
  assert.equal(counts(at(108, 222), 1_000, true), true, 'it stood still, then moved on');
  const onDot = hoverGate(dot, 350);
  assert.equal(onDot(at(104, 205), 0, true), true);
  assert.equal(onDot(under, 20, true), true, 'it has been on the dot');
  const back = hoverGate(dot, 350);
  assert.equal(back(at(140, 220), 0, false), false);
  assert.equal(back(under, 20, true), true, 'it has left the dot and come back to the M');
});

test('the bar of a highlight clicked on the page stays until the pointer has been on it, then goes a little later than a dot folds', async () => {
  const { seen, watch } = watching();
  seen.state = 'highlight';
  watch.offered(null, false);
  watch.moved(at(300), false, false);
  await sleep(BAR_MS.leave * 1.2);
  assert.equal(seen.folded, 0);
  watch.moved(at(30), true, false);
  watch.moved(at(300), false, false);
  await sleep(BAR_MS.fold * 1.3);
  assert.equal(seen.folded, 0);
  await sleep(BAR_MS.leave);
  assert.equal(seen.folded, 1);
  assert.equal(seen.opened, 0);
});

test('a new reader sees the bar open by itself and fold, and a selection taken back meanwhile opens nothing', async () => {
  const { seen, watch } = watching();
  watch.offered(at(0), false);
  watch.teach();
  seen.state = 'none';
  await sleep(BAR_MS.first.wait * 1.2);
  assert.deepEqual([seen.opened, seen.taught], [0, 0]);
  seen.state = 'dot';
  watch.teach();
  await sleep(BAR_MS.first.wait * 1.2);
  assert.deepEqual([seen.opened, seen.taught, seen.folded], [1, 1, 0]);
  await sleep(BAR_MS.first.show);
  assert.equal(seen.folded, 1);
});

test('a bar that opened by itself over the mouse that made the selection stays once the pointer uses it, and says that no pointer opened it', async () => {
  const { seen, watch } = watching();
  watch.offered(at(30), true);
  watch.teach();
  await sleep(BAR_MS.first.wait * 1.2);
  assert.deepEqual(seen.byPointer, [false]);
  watch.moved(at(60), true, false);
  await sleep(BAR_MS.first.show * 1.1);
  assert.equal(seen.folded, 0);
  watch.moved(at(200), false, false);
  await sleep(BAR_MS.fold * 1.5);
  assert.equal(seen.folded, 1);
  watch.moved(at(30), true, false);
  assert.deepEqual(seen.byPointer, [false, true]);
});

test('a bar that opened by itself and folded unused leaves the dot waiting for the pointer to leave it, as before', async () => {
  const { seen, watch } = watching();
  watch.offered(at(30), true);
  watch.teach();
  await sleep(BAR_MS.first.wait + BAR_MS.first.show * 1.1);
  assert.equal(seen.folded, 1);
  watch.moved(at(33), true, false);
  assert.equal(seen.opened, 1);
  watch.moved(at(80), false, false);
  watch.moved(at(33), true, false);
  assert.equal(seen.opened, 2);
});

test('the bar remembers the last color and how many times it still opens by itself, and reads anything else as new', () => {
  assert.deepEqual(barPrefsOf(undefined), { color: 'yellow', firstLeft: FIRST_BARS });
  assert.deepEqual(barPrefsOf({ color: 'pink', firstLeft: 0 }), { color: 'pink', firstLeft: 0 });
  assert.deepEqual(barPrefsOf({ color: 'mauve', firstLeft: -4 }), { color: 'yellow', firstLeft: 0 });
  assert.deepEqual(barPrefsOf({ color: 'blue', firstLeft: 1.5 }), { color: 'blue', firstLeft: FIRST_BARS });
});

test('Alt+H and Alt+N are read by the place of the key, since a Mac types another letter with Option held', () => {
  const key = (code: string, more = {}) => ({ code, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, ...more });
  assert.equal(noteKey(key('KeyH')), 'highlight');
  assert.equal(noteKey(key('KeyN')), 'note');
  for (const other of [key('KeyM'), key('KeyH', { altKey: false }), key('KeyH', { ctrlKey: true }), key('KeyN', { shiftKey: true }), key('KeyN', { repeat: true })]) assert.equal(noteKey(other), null);
});
