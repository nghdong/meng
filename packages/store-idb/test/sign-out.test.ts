import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DeviceSession, DeviceStore } from '@meng/client/extension';
import type { Change, GrantId, LookupId, UsageReport, UserId } from '@meng/domain';
import { newChangeId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { T0, capture, entry, explained, fresh, rawPut, saved, seedLookup, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const A = 'http://127.0.0.1:1';
const X = 'x' as UserId;
const G1 = 'g1' as GrantId;
const REPORT: UsageReport = { provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 } };
const hide = (id: string): Change => ({ id: newChangeId(T0), at: T0, kind: 'lookup.hidden', lookupId: id as LookupId, hidden: true });
type Dump = Awaited<ReturnType<typeof dumpIdbStore>>;
const owners = (dump: Dump): string[] => (dump.drafts ?? []).map((row) => (row.value as { owner: string }).owner).sort();
const count = (dump: Dump, name: string): number => dump[name]?.length ?? 0;

async function device(options: { drafts: number; changes: number; leaving: boolean; held?: Partial<DeviceSession> }) {
  const factory = fresh();
  (await openIdbStore(factory)).close();
  await seedSession(factory, session('x', { origin: A, grant: G1, ...options.held }));
  const kept = capture('ran');
  await seedLookup(factory, saved(kept, 4));
  await rawPut(factory, 'meta', [{ value: 'cursor-of-x', key: 'cursor' }]);
  const store = await openIdbStore(factory);
  for (let n = 0; n < options.drafts; n++) {
    const made = capture(`own${n}`);
    await store.drafts.open(made);
    if (n > 0) await store.drafts.finish(made.id, explained(`own${n}`));
  }
  if (options.changes > 0) await store.changes.enqueue(Array.from({ length: options.changes }, (_, n) => hide(`L-missing-${n}`)));
  await store.local.put(kept.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
  let late: LookupId | null = null;
  if (options.leaving) {
    assert.deepEqual(await store.session.beginSignOut(), { user: X, grant: G1 });
    const guest = capture('late');
    assert.equal(await store.drafts.open(guest), 'guest', 'a lookup started after sign-out began is the guest\'s');
    await store.usage.push(REPORT);
    late = guest.id;
  }
  return { factory, store, late };
}
const after = async (factory: ReturnType<typeof fresh>, store: DeviceStore): Promise<Dump> => {
  store.close();
  return dumpIdbStore(factory);
};

describe('session.endSignOut', () => {
  test('stops with counts when the account still has drafts and the call gives no choice: leaving drops, the late guest draft returns to the account and is counted, nothing is deleted', HANG, async () => {
    const { factory, store } = await device({ drafts: 2, changes: 1, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, null), { done: false, drafts: 3, changes: 1 });
    const held = await store.session.current();
    assert.deepEqual([held?.user, held?.leaving, held?.expired], [X, false, false]);
    const dump = await after(factory, store);
    assert.deepEqual(owners(dump), [X, X, X], 'the draft made while leaving did not return to the account');
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'usage')], [1, 1, 1, 0]);
  });

  test('an open draft alone is enough to stop', HANG, async () => {
    const { factory, store } = await device({ drafts: 1, changes: 0, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, null), { done: false, drafts: 2, changes: 0 });
    assert.equal(count(await after(factory, store), 'lookups'), 1);
  });

  test('a queued change alone is enough to stop', HANG, async () => {
    const { factory, store } = await device({ drafts: 0, changes: 2, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, null), { done: false, drafts: 1, changes: 2 });
    assert.equal((await store.session.current())?.leaving, false);
    assert.equal(count(await after(factory, store), 'changes'), 2);
  });

  test('keep turns the account drafts into guest drafts, keeps local entries, and drops the change queue, the replica, its meta and the session', HANG, async () => {
    const { factory, store, late } = await device({ drafts: 2, changes: 1, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, 'keep'), { done: true });
    assert.equal(await store.session.current(), null);
    const dump = await after(factory, store);
    assert.deepEqual(owners(dump), ['guest', 'guest', 'guest']);
    assert.ok((dump.drafts ?? []).some((row) => row.key === late));
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'usage'), count(dump, 'session')], [0, 0, 1, 1, 0]);
    assert.deepEqual((dump.meta ?? []).map((row) => row.key), ['keysVersion']);
  });

  test('discard deletes the account drafts and the local entries, and keeps the guest draft made while leaving', HANG, async () => {
    const { factory, store, late } = await device({ drafts: 2, changes: 1, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, 'discard'), { done: true });
    const dump = await after(factory, store);
    assert.deepEqual((dump.drafts ?? []).map((row) => [row.key, (row.value as { owner: string }).owner]), [[late, 'guest']]);
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'usage'), count(dump, 'session')], [0, 0, 0, 1, 0]);
    assert.deepEqual((dump.meta ?? []).map((row) => row.key), ['keysVersion']);
  });

  test('with nothing pending and no choice it acts as discard: local entries go with the replica', HANG, async () => {
    const { factory, store } = await device({ drafts: 0, changes: 0, leaving: true });
    assert.deepEqual(await store.session.endSignOut(X, null), { done: true });
    const dump = await after(factory, store);
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'local'), count(dump, 'session')], [0, 0, 0]);
  });

  test('a session that is not leaving is never deleted: it returns the counts and writes nothing, whatever the choice', HANG, async () => {
    for (const leftover of [null, 'keep', 'discard'] as const) {
      const { factory, store } = await device({ drafts: 1, changes: 1, leaving: false });
      assert.deepEqual(await store.session.endSignOut(X, leftover), { done: false, drafts: 1, changes: 1 });
      const dump = await after(factory, store);
      assert.deepEqual([count(dump, 'session'), count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local')], [1, 1, 1, 1], `${leftover} touched a session that is not leaving`);
      assert.deepEqual(owners(dump), [X]);
    }
  });

  test('another account or no session: done, and nothing changes', HANG, async () => {
    const { factory, store } = await device({ drafts: 1, changes: 1, leaving: true });
    assert.deepEqual(await store.session.endSignOut('y' as UserId, 'discard'), { done: true });
    const dump = await after(factory, store);
    assert.deepEqual([count(dump, 'session'), count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'drafts')], [1, 1, 1, 1, 2]);
    const bare = fresh();
    const empty = await openIdbStore(bare);
    assert.deepEqual(await empty.session.endSignOut(X, 'discard'), { done: true });
    empty.close();
  });
});

describe('session.recover', () => {
  const held = (user = 'x', origin = A, grant = 'g1') => ({ user: user as UserId, origin, grant: grant as GrantId });

  test('no session and no secret: nothing to do', HANG, async () => {
    const store = await openIdbStore(fresh());
    assert.deepEqual(await store.session.recover(null), { dropSecret: false });
    assert.equal(await store.session.current(), null);
    store.close();
  });

  test('no session with a secret: the client drops the secret, and nothing is written', HANG, async () => {
    const factory = fresh();
    (await openIdbStore(factory)).close();
    await seedLookup(factory, saved(capture('ran'), 4));
    const store = await openIdbStore(factory);
    assert.deepEqual(await store.session.recover(held()), { dropSecret: true });
    const dump = await after(factory, store);
    assert.deepEqual([count(dump, 'session'), count(dump, 'lookups')], [0, 1]);
  });

  test('a session that is not leaving with its own secret: nothing changes', HANG, async () => {
    const { factory, store } = await device({ drafts: 1, changes: 0, leaving: false });
    assert.deepEqual(await store.session.recover(held()), { dropSecret: false });
    assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: G1 }));
    assert.deepEqual(owners(await after(factory, store)), [X]);
  });

  test('a secret of the same account and origin under another grant: the session takes that grant', HANG, async () => {
    const { store } = await device({ drafts: 0, changes: 0, leaving: false });
    assert.deepEqual(await store.session.recover(held('x', `${A}/`, 'g2')), { dropSecret: false });
    assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: 'g2' as GrantId }));
    store.close();
  });

  test('a cut sign-out with its own secret: leaving drops and the late guest draft returns to the account; the device stays signed in', HANG, async () => {
    const { factory, store, late } = await device({ drafts: 1, changes: 1, leaving: true });
    assert.deepEqual(await store.session.recover(held()), { dropSecret: false });
    assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: G1 }));
    const dump = await after(factory, store);
    assert.ok((dump.drafts ?? []).some((row) => row.key === late && (row.value as { owner: string }).owner === X));
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'usage')], [1, 1, 1, 0]);
  });

  test('a session with no secret: expired, and nothing is deleted or dropped', HANG, async () => {
    const { factory, store } = await device({ drafts: 1, changes: 1, leaving: false });
    assert.deepEqual(await store.session.recover(null), { dropSecret: false });
    assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: G1, expired: true }));
    const dump = await after(factory, store);
    assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'drafts')], [1, 1, 1, 1]);
  });

  test('a secret of another account, or of the same account on another origin: expired, the secret is dropped, and nothing is deleted', HANG, async () => {
    for (const other of [held('y'), held('x', 'http://b')]) {
      const { factory, store } = await device({ drafts: 1, changes: 1, leaving: false });
      assert.deepEqual(await store.session.recover(other), { dropSecret: true });
      assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: G1, expired: true }));
      const dump = await after(factory, store);
      assert.deepEqual([count(dump, 'lookups'), count(dump, 'changes'), count(dump, 'local'), count(dump, 'drafts')], [1, 1, 1, 1]);
    }
  });

  test('a cut sign-out with another account\'s secret: leaving drops, the late draft returns, the session expires, and the secret is dropped', HANG, async () => {
    const { factory, store, late } = await device({ drafts: 0, changes: 0, leaving: true });
    assert.deepEqual(await store.session.recover(held('y')), { dropSecret: true });
    assert.deepEqual(await store.session.current(), session('x', { origin: A, grant: G1, expired: true }));
    const dump = await after(factory, store);
    assert.ok((dump.drafts ?? []).some((row) => row.key === late && (row.value as { owner: string }).owner === X));
    assert.equal(count(dump, 'lookups'), 1);
  });

  test('an expired session with its own secret stays expired', HANG, async () => {
    const { store } = await device({ drafts: 0, changes: 0, leaving: false, held: { expired: true } });
    assert.deepEqual(await store.session.recover(held()), { dropSecret: false });
    assert.equal((await store.session.current())?.expired, true);
    store.close();
  });
});
