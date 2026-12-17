import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LookupId, PageRef } from '@meng/domain';
import type { FrameMessage, LocalView } from '../src/content/frames.ts';
import { mergeStates, topFrames } from '../src/content/frames.ts';
import { tooSmall } from '../src/content/guest.ts';
import type { PageState } from '../src/protocol.ts';

const PAGE: PageRef = { kind: 'web', url: 'https://lms.example.edu/course/7', title: 'Week 7' };
const A = '01900000-0000-7000-8000-00000000000a' as LookupId;
const B = '01900000-0000-7000-8000-00000000000b' as LookupId;
const state = (places: PageState['places'], focused: PageState['focused'] = null): PageState => ({ page: PAGE, places, focused });

test('the places of the frames of a tab merge into one page: occurrence 0 where the lookup was made, the others numbered across the frames', () => {
  const merged = mergeStates([
    { frame: 0, state: state([{ lookupId: A, here: true, others: 2, lookedUp: [2] }]) },
    { frame: 5, state: state([{ lookupId: A, here: false, others: 3, lookedUp: [1] }, { lookupId: B, here: true, others: 1, lookedUp: [] }]) },
  ], null);
  assert.deepEqual(merged.state.places, [
    { lookupId: A, here: true, others: 5, lookedUp: [2, 3] },
    { lookupId: B, here: true, others: 1, lookedUp: [] },
  ]);
  assert.deepEqual(merged.route(A, 0), { frame: 0, occurrence: 0 });
  assert.deepEqual(merged.route(A, 2), { frame: 0, occurrence: 2 });
  assert.deepEqual(merged.route(A, 3), { frame: 5, occurrence: 1 });
  assert.deepEqual(merged.route(A, 5), { frame: 5, occurrence: 3 });
  assert.equal(merged.route(A, 6), null);
  assert.deepEqual(merged.route(B, 0), { frame: 5, occurrence: 0 });
  assert.deepEqual(merged.route(B, 1), { frame: 5, occurrence: 1 });
});

function tab(children: Record<number, PageState>) {
  const sent: Array<{ to: number; message: FrameMessage }> = [];
  const notices: string[] = [];
  const frames = topFrames(async (to, message) => {
    sent.push({ to, message });
    if (message.kind === 'state') return children[to];
    if (message.kind === 'focus') return children[to];
    return undefined;
  }, () => notices.push('page_state_changed'));
  const local = { focused: null as PageState['focused'], here: [] as number[], places: [{ lookupId: A, here: true, others: 1, lookedUp: [] }] as PageState['places'] };
  const view: LocalView = {
    state: () => state(local.places, local.focused),
    focus: (lookupId, occurrence) => { local.focused = { lookupId, occurrence }; },
    unfocus: () => { local.focused = null; },
    lookUpHere: (_lookupId, occurrence) => { local.here.push(occurrence); },
  };
  return { frames, sent, notices, local, view };
}

test('a tab whose frames hold no place answers from the top frame alone, with no message', () => {
  const x = tab({});
  assert.equal(x.frames.has(), false);
  assert.equal(x.sent.length, 0);
});

test('once a frame says it holds places, the side panel gets them, and its "go to" and "look up here" reach that frame', async () => {
  const x = tab({ 9: state([{ lookupId: B, here: true, others: 0, lookedUp: [] }, { lookupId: A, here: false, others: 2, lookedUp: [] }]) });
  x.frames.heard(9, { kind: 'places' }, x.view);
  assert.deepEqual(x.notices, ['page_state_changed'], 'the panel reads the page again');
  const read = await x.frames.state(x.view);
  assert.deepEqual(read.places.map((place) => [place.lookupId, place.here, place.others]), [[A, true, 3], [B, true, 0]]);

  x.local.focused = null;
  const focused = await x.frames.focus(x.view, A, 3);
  assert.deepEqual(x.sent.filter((one) => one.message.kind === 'focus').map((one) => one.message), [{ kind: 'focus', lookupId: A, occurrence: 2 }]);
  assert.deepEqual(focused.focused, { lookupId: A, occurrence: 3 }, 'the panel sees the place it asked for, in its own numbering');
  assert.equal(x.local.focused, null, 'the top frame drops its own highlight');

  await x.frames.focus(x.view, A, 1);
  assert.deepEqual(x.local.focused, { lookupId: A, occurrence: 1 }, 'a place of the top frame is focused there');
  assert.deepEqual(x.sent.filter((one) => one.message.kind === 'focus').at(-1)?.message, { kind: 'focus', lookupId: '', occurrence: null }, 'and the frame drops its highlight');

  await x.frames.lookUpHere(x.view, A, 2, 'r1');
  assert.deepEqual(x.sent.find((one) => one.message.kind === 'look_up_here'), { to: 9, message: { kind: 'look_up_here', lookupId: A, occurrence: 1, requestId: 'r1' } });
});

test('a frame that no longer answers drops out of the page', async () => {
  const x = tab({});
  x.frames.heard(4, { kind: 'places' }, x.view);
  const read = await x.frames.state(x.view);
  assert.deepEqual(read.places.map((place) => place.lookupId), [A]);
  assert.equal(x.frames.has(), false);
});

test('a frame too small for the card hands it to the top frame', () => {
  assert.equal(tooSmall({ width: 300, height: 600 }), true);
  assert.equal(tooSmall({ width: 820, height: 80 }), true);
  assert.equal(tooSmall({ width: 820, height: 400 }), false);
});
