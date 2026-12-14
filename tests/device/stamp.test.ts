import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Entity, GrantId, LemmaKey, LookupId, PageRef, Rev, Timestamp, UserId, WordKey } from '@meng/domain';
import { newChangeId, newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { newFactory, replicaFingerprint } from './steps.ts';

const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.UTC(2026, 10, 23) as Timestamp;
const USER = 'u-stamp' as UserId;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['ran', 'walked', 'jumped', 'swam'];
function entityAt(next: () => number, ids: LookupId[], rev: number): Entity {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const r = rev as Rev;
  switch (pick(['lookup', 'lookup', 'erased', 'word', 'dictionary', 'ignore'] as const)) {
    case 'lookup': {
      const text = pick(WORDS);
      const sentence = `The dog ${text} home.`;
      return {
        type: 'lookup', value: {
          id: pick(ids), mode: 'word', capturedAt: T0, committedAt: T0, text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' },
          page: PAGE, anchor: null, answer: null, aiError: null, receipt: null, reusedFrom: null, rev: r, hidden: next() < 0.3, lemma: text as LemmaKey,
        },
      };
    }
    case 'erased': return { type: 'lookup.erased', value: { id: pick(ids), erasedAt: T0, rev: r } };
    case 'word': return { type: 'word', value: { lemma: pick(WORDS) as LemmaKey, status: pick(['learning', 'known'] as const), rev: r } };
    case 'dictionary': return {
      type: 'dictionary', value: { wordKey: pick(WORDS) as WordKey, phonetic: null, senses: [], definitions: [], translation: `t${rev}`, sources: ['google_gtx'], fetchedAt: (T0 + rev) as Timestamp, rev: r },
    };
    case 'ignore': return { type: 'ignore', value: { scope: 'host', value: pick(['a.example', 'b.example']), subdomains: false, ignored: next() < 0.5, rev: r } };
  }
}

test('Test 4, device half: after random chains of replica.adopt and changes.settle the stored fingerprint equals the one recomputed from the rows', { timeout: 60_000 }, async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const next = random(seed);
    const factory = newFactory();
    const store = await openIdbStore(factory);
    assert.ok(await store.session.signIn(USER, 'http://127.0.0.1:1', 'g1' as GrantId));
    const ids = Array.from({ length: 5 }, (_, i) => newLookupId((T0 + i) as Timestamp));
    let rev = 0;
    for (let round = 0; round < 12; round++) {
      const batch = Array.from({ length: 1 + Math.floor(next() * 6) }, () => entityAt(next, ids, next() < 0.2 ? Math.max(1, rev - Math.floor(next() * 3)) : ++rev));
      if (next() < 0.25) {
        await store.changes.enqueue([{ id: newChangeId(T0), at: T0, kind: 'lookup.erase', lookupId: ids[0]! }]);
        const [queued] = await store.changes.next(USER, false, 1);
        if (queued !== undefined) await store.changes.settle(USER, [queued.seq], { results: [{ id: queued.change.id, status: 'applied' }], entities: batch });
      } else assert.ok(await store.replica.adopt(USER, batch));
      const { stored, recomputed } = replicaFingerprint(await dumpIdbStore(factory));
      assert.deepEqual(stored, recomputed, `seed ${seed}, round ${round}: the stored fingerprint drifted from the rows`);
    }
    store.close();
  }
});
