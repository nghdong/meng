import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ChangeNotice } from '@meng/client';
import type { DeviceSession, DeviceStore, StoredDraft } from '@meng/client/extension';
import type { Capture, Entity, LookupId, Rev, UserId } from '@meng/domain';
import { deriveKeys, lemmaKey } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { capture, explained, fresh, rawPut, saved, seedSession, session } from './fixtures.ts';

const HANG = { timeout: 10_000 };
const U1 = 'u1' as UserId;

async function holding(held: DeviceSession | null) {
  const factory = fresh();
  (await openIdbStore(factory)).close();
  if (held !== null) await seedSession(factory, held);
  const store = await openIdbStore(factory);
  const notices: ChangeNotice[] = [];
  store.onChange((notice) => notices.push(notice));
  return { factory, store, notices };
}
async function ready(store: DeviceStore, text: string): Promise<Capture> {
  const c = capture(text);
  await store.drafts.open(c);
  await store.drafts.finish(c.id, explained(`nghĩa ${text}`));
  return c;
}
const rows = async (factory: IDBFactory): Promise<Map<string, StoredDraft>> =>
  new Map(((await dumpIdbStore(factory)).drafts ?? []).map(({ key, value }) => [String(key), value as StoredDraft]));
const idsOf = (drafts: StoredDraft[]): LookupId[] => drafts.map((row) => row.draft.capture.id);
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const lookupOf = (c: Capture, rev: number): Entity => ({ type: 'lookup', value: saved(c, rev) });

describe('drafts.ready', () => {
  test('returns the ready drafts of the signed-in account in id order, and not its open or rejected drafts nor a guest draft', HANG, async () => {
    const { factory, store } = await holding(null);
    const guest = await ready(store, 'swam');
    await seedSession(factory, session('u1'));
    const a = await ready(store, 'ran');
    const open = capture('sang');
    await store.drafts.open(open);
    const b = await ready(store, 'walked');
    const parked = await ready(store, 'slept');
    for (let n = 0; n < 5; n++) await store.drafts.strike(parked.id, 'internal');
    assert.deepEqual(idsOf(await store.drafts.ready(U1, false, 50)), [a.id, b.id]);
    assert.equal((await rows(factory)).get(guest.id)?.owner, 'guest');
    store.close();
  });

  test('returns nothing for another account, with no session, or with a limit under 1, and at most limit rows', HANG, async () => {
    const { store } = await holding(session('u1'));
    const a = await ready(store, 'ran');
    await ready(store, 'walked');
    assert.deepEqual(await store.drafts.ready('u2' as UserId, false, 50), []);
    assert.deepEqual(await store.drafts.ready(U1, false, 0), []);
    assert.deepEqual(idsOf(await store.drafts.ready(U1, false, 1)), [a.id]);
    store.close();
    const bare = await holding(null);
    await ready(bare.store, 'ran');
    assert.deepEqual(await bare.store.drafts.ready(U1, false, 50), []);
    bare.store.close();
  });

  test('a leaving session returns its drafts only to the final push of the sign-out', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const a = await ready(store, 'ran');
    store.close();
    await seedSession(factory, session('u1', { leaving: true }));
    const leaving = await openIdbStore(factory);
    assert.deepEqual(await leaving.drafts.ready(U1, false, 50), []);
    assert.deepEqual(idsOf(await leaving.drafts.ready(U1, true, 50)), [a.id]);
    leaving.close();
  });

  test('never returns more than BATCH.page drafts', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const made = Array.from({ length: 501 }, (_, n) => capture(`w${n}`));
    await rawPut(factory, 'drafts', made.map((c) => ({ value: { draft: { capture: c, result: explained('x') }, owner: U1, status: 'ready', error: null, attempts: 0, keys: deriveKeys(c) } })));
    assert.equal((await store.drafts.ready(U1, false, 10_000)).length, 500);
    store.close();
  });
});

describe('drafts.settle', () => {
  test('saved and replayed drop the draft and copy the lookups; rejected parks it with its code; in_progress keeps it', HANG, async () => {
    const { factory, store, notices } = await holding(session('u1'));
    const s = await ready(store, 'ran');
    const r = await ready(store, 'walked');
    const x = await ready(store, 'slept');
    const p = await ready(store, 'jumped');
    const old = capture('walked');
    await tick();
    notices.length = 0;
    await store.drafts.settle(U1, {
      verdicts: [{ id: s.id, status: 'saved' }, { id: r.id, status: 'replayed', by: old.id }, { id: x.id, status: 'rejected', code: 'vault_full' }, { id: p.id, status: 'in_progress' }],
      entities: [lookupOf(s, 4), { type: 'word', value: { lemma: lemmaKey('run'), status: 'learning', rev: 3 as Rev } }, lookupOf(old, 2)],
    });
    const left = await rows(factory);
    assert.deepEqual([...left.keys()].sort(), [x.id, p.id].sort());
    assert.deepEqual([left.get(x.id)?.status, left.get(x.id)?.error], ['rejected', 'vault_full']);
    assert.deepEqual([left.get(p.id)?.status, left.get(p.id)?.error, left.get(p.id)?.attempts], ['ready', null, 0]);
    assert.equal((await store.reads.item(s.id))?.at, 'server');
    assert.equal((await store.reads.item(old.id))?.at, 'server');
    assert.deepEqual(((await dumpIdbStore(factory)).words ?? []).map(({ key }) => key), ['run']);
    await tick();
    assert.deepEqual(notices.map((notice) => notice.pages), [[deriveKeys(s).pageKey]]);
    store.close();
  });

  test('a lookup for a draft that left the device while the request ran is not copied, and the rest of the result still is', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const gone = capture('ran');
    const kept = await ready(store, 'walked');
    await store.drafts.settle(U1, {
      verdicts: [{ id: gone.id, status: 'saved' }, { id: kept.id, status: 'saved' }],
      entities: [lookupOf(gone, 2), lookupOf(kept, 3), { type: 'word', value: { lemma: lemmaKey('run'), status: 'learning', rev: 1 as Rev } }],
    });
    assert.equal(await store.reads.item(gone.id), null);
    assert.equal((await store.reads.item(kept.id))?.at, 'server');
    assert.equal(((await dumpIdbStore(factory)).words ?? []).length, 1);
    store.close();
  });

  test('a result for another account changes nothing', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const c = await ready(store, 'ran');
    await store.drafts.settle('u2' as UserId, { verdicts: [{ id: c.id, status: 'saved' }], entities: [lookupOf(c, 2)] });
    assert.equal((await rows(factory)).get(c.id)?.status, 'ready');
    assert.equal(((await dumpIdbStore(factory)).lookups ?? []).length, 0);
    store.close();
  });

  test('a copy never replaces a row with a higher or equal rev, and a tombstone replaces a lower one', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const c = await ready(store, 'ran');
    const d = await ready(store, 'walked');
    await store.drafts.settle(U1, { verdicts: [{ id: c.id, status: 'saved' }, { id: d.id, status: 'saved' }], entities: [lookupOf(c, 5), lookupOf(d, 5)] });
    const newer = { ...saved(c, 4), answer: null };
    await store.drafts.settle(U1, { verdicts: [], entities: [{ type: 'lookup', value: newer }, { type: 'lookup.erased', value: { id: d.id, rev: 6 as Rev, erasedAt: c.capturedAt } }] });
    assert.notEqual((await store.reads.item(c.id))?.answer, null, 'a lower rev replaced the row');
    await store.drafts.settle(U1, { verdicts: [], entities: [{ type: 'lookup', value: { ...saved(c, 5), answer: null } }] });
    assert.notEqual((await store.reads.item(c.id))?.answer, null, 'an equal rev replaced the row');
    assert.equal(await store.reads.item(d.id), null, 'the tombstone did not replace the lookup');
    const types = ((await dumpIdbStore(factory)).lookups ?? []).map(({ value }) => (value as { entity: Entity }).entity.type).sort();
    assert.deepEqual(types, ['lookup', 'lookup.erased']);
    store.close();
  });
});

describe('drafts.strike', () => {
  test('counts each failed send and parks the draft as rejected with the code of the fifth', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const c = await ready(store, 'ran');
    for (let n = 1; n <= 4; n++) {
      await store.drafts.strike(c.id, 'internal');
      const row = (await rows(factory)).get(c.id);
      assert.deepEqual([row?.status, row?.attempts, row?.error], ['ready', n, null]);
    }
    await store.drafts.strike(c.id, 'too_large');
    const row = (await rows(factory)).get(c.id);
    assert.deepEqual([row?.status, row?.attempts, row?.error], ['rejected', 5, 'too_large']);
    await store.drafts.strike(c.id, 'internal');
    assert.equal((await rows(factory)).get(c.id)?.attempts, 5, 'a rejected draft took a strike');
    store.close();
  });

  test('an open draft, a guest draft and a draft of another account take no strike', HANG, async () => {
    const { factory, store } = await holding(null);
    const guest = await ready(store, 'swam');
    await store.drafts.strike(guest.id, 'internal');
    await seedSession(factory, session('u1'));
    const open = capture('ran');
    await store.drafts.open(open);
    await store.drafts.strike(open.id, 'internal');
    await store.drafts.strike(guest.id, 'internal');
    const left = await rows(factory);
    assert.deepEqual([left.get(guest.id)?.attempts, left.get(open.id)?.attempts], [0, 0]);
    store.close();
    await seedSession(factory, session('u2'));
    const other = await openIdbStore(factory);
    const mine = (await rows(factory)).get(open.id);
    assert.equal(mine?.owner, 'u1');
    await other.drafts.finish(open.id, explained('chạy'));
    await other.drafts.strike(open.id, 'internal');
    assert.equal((await rows(factory)).get(open.id)?.attempts, 0);
    other.close();
  });
});

describe('drafts.resend', () => {
  test('puts a rejected draft back to ready with no strikes and no error, and leaves a ready draft and a draft of another account alone', HANG, async () => {
    const { factory, store } = await holding(session('u1'));
    const c = await ready(store, 'ran');
    const d = await ready(store, 'walked');
    await store.drafts.strike(d.id, 'internal');
    for (let n = 0; n < 5; n++) await store.drafts.strike(c.id, 'internal');
    await store.drafts.resend(c.id);
    await store.drafts.resend(d.id);
    const left = await rows(factory);
    assert.deepEqual([left.get(c.id)?.status, left.get(c.id)?.attempts, left.get(c.id)?.error], ['ready', 0, null]);
    assert.deepEqual([left.get(d.id)?.status, left.get(d.id)?.attempts], ['ready', 1]);
    for (let n = 0; n < 5; n++) await store.drafts.strike(c.id, 'internal');
    store.close();
    await seedSession(factory, session('u2'));
    const other = await openIdbStore(factory);
    await other.drafts.resend(c.id);
    assert.equal((await rows(factory)).get(c.id)?.status, 'rejected');
    other.close();
  });
});
