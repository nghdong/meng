import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import type { DictionaryEntry, GrantId, Rev, Timestamp, UserId } from '@meng/domain';
import { newLookupId, wordKey } from '@meng/domain';
import { openIdbStore, seedReplica } from '@meng/store-idb';

test('a dictionary entry held in both the replica and local has exactly one line in the device export', { timeout: 10_000 }, async () => {
  const factory = new IDBFactory();
  const store = await openIdbStore(factory);
  const user = 'u-export' as UserId;
  assert.equal(await store.session.signIn(user, 'http://127.0.0.1:1', 'grant-1' as GrantId), true);
  const base: Omit<DictionaryEntry, 'rev'> = {
    wordKey: wordKey('ran'), sources: ['google_gtx'], translation: 'chạy', phonetic: null, senses: [], definitions: [], fetchedAt: Date.UTC(2026, 9, 1) as Timestamp,
  };
  await seedReplica([{ type: 'dictionary', value: { ...base, rev: 1 as Rev } }], factory);
  const newer = { ...base, translation: 'đã chạy', fetchedAt: Date.UTC(2026, 10, 1) as Timestamp };
  const sentence = 'The dog ran home.';
  const id = newLookupId(Date.UTC(2026, 10, 1) as Timestamp);
  await store.drafts.open({ id, text: 'ran', context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: { kind: 'web', url: 'https://example.com/a', title: 'A' }, anchor: null, capturedAt: Date.UTC(2026, 10, 1) as Timestamp });
  await store.local.put(id, [{ type: 'dictionary', value: newer }]);
  const local = (await store.reads.exportPage(JSON.stringify(['word', '']), 500)).entities;
  assert.ok(local.some((entity) => entity.type === 'dictionary' && entity.value.translation === 'đã chạy'), `local entry written: ${JSON.stringify(local)}`);
  const lines = [];
  for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
    const page = await store.reads.exportPage(cursor, 500);
    lines.push(...page.entities);
    cursor = page.next;
  }
  const dictionary = lines.filter((entity) => entity.type === 'dictionary');
  assert.equal(dictionary.length, 1, `dictionary lines ${JSON.stringify(dictionary)}`);
  store.close();
});

test('a restore that opens a new generation makes the device export say complete false again', { timeout: 10_000 }, async () => {
  const factory = new IDBFactory();
  const store = await openIdbStore(factory);
  const user = 'u-export-2' as UserId;
  assert.equal(await store.session.signIn(user, 'http://127.0.0.1:1', 'grant-1' as GrantId), true);
  await seedReplica([{ type: 'word', value: { lemma: 'run' as never, status: 'known', rev: 5 as Rev } }], factory);
  const complete = async () => (await store.reads.exportPage(null, 500)).complete;
  assert.equal(await complete(), false, 'before any pull');
  assert.equal(await store.replica.compare(user, 0 as Rev, { rev: 9 as Rev, digests: {} }, 'export'), 'equal');
  assert.equal(await complete(), true, 'after a pull reached the end');
  assert.equal(await store.replica.compare(user, 9 as Rev, { rev: 1 as Rev, digests: {} }, 'export'), 'again');
  assert.equal(await complete(), false, 'a new generation after a server restore');
  store.close();
});
