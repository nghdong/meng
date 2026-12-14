import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangeNotice } from '@meng/client';
import { createMeng } from '@meng/client/extension';
import type { Entity, GrantId, PageRef, Rev, UserId } from '@meng/domain';
import { lemmaKey, pageKeyOf } from '@meng/domain';
import { openIdbStore } from '@meng/store-idb';
import { capture, entry, saved } from '../../packages/store-idb/test/fixtures.ts';
import { GUEST_PREFS, guestSecrets, newFactory, prefsDriver } from './steps.ts';

const USER = 'u-notices' as UserId;
const ORIGIN = 'http://127.0.0.1:9';
const STORY: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const OTHER: PageRef = { kind: 'web', url: 'https://example.com/other', title: 'Other' };

test('Test 23: copying a lookup names its page; a word, an ignore rule, a dictionary entry, sign-in and sign-out name all', async () => {
  const opened = await openIdbStore(newFactory());
  const meng = createMeng({ store: async () => opened, auth: guestSecrets(), prefs: prefsDriver(() => GUEST_PREFS, null), dictionary: null, providers: {} });
  const heard: ChangeNotice[] = [];
  meng.onChange((notice) => heard.push(notice));
  await meng.pending();
  const after = async (run: () => Promise<unknown>): Promise<ChangeNotice[]> => {
    heard.length = 0;
    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [...heard];
  };

  assert.deepEqual(await after(() => opened.session.signIn(USER, ORIGIN, 'g-1' as GrantId)), [{ pages: 'all' }], 'sign-in');

  const onStory = saved(capture('ran', { page: STORY }), 1);
  const onOther = saved(capture('walked', { page: OTHER }), 2);
  const lookups: Entity[] = [{ type: 'lookup', value: onStory }, { type: 'lookup', value: onOther }];
  const [copied] = await after(() => opened.replica.adopt(USER, lookups));
  assert.deepEqual(new Set((copied?.pages ?? 'all') as string[]), new Set([pageKeyOf(STORY), pageKeyOf(OTHER)]), 'two lookups name their two pages, not all');

  const one: Entity[] = [{ type: 'lookup', value: { ...onStory, hidden: true, rev: 3 as Rev } }];
  assert.deepEqual(await after(() => opened.replica.adopt(USER, one)), [{ pages: [pageKeyOf(STORY)] }], 'a changed lookup names only its page');

  const others: Array<[string, Entity]> = [
    ['a word', { type: 'word', value: { lemma: lemmaKey('run'), rev: 4 as Rev, status: 'known' } }],
    ['an ignore rule', { type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: false, ignored: true, rev: 5 as Rev } }],
    ['a dictionary entry', { type: 'dictionary', value: { ...entry('ran', 1, 'chạy'), rev: 6 as Rev } }],
  ];
  for (const [name, entity] of others) assert.deepEqual(await after(() => opened.replica.adopt(USER, [entity])), [{ pages: 'all' }], name);

  const leaving = await after(() => opened.session.beginSignOut());
  assert.deepEqual(leaving, [{ pages: 'all' }], 'the start of a sign-out');
  assert.deepEqual(await after(() => opened.session.endSignOut(USER, 'discard')), [{ pages: 'all' }], 'sign-out');
  opened.close();
});
