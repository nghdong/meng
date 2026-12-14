import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ChangeNotice, HistoryItem } from '@meng/client';
import type { DeviceSession, QueuedChange, StoredDraft } from '@meng/client/extension';
import type { Capture, Digest, Entity, EntityFamily, GrantId, LookupId, Rev, SyncCursor, Timestamp, UserId, VaultHead, WordKey } from '@meng/domain';
import { entityStamp, lemmaKey, moveDigest, refOf, revOf } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { capture, entry, explained, fresh, plantLocal, saved, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const U1 = 'u1' as UserId;
const G1 = 'g1' as GrantId;

async function holding(held: DeviceSession | null) {
  const factory = fresh();
  (await openIdbStore(factory)).close();
  if (held !== null) await seedSession(factory, held);
  const store = await openIdbStore(factory);
  const notices: ChangeNotice[] = [];
  store.onChange((notice) => notices.push(notice));
  return { factory, store, notices };
}
const dumpOf = async (factory: IDBFactory, name: string) => ((await dumpIdbStore(factory))[name] ?? []).map(({ value }) => value);
type LookupEntity = Extract<Entity, { type: 'lookup' | 'lookup.erased' }>;
const lookups = async (factory: IDBFactory): Promise<Array<{ entity: LookupEntity; gen: number }>> => (await dumpOf(factory, 'lookups')) as Array<{ entity: LookupEntity; gen: number }>;
const hiddenOf = (item: HistoryItem | null): boolean | null => (item?.at === 'server' ? item.hidden : null);
const drafts = async (factory: IDBFactory): Promise<StoredDraft[]> => (await dumpOf(factory, 'drafts')) as StoredDraft[];
const changes = async (factory: IDBFactory): Promise<QueuedChange[]> => (await dumpOf(factory, 'changes')) as QueuedChange[];
const local = async (factory: IDBFactory) => (await dumpOf(factory, 'local')) as Array<{ entity: Entity }>;
interface State { cursor: SyncCursor | null; highest: Rev; digests: Record<EntityFamily, Digest> }
const stateOf = async (factory: IDBFactory): Promise<State | undefined> =>
  ((await dumpIdbStore(factory)).meta ?? []).find(({ key }) => key === 'replica')?.value as State | undefined;
async function recomputed(factory: IDBFactory): Promise<Record<EntityFamily, Digest>> {
  const dump = await dumpIdbStore(factory);
  const out: Record<EntityFamily, Digest> = { lookup: 0 as Digest, word: 0 as Digest, dictionary: 0 as Digest, ignore: 0 as Digest };
  for (const name of ['lookups', 'words', 'dictionary', 'ignore']) {
    for (const { value } of dump[name] ?? []) {
      const { entity } = value as { entity: Entity };
      const ref = refOf(entity);
      out[ref.family] = moveDigest(out[ref.family], null, entityStamp(ref, revOf(entity)));
    }
  }
  return out;
}
const live = (c: Capture, rev: number): Entity => ({ type: 'lookup', value: saved(c, rev) });
const erased = (id: LookupId, rev: number): Entity => ({ type: 'lookup.erased', value: { id, rev: rev as Rev, erasedAt: 1 as Timestamp } });
const word = (lemma: string, rev: number, status: 'learning' | 'known' = 'learning'): Entity => ({ type: 'word', value: { lemma: lemmaKey(lemma), status, rev: rev as Rev } });
const dictionary = (wordKey: string, rev: number, fetchedAt: number, translation: string): Entity => ({ type: 'dictionary', value: { ...entry(wordKey, fetchedAt, translation), rev: rev as Rev } });
const ignore = (value: string, rev: number): Entity => ({ type: 'ignore', value: { scope: 'host', value, subdomains: false, ignored: true, rev: rev as Rev } });
const head = (rev: number, digests: Partial<Record<EntityFamily, Digest>>): VaultHead => ({ rev: rev as Rev, digests });
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('replica.adopt', () => {
  test('copies each family, moves each fingerprint to the value recomputed from the rows, raises highest, and records the cursor', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    assert.equal(await store.replica.adopt(U1, [live(a, 3), word('ran', 4), dictionary('ran', 5, 10, 'chạy'), ignore('mail.example', 6)], { cursor: '6' as SyncCursor }), true);
    const state = await stateOf(factory);
    assert.deepEqual(state?.digests, await recomputed(factory));
    assert.ok(Object.values(state?.digests ?? {}).every((digest) => digest !== 0), 'a family fingerprint did not move');
    assert.deepEqual([state?.cursor, state?.highest], ['6', 6]);
    assert.deepEqual(await store.replica.state(U1), { cursor: '6', highestRev: 6, owing: false });
    assert.equal(await store.replica.adopt(U1, [live(a, 9)]), true);
    assert.deepEqual((await store.replica.state(U1))?.cursor, '6', 'an adopt with no cursor moved the cursor');
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    store.close();
  });

  test('a lower or equal rev changes nothing; a higher rev overwrites', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    await store.replica.adopt(U1, [live(a, 5), word('ran', 5)]);
    const before = await stateOf(factory);
    await store.replica.adopt(U1, [{ type: 'lookup', value: { ...saved(a, 5), hidden: true } }, { type: 'lookup', value: { ...saved(a, 4), hidden: true } }, word('ran', 5, 'known'), word('ran', 3, 'known')]);
    assert.deepEqual(await stateOf(factory), before);
    assert.equal((await lookups(factory))[0]?.entity.type === 'lookup' && (await lookups(factory))[0]?.entity.value.rev, 5);
    assert.equal(hiddenOf(await store.reads.item(a.id)), false);
    await store.replica.adopt(U1, [{ type: 'lookup', value: { ...saved(a, 6), hidden: true } }, word('ran', 7, 'known')]);
    assert.equal(hiddenOf(await store.reads.item(a.id)), true);
    assert.equal(((await dumpOf(factory, 'words'))[0] as { entity: Entity }).entity.value.rev, 7);
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    assert.equal((await stateOf(factory))?.highest, 7);
    store.close();
  });

  test('a live lookup over a held tombstone keeps the tombstone at the new rev and queues one lookup.erase; a tombstone over a live lookup replaces it', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    const b = capture('walked');
    await store.replica.adopt(U1, [erased(a.id, 6), live(b, 7)]);
    await store.replica.adopt(U1, [live(a, 9), erased(b.id, 10)]);
    const rows = new Map((await lookups(factory)).map((row) => [row.entity.value.id, row.entity]));
    assert.deepEqual([rows.get(a.id)?.type, rows.get(a.id)?.value.rev], ['lookup.erased', 9]);
    assert.deepEqual([rows.get(b.id)?.type, rows.get(b.id)?.value.rev], ['lookup.erased', 10]);
    assert.equal(await store.reads.item(a.id), null, 'the erased lookup came back');
    assert.deepEqual((await changes(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [a.id]);
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    store.close();
  });

  test('a tombstone met by live lookups at two rising revs takes the last rev and keeps one lookup.erase', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    await store.replica.adopt(U1, [erased(a.id, 6)]);
    await store.replica.adopt(U1, [live(a, 9)]);
    await store.replica.adopt(U1, [live(a, 12)]);
    const [row] = await lookups(factory);
    assert.deepEqual([row?.entity.type, row?.entity.value.rev], ['lookup.erased', 12]);
    assert.deepEqual((await changes(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [a.id]);
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    store.close();
  });

  test('a lookup or tombstone deletes the draft with the same id of this account, not the draft of a guest', HANG, async () => {
    const { factory, store, notices } = await holding(session('u1'));
    const a = capture('ran');
    const b = capture('walked');
    await store.drafts.open(a);
    await store.drafts.finish(a.id, explained('chạy'));
    await store.drafts.open(b);
    await store.replica.adopt(U1, [live(a, 3), erased(b.id, 4)]);
    assert.deepEqual(await drafts(factory), []);
    await tick();
    assert.ok(notices.some((notice) => notice.pages !== 'all' && notice.pages.length > 0), 'no page notice');
    store.close();
    const guest = await holding(null);
    const c = capture('slept');
    await guest.store.drafts.open(c);
    guest.store.close();
    await seedSession(guest.factory, session('u1'));
    const reopened = await openIdbStore(guest.factory);
    await reopened.replica.adopt(U1, [live(c, 3)]);
    assert.deepEqual((await drafts(guest.factory)).map((row) => row.owner), ['guest'], 'adopt deleted a guest draft');
    reopened.close();
  });

  test('a dictionary entry deletes the local entry it replaces, keeps a local entry that replaces it, and an ignore rule deletes the local rule of the same key', HANG, async () => {
    const { factory, store, notices } = await holding(null);
    await plantLocal(factory, [{ type: 'dictionary', value: entry('ran', 10, 'chạy') }, { type: 'dictionary', value: entry('walked', 50, 'đi bộ') }]);
    await plantLocal(factory, [{ type: 'ignore', value: { scope: 'host', value: 'mail.example', subdomains: false, ignored: true } }]);
    store.close();
    await seedSession(factory, session('u1'));
    const signed = await openIdbStore(factory);
    signed.onChange((notice) => notices.push(notice));
    await signed.replica.adopt(U1, [dictionary('ran', 3, 20, 'chạy nhanh'), dictionary('walked', 4, 20, 'đi'), ignore('mail.example', 5)]);
    const left = (await local(factory)).map(({ entity }) => entity.type === 'dictionary' ? `dictionary ${entity.value.wordKey}` : entity.type);
    assert.deepEqual(left, ['dictionary walked']);
    assert.equal((await signed.local.dictionary('ran' as WordKey))?.translation, 'chạy nhanh');
    await tick();
    assert.ok(notices.some((notice) => notice.pages === 'all'), 'no all notice for a dictionary entry or an ignore rule');
    signed.close();
  });

  test('writes nothing and returns false when the session is another account, absent, or leaving', HANG, async () => {
    for (const held of [session('u2'), null, session('u1', { leaving: true })]) {
      const { factory, store } = await holding(held);
      const a = capture('ran');
      assert.equal(await store.replica.adopt(U1, [live(a, 3)], { cursor: '3' as SyncCursor }), false);
      assert.deepEqual(await lookups(factory), []);
      assert.equal(await stateOf(factory), undefined);
      assert.equal(await store.replica.state(U1), null);
      assert.equal(await store.replica.compare(U1, 0 as Rev, head(3, {}), '1'), 'stop');
      store.close();
    }
  });
});

describe('drafts.settle shares the copy rule', () => {
  test('a saved verdict over a held tombstone keeps the tombstone at the new rev and queues one lookup.erase, and the fingerprint moves', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    await store.replica.adopt(U1, [erased(a.id, 6)]);
    await store.drafts.open(a);
    await store.drafts.finish(a.id, explained('chạy'));
    await store.drafts.settle(U1, { verdicts: [{ id: a.id, status: 'saved' }], entities: [live(a, 9)] });
    const [row] = await lookups(factory);
    assert.deepEqual([row?.entity.type, row?.entity.value.rev], ['lookup.erased', 9]);
    assert.equal(await store.reads.item(a.id), null);
    assert.deepEqual((await changes(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [a.id]);
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    assert.equal((await stateOf(factory))?.highest, 9);
    store.close();
  });

  test('an equal rev never overwrites through settle', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    await store.replica.adopt(U1, [live(a, 5)]);
    await store.drafts.settle(U1, { verdicts: [], entities: [{ type: 'lookup', value: { ...saved(a, 5), hidden: true } }] });
    assert.equal(hiddenOf(await store.reads.item(a.id)), false);
    assert.deepEqual((await stateOf(factory))?.digests, await recomputed(factory));
    store.close();
  });
});

describe('replica.compare', () => {
  test('equal when every family fingerprint matches, or when the device holds a rev above the head; a family the head does not name is skipped', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    await store.replica.adopt(U1, [live(capture('ran'), 3), word('ran', 4)]);
    const digests = (await stateOf(factory))!.digests;
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, digests), '1'), 'equal');
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, { lookup: digests.lookup }), '1'), 'equal');
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(3, { lookup: 1 as Digest }), '1'), 'equal', 'a row newer than the head is not a mismatch');
    store.close();
  });
});

describe('session.expire and session.beginSignOut', () => {
  test('expire marks the session of that grant only; another grant or another account changes nothing', HANG, async () => {
    const { store } = await holding(session('u1', { grant: G1 }));
    await store.session.expire(U1, 'g2' as GrantId);
    await store.session.expire('u2' as UserId, G1);
    assert.equal((await store.session.current())?.expired, false);
    await store.session.expire(U1, G1);
    assert.deepEqual(await store.session.current(), session('u1', { grant: G1, expired: true }));
    store.close();
  });

  test('expire deletes nothing: the replica rows, the drafts and the queued erase stay as they were (law 3)', HANG, async () => {
    const { factory, store } = await holding(session('u1', { grant: G1 }));
    const a = capture('ran');
    const b = capture('walked');
    await store.replica.adopt(U1, [live(a, 3), erased(capture('slept').id, 4)]);
    await store.drafts.open(b);
    await store.drafts.discard(a.id, { id: '0190-a' as never, at: 1 as Timestamp, kind: 'lookup.erase', lookupId: a.id });
    const before = await dumpIdbStore(factory);
    await store.session.expire(U1, G1);
    const after = await dumpIdbStore(factory);
    assert.equal((await store.session.current())?.expired, true);
    for (const name of ['lookups', 'words', 'dictionary', 'ignore', 'drafts', 'changes', 'local', 'meta']) assert.deepEqual(after[name], before[name], name);
    store.close();
  });

  test('beginSignOut sets leaving and returns the account and its grant once; with no session it returns null', HANG, async () => {
    const { store } = await holding(session('u1', { grant: G1 }));
    assert.deepEqual(await store.session.beginSignOut(), { user: U1, grant: G1 });
    assert.equal((await store.session.current())?.leaving, true);
    assert.equal(await store.session.beginSignOut(), null);
    store.close();
    const bare = await holding(null);
    assert.equal(await bare.store.session.beginSignOut(), null);
    bare.store.close();
  });
});

describe('drafts.discard after the copy of flow A', () => {
  test('one id queues one erase: a discard after the copy, a second discard, and a discard of a held draft each keep the queue at one per id', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    const b = capture('walked');
    const erase = (id: LookupId) => ({ id: `0190-${id}-${Math.random()}` as never, at: 1 as Timestamp, kind: 'lookup.erase' as const, lookupId: id });
    await store.replica.adopt(U1, [live(a, 3)]);
    await store.drafts.discard(a.id, erase(a.id));
    await store.drafts.discard(a.id, erase(a.id));
    await store.drafts.open(b);
    await store.drafts.discard(b.id, erase(b.id));
    await store.drafts.discard(b.id, erase(b.id));
    assert.deepEqual((await changes(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [a.id, b.id]);
    store.close();
  });

  test('an account discarding an id whose draft left for the replica still queues the erase; a guest, or an id the replica does not hold live, queues nothing', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = capture('ran');
    const b = capture('walked');
    await store.replica.adopt(U1, [live(a, 3), erased(b.id, 4)]);
    const erase = (id: LookupId) => ({ id: `0190-${id}` as never, at: 1 as Timestamp, kind: 'lookup.erase' as const, lookupId: id });
    await store.drafts.discard(a.id, erase(a.id));
    await store.drafts.discard(b.id, erase(b.id));
    await store.drafts.discard(capture('slept').id, erase(a.id));
    assert.deepEqual((await changes(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [a.id]);
    store.close();
    const guest = await holding(null);
    await guest.store.drafts.discard(a.id, erase(a.id));
    assert.deepEqual(await changes(guest.factory), []);
    guest.store.close();
  });
});

describe('session.expire and drafts.discard, every branch', () => {
  const erase = (id: LookupId) => ({ id: `0190-${id}` as never, at: 1 as Timestamp, kind: 'lookup.erase' as const, lookupId: id });

  test('expire with no session, on a session with no grant, or on a session already expired writes nothing and sends no notice', HANG, async () => {
    const bare = await holding(null);
    await bare.store.session.expire(U1, G1);
    await tick();
    assert.deepEqual([await bare.store.session.current(), bare.notices], [null, []]);
    bare.store.close();
    const ungranted = await holding(session('u1'));
    await ungranted.store.session.expire(U1, G1);
    assert.equal((await ungranted.store.session.current())?.expired, false, 'a session with no grant was marked for a grant it never used');
    ungranted.store.close();
    const { store, notices } = await holding(session('u1', { grant: G1 }));
    await store.session.expire(U1, G1);
    await tick();
    assert.deepEqual(notices, [{ pages: 'all' }]);
    await store.session.expire(U1, G1);
    await tick();
    assert.deepEqual([(await store.session.current())?.expired, notices.length], [true, 1], 'a second expire wrote again');
    store.close();
  });

  test('a guest discarding its own draft deletes it and queues nothing', HANG, async () => {
    const { factory, store } = await holding(null);
    const a = capture('ran');
    await store.drafts.open(a);
    await store.drafts.discard(a.id, erase(a.id));
    assert.deepEqual([await drafts(factory), await changes(factory)], [[], []]);
    store.close();
  });

  test('an account discarding a draft labelled guest leaves it and queues nothing', HANG, async () => {
    const factory = fresh();
    const guest = await openIdbStore(factory);
    const a = capture('ran');
    await guest.drafts.open(a);
    guest.close();
    await seedSession(factory, session('u1', { grant: G1 }));
    const store = await openIdbStore(factory);
    await store.drafts.discard(a.id, erase(a.id));
    assert.deepEqual([(await drafts(factory)).map((row) => row.owner), await changes(factory)], [['guest'], []]);
    store.close();
  });

  test('the draft delete and the erase enqueue are one transaction: an enqueue that throws leaves the draft and an empty queue', HANG, async () => {
    const { factory, store } = await holding(session('u1', { grant: G1 }));
    const a = capture('ran');
    await store.drafts.open(a);
    const uncloneable = { ...erase(a.id), extra: () => 1 };
    await assert.rejects(store.drafts.discard(a.id, uncloneable));
    assert.deepEqual([(await drafts(factory)).map((row) => row.draft.capture.id), await changes(factory)], [[a.id], []], 'the delete committed without the enqueue');
    store.close();
  });
});
