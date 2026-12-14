import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS_VERSION, captureOf, deriveKeys, pageKeyOf } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { PAGE, capture, explained, fresh, plantLocal, rawPut, saved, seedLookup, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const STORES = ['changes', 'dictionary', 'drafts', 'ignore', 'local', 'lookups', 'meta', 'recentFiles', 'session', 'usage', 'words'];

function rawOpen(factory: IDBFactory, version?: number, upgrade?: (db: IDBDatabase, tx: IDBTransaction) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? factory.open('meng') : factory.open('meng', version);
    request.onupgradeneeded = () => upgrade?.(request.result, request.transaction!);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
const indexesOf = (db: IDBDatabase, store: string): Record<string, unknown> => {
  const objectStore = db.transaction([store]).objectStore(store);
  return Object.fromEntries([...objectStore.indexNames].map((name) => [name, objectStore.index(name).keyPath]));
};

test('a fresh database gets every store and index of design.md 3.3, and records the key rules it was built with', HANG, async () => {
  const factory = fresh();
  await openIdbStore(factory);
  const db = await rawOpen(factory);
  assert.equal(db.version, 5);
  assert.deepEqual([...db.objectStoreNames].sort(), STORES);
  assert.deepEqual(indexesOf(db, 'lookups'), { gen: 'gen', lemma: 'entity.value.lemma', lemmaForm: ['entity.value.lemma', 'keys.wordKey'], pageKey: 'keys.pageKey', placeKey: 'keys.placeKey', rev: 'entity.value.rev', spotKey: 'keys.spotKey' });
  assert.deepEqual(indexesOf(db, 'words'), { gen: 'gen', rev: 'entity.value.rev' });
  for (const store of ['dictionary', 'ignore']) assert.deepEqual(indexesOf(db, store), { gen: 'gen' }, store);
  assert.deepEqual(indexesOf(db, 'drafts'), { pageKey: 'keys.pageKey', placeKey: 'keys.placeKey', spotKey: 'keys.spotKey' });
  assert.deepEqual(indexesOf(db, 'changes'), { lookupId: 'change.lookupId' });
  for (const store of ['session', 'local', 'usage', 'meta']) assert.deepEqual(indexesOf(db, store), {}, store);
  assert.deepEqual(indexesOf(db, 'recentFiles'), { openedAt: 'openedAt' });
  db.close();
  assert.deepEqual((await dumpIdbStore(factory)).meta, [{ key: 'keysVersion', value: KEYS_VERSION }]);
});

test('a version 1 database gains the lookupId index of changes and the gen index of the replica, and keeps its queued rows', HANG, async () => {
  const factory = fresh();
  const old = await rawOpen(factory, 1, (db) => {
    db.createObjectStore('session');
    db.createObjectStore('changes', { keyPath: 'seq', autoIncrement: true });
    for (const name of ['lookups', 'words', 'dictionary', 'ignore', 'local', 'drafts', 'usage', 'meta']) db.createObjectStore(name);
  });
  old.close();
  await rawPut(factory, 'changes', [{ value: { seq: 1, change: { kind: 'lookup.erase', lookupId: 'a' }, attempts: 0, parked: false, error: null } }]);
  (await openIdbStore(factory)).close();
  const db = await rawOpen(factory);
  assert.deepEqual({ version: db.version, changes: indexesOf(db, 'changes'), lookups: indexesOf(db, 'lookups') }, { version: 5, changes: { lookupId: 'change.lookupId' }, lookups: { gen: 'gen', lemmaForm: ['entity.value.lemma', 'keys.wordKey'] } });
  db.close();
  assert.deepEqual((await dumpIdbStore(factory)).changes?.map(({ key }) => key), [1]);
});

test('a version 2 database keeps every replica row and its replica state, and the gen index of version 3 counts them', HANG, async () => {
  const factory = fresh();
  const old = await rawOpen(factory, 2, (db) => {
    db.createObjectStore('session');
    db.createObjectStore('changes', { keyPath: 'seq', autoIncrement: true }).createIndex('lookupId', 'change.lookupId');
    for (const name of ['lookups', 'words', 'dictionary', 'ignore', 'local', 'drafts', 'usage', 'meta']) db.createObjectStore(name);
  });
  old.close();
  const a = saved(capture('ran'), 3);
  await rawPut(factory, 'lookups', [{ value: { entity: { type: 'lookup', value: a }, gen: 0, keys: deriveKeys(captureOf(a)) }, key: a.id }]);
  await rawPut(factory, 'words', [{ value: { entity: { type: 'word', value: { lemma: 'ran', status: 'known', rev: 4 } }, gen: 0 }, key: 'ran' }]);
  await rawPut(factory, 'dictionary', [{ value: { entity: { type: 'dictionary', value: { wordKey: 'ran', rev: 5 } }, gen: 0 }, key: 'ran' }]);
  await rawPut(factory, 'ignore', [{ value: { entity: { type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: false, ignored: true, rev: 6 } }, gen: 0 }, key: ['host', 'example.com'] }]);
  await rawPut(factory, 'meta', [{ value: { cursor: '6', highest: 6, digests: { lookup: 1, word: 2, dictionary: 3, ignore: 4 } }, key: 'replica' }, { value: KEYS_VERSION, key: 'keysVersion' }]);
  const before = await dumpIdbStore(factory);
  (await openIdbStore(factory)).close();
  const after = await dumpIdbStore(factory);
  for (const name of ['lookups', 'words', 'dictionary', 'ignore', 'meta']) assert.deepEqual(after[name], before[name], `${name} changed on upgrade`);
  const db = await rawOpen(factory);
  const counts = await new Promise<number[]>((resolve) => {
    const tx = db.transaction(['lookups', 'words', 'dictionary', 'ignore']);
    const requests = ['lookups', 'words', 'dictionary', 'ignore'].map((name) => tx.objectStore(name).index('gen').count(0));
    tx.oncomplete = () => resolve(requests.map((request) => request.result));
  });
  assert.deepEqual([db.version, ...counts], [5, 1, 1, 1, 1]);
  db.close();
});

test('a database written under other key rules gets its lookup and draft keys rebuilt before the store answers', HANG, async () => {
  const factory = fresh();
  const store = await openIdbStore(factory);
  const draft = capture('ran');
  const kept = capture('walked');
  await store.drafts.open(draft);
  await store.drafts.finish(draft.id, explained('chạy'));
  await seedLookup(factory, saved(kept, 3));
  await seedSession(factory, session('u1'));
  await plantLocal(factory, [{ type: 'ignore', value: { scope: 'page', value: 'https://example.com/story', subdomains: false, ignored: true } }]);
  const stale = { pageKey: 'old:page', placeKey: 'old:place', spotKey: 'old:spot' };
  const dump = await dumpIdbStore(factory);
  await rawPut(factory, 'drafts', dump.drafts!.map(({ value }) => ({ value: { ...(value as object), keys: stale } })));
  await rawPut(factory, 'lookups', dump.lookups!.map(({ value }) => ({ value: { ...(value as object), keys: stale } })));
  await rawPut(factory, 'meta', [{ key: 'keysVersion', value: KEYS_VERSION - 1 }]);

  const reopened = await openIdbStore(factory);
  const after = await dumpIdbStore(factory);
  assert.deepEqual(after.drafts!.map(({ value }) => (value as { keys: unknown }).keys), [deriveKeys(draft)]);
  assert.deepEqual(after.lookups!.map(({ value }) => (value as { keys: unknown }).keys), [deriveKeys(kept)]);
  assert.deepEqual(after.meta, [{ key: 'keysVersion', value: KEYS_VERSION }]);
  const marks = await reopened.reads.pageMarks(PAGE);
  assert.equal(marks.pageKey, pageKeyOf(PAGE));
  assert.deepEqual(marks.marks.map((m) => m.lookupId).sort(), [draft.id, kept.id].sort());
  assert.deepEqual(marks.ignoredBy.map((rule) => rule.value), ['https://example.com/story'], 'a page rule set under the old key rules no longer matches its page');
  assert.equal((await reopened.reads.recall(deriveKeys(capture('ran')))).length, 1);
});

test('a database a newer build upgraded opens as it is: its stores, indexes and fields stay, and the older build still reads and writes', HANG, async (t) => {
  const factory = fresh();
  const old = await openIdbStore(factory);
  t.after(() => old.close());
  const draft = capture('ran');
  await old.drafts.open(draft);
  const newer = await rawOpen(factory, 6, (db, tx) => {
    db.createObjectStore('reviews', { keyPath: 'id' });
    tx.objectStore('drafts').createIndex('lemma', 'draft.lemma');
  });
  const row = (await dumpIdbStore(factory)).drafts![0]!.value as object;
  await new Promise<void>((resolve, reject) => {
    const tx = newer.transaction(['drafts', 'reviews'], 'readwrite');
    tx.objectStore('drafts').put({ ...row, review: { due: 1 } });
    tx.objectStore('reviews').put({ id: 'r1', lookupId: draft.id });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  newer.close();
  await assert.rejects(old.drafts.open(capture('walked')), 'a connection that let a newer build upgrade the database kept writing');

  const store = await openIdbStore(factory);
  const second = capture('walked');
  await store.drafts.open(second);
  await store.drafts.finish(draft.id, explained('chạy'));
  assert.deepEqual((await store.reads.pageMarks(PAGE)).marks.map((m) => m.lookupId).sort(), [draft.id, second.id].sort());
  const db = await rawOpen(factory);
  assert.deepEqual({ version: db.version, reviews: db.objectStoreNames.contains('reviews'), lemma: indexesOf(db, 'drafts').lemma }, { version: 6, reviews: true, lemma: 'draft.lemma' });
  db.close();
  const after = await dumpIdbStore(factory);
  assert.deepEqual(after.reviews?.map(({ value }) => value), [{ id: 'r1', lookupId: draft.id }]);
  const first = after.drafts!.map(({ value }) => value as { status: string; review?: unknown }).find((_, i) => after.drafts![i]!.key === draft.id);
  assert.deepEqual({ status: first?.status, review: first?.review }, { status: 'ready', review: { due: 1 } });
});
