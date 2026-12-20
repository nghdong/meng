import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LookupId, PageRef } from '@meng/domain';
import type { FrameMessage, LocalView } from '../src/content/frames.ts';
import { mergeStates, topFrames } from '../src/content/frames.ts';
import { parentOrigin, tooSmall } from '../src/content/guest.ts';
import type { PageState } from '../src/protocol.ts';

const PAGE: PageRef = { kind: 'web', url: 'https://lms.example.edu/course/7', title: 'Week 7' };
const A = '01900000-0000-7000-8000-00000000000a' as LookupId;
const B = '01900000-0000-7000-8000-00000000000b' as LookupId;
const state = (places: PageState['places'], focused: PageState['focused'] = null): PageState => ({ page: PAGE, places, focused });

test('the places of the frames of a tab merge into one page, and each lookup routes to the frame that holds its place', () => {
  const merged = mergeStates([
    { frame: 0, state: state([{ lookupId: A }]) },
    { frame: 5, state: state([{ lookupId: B }, { lookupId: A }]) },
  ], null);
  assert.deepEqual(merged.state.places, [{ lookupId: A }, { lookupId: B }]);
  assert.equal(merged.route(A), 0);
  assert.equal(merged.route(B), 5);
  assert.equal(merged.route('01900000-0000-7000-8000-00000000000c' as LookupId), null);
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
  const local = { focused: null as PageState['focused'], places: [{ lookupId: A }] as PageState['places'] };
  const view: LocalView = {
    state: () => state(local.places, local.focused),
    focus: (lookupId) => { local.focused = { lookupId }; },
    unfocus: () => { local.focused = null; },
  };
  return { frames, sent, notices, local, view };
}

test('a tab whose frames hold no place answers from the top frame alone, with no message', () => {
  const x = tab({});
  assert.equal(x.frames.has(), false);
  assert.equal(x.sent.length, 0);
});

test('once a frame says it holds places, the side panel gets them, and its "go to" reaches that frame', async () => {
  const x = tab({ 9: state([{ lookupId: B }]) });
  x.frames.heard(9, { kind: 'places' }, x.view);
  assert.deepEqual(x.notices, ['page_state_changed'], 'the panel reads the page again');
  const read = await x.frames.state(x.view);
  assert.deepEqual(read.places.map((place) => place.lookupId), [A, B]);

  x.local.focused = null;
  const focused = await x.frames.focus(x.view, B);
  assert.deepEqual(x.sent.filter((one) => one.message.kind === 'focus').map((one) => one.message), [{ kind: 'focus', lookupId: B }]);
  assert.deepEqual(focused.focused, { lookupId: B }, 'the panel sees the place it asked for');
  assert.equal(x.local.focused, null, 'the top frame drops its own highlight');

  await x.frames.focus(x.view, A);
  assert.deepEqual(x.local.focused, { lookupId: A }, 'a place of the top frame is focused there');
  assert.deepEqual(x.sent.filter((one) => one.message.kind === 'focus').at(-1)?.message, { kind: 'focus', lookupId: null }, 'and the frame drops its highlight');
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

test('a small frame posts its card token to its parent origin only, and keeps its card under a parent it cannot name', () => {
  assert.equal(parentOrigin(['https://news.example.com', 'https://news.example.com']), 'https://news.example.com');
  assert.equal(parentOrigin(['null']), null);
  assert.equal(parentOrigin([]), null);
  assert.equal(parentOrigin(undefined), null);
});
