import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarkView } from '@meng/client';
import { guestHost } from '../src/content/guest.ts';
import { heldAfterSettled } from '../src/content/page.ts';
import type { Popup } from '../src/content/popup.ts';
import { wordLookupCount } from '../src/content/popup.ts';

const id = (n: number) => `01900000-0000-7000-8000-00000000000${n}` as MarkView['lookupId'];

test('a card that replayed an earlier lookup of its place holds that lookup once settled, so its "Bỏ" counts and erases the saved lookups', () => {
  const marks = [{ lookupId: id(1), mode: 'word' as const, text: 'timeout' }];
  const capture = id(9);
  const held = heldAfterSettled(capture, capture, id(1));
  assert.equal(held, id(1), 'the replayed lookup, not the capture that was never saved');
  assert.equal(wordLookupCount(marks, held as MarkView['lookupId'], { mode: 'word', text: 'timeout' }), 1, 'one lookup of the word on the page, not two');
  assert.equal(heldAfterSettled(capture, capture, capture), capture, 'a new lookup is saved under its capture');
  assert.equal(heldAfterSettled(id(2), capture, id(1)), id(2), 'a card that went on to another place keeps it');
  assert.equal(heldAfterSettled(null, capture, id(1)), null);
});

test('the top frame\'s card for a small frame confirms "Bỏ" with the count that frame sends, as its own card would', async () => {
  const popup = { open: () => {}, close: () => {}, apply: () => {}, fail: () => {}, signIn: () => {}, follow: () => {} } as unknown as Popup;
  const element = {} as HTMLIFrameElement;
  const host = guestHost(popup, async () => element, () => {});
  const open = { op: 'open' as const, rects: [], model: {}, token: 't' };
  assert.equal(await host.heard(3, open), true);
  assert.equal(host.discards(), 1, 'nothing counted yet: the lookup alone');
  assert.equal(await host.heard(3, { op: 'discards', count: 4 }), true);
  assert.equal(host.discards(), 4);
  assert.equal(await host.heard(5, { op: 'discards', count: 9 }), false, 'another frame does not hold the card');
  assert.equal(host.discards(), 4);
  await host.heard(3, open);
  assert.equal(host.discards(), 1, 'a new card counts again');
});
