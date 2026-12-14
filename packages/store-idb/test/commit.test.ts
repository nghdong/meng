import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { IDBDatabase as FakeDatabase } from 'fake-indexeddb';
import type { Change, LookupId, Timestamp, UsageReport, WordKey } from '@meng/domain';
import { deriveKeys, newChangeId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { PAGE, T0, capture, entry, explained, fresh, rawOpen, seedSession, session } from './fixtures.ts';

/** fake-indexeddb commits a transaction still in flight when its connection closes, so the on-disk checks of tests/device rely on the properties below. */

let unfinished = 0;
let opened: Array<{ stores: Set<string> }> | null = null;
const original = FakeDatabase.prototype.transaction;
before(() => {
  FakeDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
    const tx = original.apply(this, args);
    if (args[1] === 'readwrite') {
      unfinished++;
      const done = (): void => { unfinished--; };
      tx.addEventListener('complete', done);
      tx.addEventListener('abort', done);
    }
    if (opened !== null) {
      const seen = { stores: new Set<string>() };
      opened.push(seen);
      const objectStore = tx.objectStore.bind(tx);
      tx.objectStore = (name: string) => {
        seen.stores.add(name);
        return objectStore(name);
      };
    }
    return tx;
  } as typeof original;
});
after(() => { FakeDatabase.prototype.transaction = original; });

const REPORT: UsageReport = { provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 } };
const erase = (lookupId: LookupId): Extract<Change, { kind: 'lookup.erase' }> => ({ id: newChangeId(T0), at: T0, kind: 'lookup.erase', lookupId });

test('every write the guest flow makes returns only after its transaction has committed', async () => {
  const factory = fresh();
  const store = await openIdbStore(factory);
  const first = capture('ran');
  const second = capture('walked');
  const writes: Array<[string, () => Promise<unknown>]> = [
    ['drafts.open', () => store.drafts.open(first)],
    ['drafts.open', () => store.drafts.open(second)],
    ['drafts.finish', () => store.drafts.finish(first.id, explained('chạy'))],
    ['local.put', () => store.local.put(first.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }])],
    ['usage.push', () => store.usage.push(REPORT)],
    ['usage.take', () => store.usage.take(10)],
    ['usage.clear', () => store.usage.clear()],
    ['drafts.sweep', () => store.drafts.sweep((T0 + 1) as Timestamp, [])],
    ['drafts.discard', () => store.drafts.discard(first.id, erase(first.id))],
    ['drafts.discard with a session', async () => {
      await seedSession(factory, session('u1'));
      const mine = capture('slept');
      await store.drafts.open(mine);
      return store.drafts.discard(mine.id, erase(mine.id));
    }],
  ];
  for (const [name, run] of writes) {
    await run();
    assert.equal(unfinished, 0, `${name} returned before its transaction committed`);
  }
  store.close();
});

test('drafts.open reads the owner in the transaction that writes the draft, so a sign-in queued behind it relabels the draft', async () => {
  const factory = fresh();
  const store = await openIdbStore(factory);
  const other = await rawOpen(factory);
  const c = capture('ran');
  const opening = store.drafts.open(c);
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  const signIn = new Promise<void>((resolve, reject) => {
    const tx = other.transaction(['session', 'drafts'], 'readwrite');
    tx.objectStore('session').put(session('u1'), 'current');
    const cursor = tx.objectStore('drafts').openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (at === null) return;
      const row = at.value as { owner: string };
      if (row.owner === 'guest') at.update({ ...row, owner: 'u1' });
      at.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  assert.equal(await opening, 'guest');
  await signIn;
  other.close();
  const owners = ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => (value as { owner: string }).owner);
  assert.deepEqual(owners, ['u1'], 'a guest draft sits under a signed-in session: the owner was read outside the write');
  store.close();
});

test('each DeviceStore method of the guest flow is one transaction, and each that decides by owner reads the session inside it (law 1)', async () => {
  const store = await openIdbStore(fresh());
  const first = capture('ran');
  const second = capture('walked');
  await store.drafts.open(first);
  const methods: Array<[string, 'owner' | 'no owner', () => Promise<unknown>]> = [
    ['drafts.open', 'owner', () => store.drafts.open(second)],
    ['drafts.finish', 'no owner', () => store.drafts.finish(second.id, explained('đi'))],
    ['drafts.discard', 'owner', () => store.drafts.discard(first.id, erase(first.id))],
    ['local.put', 'owner', () => store.local.put(second.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }])],
    ['local.dictionary', 'owner', () => store.local.dictionary('ran' as WordKey)],
    ['usage.push', 'owner', () => store.usage.push(REPORT)],
    ['usage.take', 'owner', () => store.usage.take(10)],
    ['usage.queued', 'owner', () => store.usage.queued()],
    ['usage.clear', 'owner', () => store.usage.clear()],
    ['drafts.sweep', 'owner', () => store.drafts.sweep((T0 + 1) as Timestamp, [])],
    ['reads.pageMarks', 'owner', () => store.reads.pageMarks(PAGE)],
    ['reads.recall', 'owner', () => store.reads.recall(deriveKeys(second))],
    ['reads.history', 'owner', () => store.reads.history({ cursor: null, limit: 10, hidden: 'exclude' })],
    ['reads.item', 'owner', () => store.reads.item(second.id)],
    ['reads.pending', 'owner', () => store.reads.pending()],
  ];
  for (const [name, decides, run] of methods) {
    const seen: Array<{ stores: Set<string> }> = [];
    opened = seen;
    await run();
    opened = null;
    assert.equal(seen.length, 1, `${name} ran ${seen.length} transactions`);
    if (decides === 'owner') assert.ok(seen[0]!.stores.has('session'), `${name} decided by owner without reading the session in its transaction`);
  }
  store.close();
});
