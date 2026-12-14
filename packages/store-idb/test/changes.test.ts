import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DeviceStore, QueuedChange } from '@meng/client/extension';
import type { Change, Entity, IgnoreRule, LookupId, Rev, UserId } from '@meng/domain';
import { newChangeId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { T0, capture, entry, fresh, plantLocal, saved, seedSession, session } from './fixtures.ts';

const U1 = session('u1').user;
const HANG = { timeout: 10_000 };
async function signed(user = 'u1', extra: Parameters<typeof session>[1] = {}): Promise<{ factory: IDBFactory; store: DeviceStore }> {
  const factory = fresh();
  const store = await openIdbStore(factory);
  await seedSession(factory, session(user, extra));
  return { factory, store };
}
const hide = (id: string, hidden = true): Change => ({ id: newChangeId(T0), at: T0, kind: 'lookup.hidden', lookupId: id as LookupId, hidden });
const erase = (id: string): Change => ({ id: newChangeId(T0), at: T0, kind: 'lookup.erase', lookupId: id as LookupId });
const rule = (ignored: boolean, value = 'mail.example'): Change => ({ id: newChangeId(T0), at: T0, kind: 'ignore.rule', scope: 'host', value, subdomains: false, ignored });
const queue = async (factory: IDBFactory): Promise<QueuedChange[]> => ((await dumpIdbStore(factory)).changes ?? []).map(({ value }) => value as QueuedChange);
const localRows = async (factory: IDBFactory) => ((await dumpIdbStore(factory)).local ?? []).map(({ value }) => value as { entity: { type: string }; attempts: number });
const kinds = (rows: QueuedChange[]) => rows.map((row) => `${row.change.kind}${row.parked ? ' parked' : ''}`);

describe('changes.enqueue', () => {
  test('a guest keeps only ignore rules, as local entries, and queues nothing', HANG, async () => {
    const factory = fresh();
    const store = await openIdbStore(factory);
    assert.equal((await store.changes.enqueue([rule(true), hide('L1')])).owner, 'guest');
    assert.deepEqual(await queue(factory), []);
    assert.deepEqual((await localRows(factory)).map((row) => row.entity.type), ['ignore']);
  });

  test('an account queues every change in order and drops the local ignore rule of the same key', HANG, async () => {
    const { factory, store } = await signed();
    await plantLocal(factory, [{ type: 'ignore', value: { scope: 'host', value: 'mail.example', subdomains: false, ignored: true } }]);
    assert.equal((await store.changes.enqueue([hide('L1'), rule(false), hide('L1', false)])).owner, U1);
    assert.deepEqual(kinds(await queue(factory)), ['lookup.hidden', 'ignore.rule', 'lookup.hidden']);
    assert.deepEqual(await localRows(factory), [], 'the guest rule outlived the choice the user just made');
  });

  test('a leaving session labels the change as the guest\'s', HANG, async () => {
    const { factory, store } = await signed('u1', { leaving: true });
    assert.equal((await store.changes.enqueue([hide('L1')])).owner, 'guest');
    assert.deepEqual(await queue(factory), []);
  });
});

describe('queueErase', () => {
  test('a second erase for an id still queued adds nothing, and an erase over a parked one moves it back to the end unparked', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([erase('L1'), hide('L2')]);
    await store.changes.enqueue([erase('L1')]);
    assert.deepEqual(kinds(await queue(factory)), ['lookup.erase', 'lookup.hidden']);
    const [held] = await queue(factory);
    for (let i = 0; i < 5; i++) await store.changes.strike(held!.seq, 'internal');
    assert.deepEqual(kinds(await queue(factory)), ['lookup.erase parked', 'lookup.hidden']);
    await store.changes.enqueue([erase('L1')]);
    const after = await queue(factory);
    assert.deepEqual(kinds(after), ['lookup.hidden', 'lookup.erase'], 'a discard over a parked erase was swallowed');
    assert.equal(after[1]?.change.id, held!.change.id);
    assert.equal(after[1]?.attempts, 0);
  });

  test('finds the erase of an id among many other changes to the same lookup', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([...Array.from({ length: 30 }, (_, i) => hide('L1', i % 2 === 0)), erase('L1')]);
    await store.changes.enqueue([erase('L1')]);
    assert.equal((await queue(factory)).filter((row) => row.change.kind === 'lookup.erase').length, 1);
  });
});

describe('changes.next', () => {
  test('returns unparked changes in queue order up to the limit, only to the session user, and to a leaving one only when final', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A'), hide('B'), hide('C')]);
    const [a] = await queue(factory);
    for (let i = 0; i < 5; i++) await store.changes.strike(a!.seq, 'internal');
    assert.deepEqual((await store.changes.next(U1, false, 10)).map((row) => row.change.kind === 'lookup.hidden' && row.change.lookupId), ['B', 'C']);
    assert.equal((await store.changes.next(U1, false, 1)).length, 1);
    assert.deepEqual(await store.changes.next(U1, false, 0), []);
    assert.deepEqual(await store.changes.next('u2' as UserId, false, 10), []);
    await seedSession(factory, session('u1', { leaving: true }));
    assert.deepEqual(await store.changes.next(U1, false, 10), []);
    assert.equal((await store.changes.next(U1, true, 10)).length, 2);
  });

  test('caps a list at 500 rows (law 1)', HANG, async () => {
    const { store } = await signed();
    await store.changes.enqueue(Array.from({ length: 600 }, (_, i) => hide(`L${i}`)));
    assert.equal((await store.changes.next(U1, false, 10_000)).length, 500);
  });
});

describe('changes.settle', () => {
  test('applied and duplicate leave the queue, rejected stays parked with its code, a mismatched id is skipped, and the entities reach the replica', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A'), hide('B'), hide('C'), hide('D')]);
    const rows = await queue(factory);
    const [a, b, c, d] = rows;
    const lookup = saved(capture('ran'), 7, { hidden: true });
    await store.changes.settle(U1, rows.map((row) => row.seq), {
      results: [
        { id: a!.change.id, status: 'applied' }, { id: b!.change.id, status: 'duplicate' }, { id: c!.change.id, status: 'rejected', code: 'not_found' },
        { id: newChangeId(T0), status: 'applied' },
      ],
      entities: [{ type: 'lookup', value: lookup }],
    });
    const left = await queue(factory);
    assert.deepEqual(left.map((row) => [row.change.id, row.parked, row.error]), [[c!.change.id, true, 'not_found'], [d!.change.id, false, null]]);
    assert.equal((await store.reads.item(lookup.id))?.at, 'server');
  });

  test('does nothing when the session is another account', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A')]);
    const rows = await queue(factory);
    await seedSession(factory, session('u2'));
    await store.changes.settle(U1, rows.map((row) => row.seq), { results: [{ id: rows[0]!.change.id, status: 'applied' }], entities: [] });
    assert.equal((await queue(factory)).length, 1);
  });
});

describe('changes.strike, parked, unpark and drop', () => {
  test('the fifth strike parks a change with its code, a parked change takes no more strikes, and nothing happens with no session', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A')]);
    const [a] = await queue(factory);
    for (let i = 0; i < 4; i++) await store.changes.strike(a!.seq, 'internal');
    assert.deepEqual((await queue(factory)).map((row) => [row.attempts, row.parked]), [[4, false]]);
    assert.deepEqual(await store.changes.parked(), []);
    await store.changes.strike(a!.seq, 'invalid_request');
    await store.changes.strike(a!.seq, 'internal');
    assert.deepEqual((await store.changes.parked()).map((row) => [row.attempts, row.error]), [[5, 'invalid_request']]);
  });

  test('unpark moves a parked change to the end with no strikes, and drop deletes only a parked change', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A'), hide('B')]);
    const [a, b] = await queue(factory);
    await store.changes.unpark(a!.seq);
    await store.changes.drop(b!.seq);
    assert.equal((await queue(factory)).length, 2, 'unpark or drop touched a change that was not parked');
    for (let i = 0; i < 5; i++) await store.changes.strike(a!.seq, 'internal');
    await store.changes.unpark(a!.seq);
    const moved = await queue(factory);
    assert.deepEqual(moved.map((row) => [row.change.id, row.parked, row.attempts]), [[b!.change.id, false, 0], [a!.change.id, false, 0]]);
    const again = moved[1]!;
    for (let i = 0; i < 5; i++) await store.changes.strike(again.seq, 'internal');
    await store.changes.drop(again.seq);
    assert.deepEqual((await queue(factory)).map((row) => row.change.id), [b!.change.id]);
  });

  test('with no session, strike, parked, unpark and drop do nothing', HANG, async () => {
    const { factory, store } = await signed();
    await store.changes.enqueue([hide('A')]);
    const [a] = await queue(factory);
    for (let i = 0; i < 5; i++) await store.changes.strike(a!.seq, 'internal');
    const db = await new Promise<IDBDatabase>((resolve) => { const r = factory.open('meng'); r.onsuccess = () => resolve(r.result); });
    await new Promise<void>((resolve) => { const tx = db.transaction(['session'], 'readwrite'); tx.objectStore('session').clear(); tx.oncomplete = () => resolve(); });
    db.close();
    assert.deepEqual(await store.changes.parked(), []);
    await store.changes.unpark(a!.seq);
    await store.changes.drop(a!.seq);
    assert.deepEqual((await queue(factory)).map((row) => [row.parked, row.attempts]), [[true, 5]]);
  });
});

describe('local.unsent and local.strike', () => {
  test('returns local entries with fewer than five strikes, only to the account holding the device, up to the limit', HANG, async () => {
    const factory = fresh();
    const store = await openIdbStore(factory);
    const ignore = { type: 'ignore', value: { scope: 'host', value: 'mail.example', subdomains: false, ignored: true } } as const;
    await plantLocal(factory, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }, ignore]);
    assert.deepEqual(await store.local.unsent(U1, 10), [], 'a guest device returned local entries to an account');
    await seedSession(factory, session('u1'));
    assert.equal((await store.local.unsent(U1, 10)).length, 2);
    assert.equal((await store.local.unsent(U1, 1)).length, 1);
    assert.deepEqual(await store.local.unsent(U1, 0), []);
    assert.deepEqual(await store.local.unsent('u2' as UserId, 10), []);
    for (let i = 0; i < 5; i++) await store.local.strike(ignore);
    assert.deepEqual((await store.local.unsent(U1, 10)).map((one) => one.type), ['dictionary']);
    assert.equal((await store.reads.pageMarks({ kind: 'web', url: 'https://mail.example/inbox', title: '' })).ignoredBy.length, 1, 'a struck rule stopped working on the device');
    await seedSession(factory, session('u1', { leaving: true }));
    assert.deepEqual(await store.local.unsent(U1, 10), []);
  });
});

describe('a local entry against what the account holds', () => {
  test('an account rule that comes back at the rev the replica already has still removes the guest rule of the same key', HANG, async () => {
    const { factory, store } = await signed();
    const account: IgnoreRule = { scope: 'host', value: 'mail.example', subdomains: false, ignored: false, rev: 4 as Rev };
    assert.ok(await store.replica.adopt(U1, [{ type: 'ignore', value: account }]));
    await plantLocal(factory, [{ type: 'ignore', value: { scope: 'host', value: 'mail.example', subdomains: false, ignored: true } }]);
    assert.ok(await store.replica.adopt(U1, [{ type: 'ignore', value: account }]));
    assert.deepEqual(await localRows(factory), []);
  });

  test('a dictionary entry that comes back older than the local one keeps it, and one the local entry cannot replace drops it', HANG, async () => {
    const { factory, store } = await signed();
    const server: Entity = { type: 'dictionary', value: { ...entry('ran', 100, 'chạy'), rev: 3 as Rev } };
    assert.ok(await store.replica.adopt(U1, [server]));
    const c = capture('ran');
    await store.drafts.open(c);
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 200, 'chạy (mới)') }]);
    assert.ok(await store.replica.adopt(U1, [server]));
    assert.equal((await localRows(factory)).length, 1, 'a newer local entry was dropped for an older server entry');
    assert.ok(await store.replica.adopt(U1, [{ type: 'dictionary', value: { ...entry('ran', 300, 'chạy (mới)'), rev: 9 as Rev } }]));
    assert.deepEqual(await localRows(factory), []);
  });
});
