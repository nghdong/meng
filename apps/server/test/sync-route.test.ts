import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LookupDraft, Rev, SyncPage, UserId } from '@meng/domain';
import { buildRequest, readResponse } from '@meng/wire';
import type { Lane } from './kit.ts';
import { capture, codeOf, guestToken, openLane, signIn } from './kit.ts';

const HANG = { timeout: 20_000 };
const BASE = 'https://meng.test';
const none = (text: string): LookupDraft => ({ capture: capture(text), result: { kind: 'none', aiError: null } });

async function pull(lane: Lane, token: string, cursor: string | null, limit: number): Promise<SyncPage> {
  const { url } = buildRequest('GET /v1/sync', BASE, { cursor: cursor as never, limit });
  const response = await lane.send('GET', new URL(url).pathname + new URL(url).search, { token });
  const reply = readResponse('GET /v1/sync', response.status, await response.text());
  assert.ok(reply?.ok === true, `the pull failed: ${JSON.stringify(reply)}`);
  return reply.value;
}
async function push(lane: Lane, token: string, drafts: LookupDraft[]): Promise<void> {
  const { body } = buildRequest('POST /v1/drafts', BASE, { drafts });
  assert.equal((await lane.send('POST', '/v1/drafts', { token, raw: body ?? '' })).status, 200);
}

test('pages go in rev order, the last page alone carries head, and walking the cursors returns every entity once', HANG, async () => {
  const lane = openLane();
  const { access, user } = await signIn(lane, 'alice');
  await push(lane, access, ['ran', 'walked', 'slept', 'swam', 'sang'].map(none));
  const seen: number[] = [];
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const page = await pull(lane, access, cursor, 2);
    pages++;
    seen.push(...page.entities.map((entity) => entity.value.rev));
    assert.ok(page.entities.length <= 2);
    if (page.more) {
      assert.equal(page.head, null, 'a page before the last carried head');
      cursor = page.cursor;
      continue;
    }
    const { head } = lane.store.read.changedSince(user as UserId, 0 as Rev, 1);
    assert.deepEqual(page.head, head, 'the last page head is not the vault head');
    break;
  }
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.length >= 5 && pages >= 3, `${seen.length} entities in ${pages} pages`);
});

test('a cursor past the head returns an empty last page with head; a bad cursor is invalid_request; a guest is unauthenticated; limit stops at 500', HANG, async () => {
  const lane = openLane();
  const { access, user } = await signIn(lane, 'alice');
  await push(lane, access, [none('ran')]);
  const top = lane.store.read.changedSince(user as UserId, 0 as Rev, 1).head.rev;
  const past = await pull(lane, access, String(top + 1000), 10);
  assert.deepEqual([past.entities.length, past.more, past.head?.rev, past.cursor], [0, false, top, String(top + 1000)]);
  assert.equal(await codeOf(lane.send('GET', '/v1/sync?cursor=abc', { token: access })), 'invalid_request');
  assert.equal(await codeOf(lane.send('GET', '/v1/sync', { token: await guestToken(lane) })), 'unauthenticated');
  assert.equal(await codeOf(lane.send('GET', '/v1/sync')), 'unauthenticated');
  await push(lane, access, Array.from({ length: 50 }, (_, i) => none(`w${i}`)));
  for (let round = 0; round < 11; round++) await push(lane, access, Array.from({ length: 50 }, (_, i) => none(`r${round}w${i}`)));
  const big = await pull(lane, access, null, 5000);
  assert.deepEqual([big.entities.length, big.more], [500, true]);
});
