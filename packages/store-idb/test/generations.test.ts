import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DeviceSession, QueuedChange } from '@meng/client/extension';
import type { Capture, Digest, Entity, EntityFamily, EntityRef, LookupId, Rev, Timestamp, UserId, VaultHead } from '@meng/domain';
import { lemmaKey } from '@meng/domain';
import { dumpIdbStore, openIdbStore, skewReplicaDigest } from '@meng/store-idb';
import { capture, entry, fresh, saved, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const U1 = 'u1' as UserId;
const V = '1.0.0';

async function holding(held: DeviceSession | null = session('u1')) {
  const factory = fresh();
  (await openIdbStore(factory)).close();
  if (held !== null) await seedSession(factory, held);
  return { factory, store: await openIdbStore(factory) };
}
interface Row { entity: Entity; gen: number; parked?: boolean; strikes?: number; requeued?: boolean; error?: string | null }
interface State { gen: number; highest: number; digests: Record<EntityFamily, Digest>; last: string | null; diverged: string | null; cursor: unknown }
const rows = async (factory: IDBFactory, name = 'lookups'): Promise<Row[]> => ((await dumpIdbStore(factory))[name] ?? []).map(({ value }) => value as Row);
const stateOf = async (factory: IDBFactory): Promise<State> => ((await dumpIdbStore(factory)).meta ?? []).find(({ key }) => key === 'replica')?.value as State;
const queued = async (factory: IDBFactory): Promise<QueuedChange[]> => ((await dumpIdbStore(factory)).changes ?? []).map(({ value }) => value as QueuedChange);
const live = (c: Capture, rev: number, hidden = false): Entity => ({ type: 'lookup', value: { ...saved(c, rev), hidden } });
const erased = (id: LookupId, rev: number): Entity => ({ type: 'lookup.erased', value: { id, rev: rev as Rev, erasedAt: 1 as Timestamp } });
const word = (lemma: string, rev: number, status: 'learning' | 'known'): Entity => ({ type: 'word', value: { lemma: lemmaKey(lemma), status, rev: rev as Rev } });
const dictionary = (wordKey: string, rev: number, translation: string): Entity => ({ type: 'dictionary', value: { ...entry(wordKey, 10, translation), rev: rev as Rev } });
const ignore = (value: string, rev: number, ignored: boolean): Entity => ({ type: 'ignore', value: { scope: 'host', value, subdomains: false, ignored, rev: rev as Rev } });
const head = (rev: number, digests: Partial<Record<EntityFamily, Digest>>): VaultHead => ({ rev: rev as Rev, digests });
const ref = (c: Capture): EntityRef => ({ family: 'lookup', id: c.id });
const other = (digest: Digest): Digest => ((digest + 1) % 2 ** 48) as Digest;

async function oldGeneration(entities: Entity[]) {
  const held = await holding();
  await held.store.replica.adopt(U1, entities);
  assert.equal(await held.store.replica.compare(U1, 999 as Rev, head(1, {}), V), 'again');
  return held;
}

describe('replica.compare', () => {
  test('a head below the rev the device confirmed opens a new generation: cursor to the start, nothing confirmed, nothing deleted, and the old rows owed', HANG, async () => {
    const { factory, store } = await holding();
    const a = capture('ran');
    await store.replica.adopt(U1, [live(a, 5)], { cursor: '5' as never });
    const digests = (await stateOf(factory)).digests;
    assert.equal(await store.replica.compare(U1, 5 as Rev, head(3, digests), V), 'again');
    const state = await stateOf(factory);
    assert.deepEqual([state.gen, state.highest, state.cursor, state.digests.lookup], [1, 0, null, 0]);
    assert.deepEqual((await rows(factory)).map((row) => [row.entity.value.rev, row.gen]), [[5, 0]]);
    assert.deepEqual(await store.replica.state(U1), { cursor: null, highestRev: 0, owing: true });
    await store.replica.adopt(U1, [live(a, 5)]);
    assert.deepEqual(await store.replica.state(U1), { cursor: null, highestRev: 5, owing: false }, 'a row the pull confirmed is still owed');
    store.close();
  });

  test('offer comes first while a row of an old generation is still owed, even when the head went back again', HANG, async () => {
    const { store } = await oldGeneration([live(capture('ran'), 3)]);
    assert.equal(await store.replica.compare(U1, 9 as Rev, head(1, {}), V), 'offer');
    store.close();
  });

  test('two mismatches in a row stop the fingerprint check under this client version; a match between resets the count; the rev check still runs', HANG, async () => {
    const { factory, store } = await holding();
    const a = capture('ran');
    await store.replica.adopt(U1, [live(a, 3)]);
    const real = (await stateOf(factory)).digests;
    const wrong = head(3, { ...real, lookup: other(real.lookup) });
    assert.equal(await store.replica.compare(U1, 0 as Rev, wrong, V), 'again');
    assert.equal((await stateOf(factory)).last, 'mismatch');
    const b = capture('walked');
    await store.replica.adopt(U1, [live(a, 3), live(b, 4)]);
    const now = (await stateOf(factory)).digests;
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, now), V), 'equal');
    assert.deepEqual([(await stateOf(factory)).last, (await stateOf(factory)).diverged], ['match', null], 'a match did not reset the count');
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, { lookup: other(now.lookup) }), V), 'again', 'one mismatch after a match stopped the check');
    await store.replica.adopt(U1, [live(a, 3), live(b, 4)]);
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, { lookup: 5 as Digest }), V), 'equal');
    assert.deepEqual([(await stateOf(factory)).diverged, (await store.reads.pending()).replica], [V, 'diverged']);
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, { lookup: 6 as Digest }), V), 'equal', 'a diverged device compared again');
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(4, { lookup: 6 as Digest }), '1.0.1'), 'again', 'a new client version did not compare again');
    assert.equal((await stateOf(factory)).diverged, V);
    store.close();
    const diverged = await holding();
    const slept = capture('slept');
    await diverged.store.replica.adopt(U1, [live(slept, 8)]);
    assert.equal(await diverged.store.replica.compare(U1, 0 as Rev, head(8, { lookup: 1 as Digest }), V), 'again');
    await diverged.store.replica.adopt(U1, [live(slept, 8)]);
    assert.equal(await diverged.store.replica.compare(U1, 0 as Rev, head(8, { lookup: 1 as Digest }), V), 'equal');
    await diverged.store.replica.adopt(U1, [live(capture('jumped'), 9)]);
    assert.equal(await diverged.store.replica.compare(U1, 9 as Rev, head(2, {}), V), 'again', 'the rev check stopped with the fingerprint check');
    diverged.store.close();
  });

  test('a device row above the head is equal without a fingerprint; a family the device does not know is skipped', HANG, async () => {
    const { factory, store } = await holding();
    await store.replica.adopt(U1, [live(capture('ran'), 3)]);
    const real = (await stateOf(factory)).digests;
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(2, { lookup: other(real.lookup) }), V), 'equal');
    const unknown = { ...real, review: 99 as Digest } as Partial<Record<EntityFamily, Digest>>;
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(3, unknown), V), 'equal');
    store.close();
  });

  test('stop when the session is another account or leaving, and nothing changes', HANG, async () => {
    for (const held of [session('u2'), session('u1', { leaving: true }), null]) {
      const { factory, store } = await holding(held);
      assert.equal(await store.replica.compare(U1, 9 as Rev, head(1, {}), V), 'stop');
      assert.equal(await stateOf(factory), undefined);
      assert.equal(await store.replica.unconfirmed(U1, 10), null);
      store.close();
    }
  });
});

describe('the copy rule on an old generation', () => {
  test('a row of an old generation is overwritten even by a lower or equal rev, and only current rows count in the fingerprint', HANG, async () => {
    const { factory, store } = await oldGeneration([live(capture('ran'), 5, true), word('ran', 6, 'known')]);
    const [held] = await rows(factory);
    await store.replica.adopt(U1, [{ ...held!.entity, value: { ...(held!.entity.value as object), rev: 4, hidden: false } } as Entity, word('ran', 6, 'learning')]);
    const [lookup] = await rows(factory);
    const [kept] = await rows(factory, 'words');
    assert.deepEqual([lookup?.gen, lookup?.entity.value.rev, lookup?.entity.type === 'lookup' && lookup.entity.value.hidden], [1, 4, false], 'the backup row did not win');
    assert.deepEqual([kept?.gen, kept?.entity.type === 'word' && kept.entity.value.status], [1, 'learning']);
    const state = await stateOf(factory);
    assert.equal(state.highest, 6);
    assert.equal((await queued(factory)).length, 0, 'taking the server row queued a change');
    store.close();
  });

  test('the reply to the device\'s own lookup passes over an owed word; a pull of that same write passes over it too, while a pull of another rev and the answer to its return take it', HANG, async () => {
    const status = async (factory: IDBFactory) => (await rows(factory, 'words')).map((row) => [row.entity.type === 'word' && row.entity.value.status, row.gen]);
    const ran: EntityRef = { family: 'word', lemma: lemmaKey('ran') };
    const one = await oldGeneration([word('ran', 6, 'known')]);
    assert.ok(await one.store.replica.adopt(U1, [word('ran', 9, 'learning')], 'lookup'));
    assert.deepEqual(await status(one.factory), [['known', 0]], 'the lookup reply replaced the owed word');
    await one.store.replica.adopt(U1, [word('ran', 9, 'learning')], { cursor: '9' as never });
    assert.deepEqual(await status(one.factory), [['known', 0]], 'the pull of the write the lookup reply carried replaced the owed word');
    assert.equal((await one.store.replica.state(U1))?.owing, true);
    assert.deepEqual((await one.store.replica.unconfirmed(U1, 10))?.map((row) => row.ref), [ran]);
    await one.store.replica.confirm(U1, [ran], { added: 0, entities: [word('ran', 9, 'learning')], rejected: [] });
    assert.deepEqual(await status(one.factory), [['learning', 1]], 'the answer to the return did not take the word the server kept');
    one.store.close();
    const two = await oldGeneration([word('ran', 6, 'known')]);
    await two.store.drafts.settle(U1, { verdicts: [], entities: [word('ran', 9, 'learning')] });
    assert.deepEqual(await status(two.factory), [['known', 0]], 'the draft push reply replaced the owed word');
    await two.store.replica.adopt(U1, [word('ran', 10, 'learning')], { cursor: '10' as never });
    assert.deepEqual(await status(two.factory), [['learning', 1]], 'a pull of a later write did not replace the owed word');
    two.store.close();
    const three = await oldGeneration([word('ran', 6, 'known')]);
    await three.store.replica.adopt(U1, [word('ran', 9, 'learning')], { cursor: '9' as never });
    assert.deepEqual(await status(three.factory), [['learning', 1]], 'a pull passed over an owed word no lookup reply had carried');
    three.store.close();
  });

  test('the write a lookup reply passed over in one generation is taken by a pull of a later generation', HANG, async () => {
    const ran: EntityRef = { family: 'word', lemma: lemmaKey('ran') };
    const { factory, store } = await oldGeneration([word('ran', 6, 'known')]);
    assert.ok(await store.replica.adopt(U1, [word('ran', 9, 'learning')], 'lookup'));
    for (let i = 0; i < 5; i++) await store.replica.strike(U1, ran, 'internal');
    assert.equal((await store.replica.state(U1))?.owing, false, 'precondition: the owed word is parked');
    assert.equal(await store.replica.compare(U1, 999 as Rev, head(1, {}), V), 'again');
    assert.equal((await stateOf(factory)).gen, 2);
    await store.replica.retry(U1);
    assert.equal((await store.replica.state(U1))?.owing, true, 'precondition: retry made the word owed again');
    await store.replica.adopt(U1, [word('ran', 9, 'learning')], { cursor: '9' as never });
    assert.deepEqual((await rows(factory, 'words')).map((row) => [row.entity.type === 'word' && row.entity.value.status, row.gen]), [['learning', 2]],
      'a pull passed over an owed word because of a lookup reply from an earlier generation');
    store.close();
  });

  test('a dictionary entry and an ignore rule rewritten on the server after the generation opened replace the rows the device owed, which are then not offered', HANG, async () => {
    const { factory, store } = await oldGeneration([dictionary('ran', 3, 'chạy'), ignore('mail.example', 4, true)]);
    await store.replica.adopt(U1, [dictionary('ran', 20, 'chạy bộ'), ignore('mail.example', 21, false)]);
    const [entry] = await rows(factory, 'dictionary');
    const [rule] = await rows(factory, 'ignore');
    assert.deepEqual([entry?.gen, entry?.entity.type === 'dictionary' && entry.entity.value.translation], [1, 'chạy bộ']);
    assert.deepEqual([rule?.gen, rule?.entity.type === 'ignore' && rule.entity.value.ignored], [1, false]);
    assert.deepEqual(await store.replica.unconfirmed(U1, 10), [], 'a row the server rewrote is offered back over it');
    assert.equal((await store.replica.state(U1))?.owing, false);
    store.close();
  });
});

describe('the return of unconfirmed rows', () => {
  test('unconfirmed returns owed rows up to the limit, words before lookups, skips parked ones, and re-queues the erase of a tombstone once', HANG, async () => {
    const a = capture('ran');
    const b = capture('walked');
    const gone = capture('slept');
    const { factory, store } = await oldGeneration([live(a, 3), live(b, 4), erased(gone.id, 5), word('ran', 6, 'known'), ignore('mail.example', 7, true)]);
    const first = await store.replica.unconfirmed(U1, 2);
    assert.deepEqual(first?.map((row) => row.ref.family), ['word', 'ignore']);
    assert.equal(first?.[0]?.entity.type === 'word' && first[0].entity.value.status, 'known');
    assert.deepEqual((await store.replica.unconfirmed(U1, 10))?.map((row) => row.ref.family), ['word', 'ignore'], 'a lookup was offered while a word was owed');
    assert.deepEqual(await queued(factory), [], 'a tombstone was handled while a word was owed');
    await store.replica.confirm(U1, [{ family: 'word', lemma: lemmaKey('ran') }], { added: 0, rejected: [{ index: 0, code: 'vault_full' }], entities: [] });
    const lookups = await store.replica.unconfirmed(U1, 3);
    assert.deepEqual(lookups?.map((row) => row.ref), [{ family: 'ignore', scope: 'host', value: 'mail.example' }, ref(a), ref(b)], 'a parked word held the lookups back');
    assert.deepEqual(await queued(factory), [], 'a tombstone past the limit was handled');
    assert.equal((await store.replica.unconfirmed(U1, 10))?.length, 3);
    assert.deepEqual((await queued(factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [gone.id]);
    await store.replica.unconfirmed(U1, 10);
    assert.equal((await queued(factory)).length, 1, 'the erase was queued twice');
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(1, {}), V), 'offer');
    assert.deepEqual(await store.replica.unconfirmed(U1, 0), []);
    store.close();
  });

  test('confirm copies what the server holds, parks a row it refused with a code, strikes a row it neither refused nor returned, and keeps an owed row it was not offered', HANG, async () => {
    const a = capture('ran');
    const b = capture('walked');
    const c = capture('slept');
    const { factory, store } = await oldGeneration([live(a, 3), live(b, 4), live(c, 5), word('ran', 6, 'known')]);
    await store.replica.confirm(U1, [ref(a), ref(b), ref(c)], {
      added: 1, rejected: [{ index: 1, code: 'vault_full' }], entities: [live(a, 20), word('ran', 21, 'learning')],
    });
    const byId = new Map((await rows(factory)).map((row) => [row.entity.type === 'lookup' ? row.entity.value.id : '', row]));
    assert.deepEqual([byId.get(a.id)?.gen, byId.get(a.id)?.entity.value.rev], [1, 20]);
    assert.deepEqual([byId.get(b.id)?.parked, byId.get(b.id)?.error, byId.get(b.id)?.gen], [true, 'vault_full', 0]);
    assert.deepEqual([byId.get(c.id)?.strikes, byId.get(c.id)?.parked], [1, undefined]);
    const [kept] = await rows(factory, 'words');
    assert.deepEqual([kept?.gen, kept?.entity.type === 'word' && kept.entity.value.status], [0, 'known'], 'a word the server made up replaced the one only the device holds');
    assert.equal((await store.reads.pending()).unreturned, 1);
    assert.deepEqual((await store.replica.unconfirmed(U1, 10))?.map((row) => row.ref.family), ['word'], 'the struck lookup was offered while the word was owed');
    store.close();
  });

  test('strike parks a row on the fifth failure; a row of the current generation is not struck; retry offers parked rows again', HANG, async () => {
    const a = capture('ran');
    const { factory, store } = await oldGeneration([live(a, 3)]);
    for (let i = 0; i < 4; i++) await store.replica.strike(U1, ref(a), 'internal');
    assert.deepEqual([(await rows(factory))[0]?.strikes, (await rows(factory))[0]?.parked], [4, undefined]);
    await store.replica.strike(U1, ref(a), 'internal');
    assert.deepEqual([(await rows(factory))[0]?.strikes, (await rows(factory))[0]?.parked, (await rows(factory))[0]?.error], [5, true, 'internal']);
    await store.replica.strike(U1, ref(a), 'internal');
    assert.equal((await rows(factory))[0]?.strikes, 5, 'a parked row was struck again');
    assert.deepEqual(await store.replica.unconfirmed(U1, 10), []);
    assert.equal(await store.replica.compare(U1, 0 as Rev, head(1, {}), V), 'equal', 'a parked row blocked the compare');
    assert.deepEqual([(await store.reads.pending()).unreturned, (await rows(factory)).length], [1, 1]);
    await store.replica.retry(U1);
    assert.deepEqual([(await rows(factory))[0]?.strikes, (await rows(factory))[0]?.parked], [0, false]);
    assert.equal((await store.replica.unconfirmed(U1, 10))?.length, 1);
    await store.replica.adopt(U1, [live(a, 9)]);
    await store.replica.strike(U1, ref(a), 'internal');
    assert.equal((await rows(factory))[0]?.strikes, undefined, 'a confirmed row was struck');
    store.close();
  });
});

describe('skewReplicaDigest', () => {
  test('moves the stored lookup digest by the given amount only in the given generation, and returns that generation', HANG, async () => {
    const { factory, store } = await holding();
    assert.equal(await skewReplicaDigest(1, null, factory), null);
    await store.replica.adopt(U1, [live(capture('ran'), 3)]);
    const before = (await stateOf(factory)).digests.lookup;
    assert.equal(await skewReplicaDigest(1, 5, factory), null);
    assert.equal(await skewReplicaDigest(1, 0, factory), 0);
    assert.equal((await stateOf(factory)).digests.lookup, other(before));
    await skewReplicaDigest(-1, null, factory);
    assert.equal((await stateOf(factory)).digests.lookup, before);
    store.close();
  });
});
