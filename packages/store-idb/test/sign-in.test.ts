import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DeviceSession } from '@meng/client/extension';
import type { GrantId, UserId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { fresh, rawPut, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const A = 'http://a';
const user = (id: string) => id as UserId;
const grant = (id: string) => id as GrantId;

async function holding(held: DeviceSession) {
  const factory = fresh();
  (await openIdbStore(factory)).close();
  await seedSession(factory, held);
  await rawPut(factory, 'lookups', [{ value: { entity: { type: 'lookup.erased', value: { id: 'L-old', rev: 3 } }, gen: 0 } }]);
  return { factory, store: await openIdbStore(factory) };
}

describe('session.signIn', () => {
  test('an expired session of another user refuses the sign-in and keeps the held user', HANG, async () => {
    const { store } = await holding(session('alice', { origin: A, grant: grant('g1'), expired: true }));
    assert.equal(await store.session.signIn(user('bob'), A, grant('g2')), false);
    assert.equal((await store.session.current())?.user, 'alice');
    store.close();
  });

  test('an expired session of the same user on another origin refuses the sign-in and keeps the held origin', HANG, async () => {
    const { store } = await holding(session('alice', { origin: A, grant: grant('g1'), expired: true }));
    assert.equal(await store.session.signIn(user('alice'), 'http://b', grant('g2')), false);
    assert.equal((await store.session.current())?.origin, A);
    store.close();
  });

  test('an expired session that is leaving refuses the sign-in', HANG, async () => {
    const { store } = await holding(session('alice', { origin: A, grant: grant('g1'), leaving: true, expired: true }));
    assert.equal(await store.session.signIn(user('alice'), A, grant('g2')), false);
    store.close();
  });

  test('an expired session of the same user and origin resumes: the new grant is written, the expired mark drops, and the replica stays', HANG, async () => {
    const { factory, store } = await holding(session('alice', { origin: A, grant: grant('g1'), expired: true }));
    assert.equal(await store.session.signIn(user('alice'), A, grant('g2')), true);
    const resumed = await store.session.current();
    assert.deepEqual([resumed?.grant, resumed?.expired], ['g2', false]);
    assert.equal((await dumpIdbStore(factory)).lookups?.length, 1, 'the resumed sign-in touched the replica');
    store.close();
  });

  test('a live session of the same user refuses the sign-in and keeps the held grant', HANG, async () => {
    const { store } = await holding(session('alice', { origin: A, grant: grant('g1') }));
    assert.equal(await store.session.signIn(user('alice'), A, grant('g2')), false);
    assert.equal((await store.session.current())?.grant, 'g1');
    store.close();
  });

  test('a sign-in with no session clears every replica store and the replica meta, and keeps keysVersion', HANG, async () => {
    const factory = fresh();
    (await openIdbStore(factory)).close();
    await rawPut(factory, 'words', [{ value: { entity: { type: 'word', value: { lemma: 'run', rev: 2 } }, gen: 0 } }]);
    await rawPut(factory, 'dictionary', [{ value: { entity: { type: 'dictionary', value: { wordKey: 'run', rev: 2 } }, gen: 0 } }]);
    await rawPut(factory, 'ignore', [{ value: { entity: { type: 'ignore', value: { scope: 'host', value: 'x.com', rev: 2 } }, gen: 0 } }]);
    await rawPut(factory, 'meta', [{ value: 'cursor-of-old-account', key: 'cursor' }]);
    const store = await openIdbStore(factory);
    assert.equal(await store.session.signIn(user('alice'), A, grant('g1')), true);
    const dump = await dumpIdbStore(factory);
    assert.deepEqual([dump.words?.length ?? 0, dump.dictionary?.length ?? 0, dump.ignore?.length ?? 0], [0, 0, 0], 'an old replica row survived');
    assert.deepEqual((dump.meta ?? []).map((row) => row.key), ['keysVersion'], 'meta after sign-in');
    store.close();
  });
});
