import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import type { MengLibrary } from '@meng/client';
import { exportFile, importFile } from '@meng/client';
import { createWebMeng } from '@meng/client/web';
import type { Answer, Capture, DictionaryEntry, Entity, GrantId, ImportEntity, LookupId, PageRef, Rev, Timestamp, UserId } from '@meng/domain';
import { LIMITS, lemmaKey, newLookupId, toImportEntity, wordKey } from '@meng/domain';
import { openIdbStore, seedReplica } from '@meng/store-idb';
import type { Lane } from '../../apps/server/test/kit.ts';
import { PEER, lookupOf, openLane, putEntities as putFacts, signIn } from '../../apps/server/test/kit.ts';
import { putEntities, vaultEntities } from '../reads/seed.ts';

interface Account { lane: Lane; user: UserId; web: MengLibrary; bodies: number[] }
async function account(subject = 'tester'): Promise<Account> {
  const lane = openLane();
  const { access, user } = await signIn(lane, subject);
  const bodies: number[] = [];
  const web = createWebMeng({
    baseUrl: 'https://meng.test',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('authorization', `Bearer ${access}`);
      if (new URL(request.url).pathname === '/v1/vault/import') bodies.push((await request.clone().arrayBuffer()).byteLength);
      return lane.app.fetch(request, PEER);
    },
  });
  return { lane, user: user as UserId, web, bodies };
}
function realVault(shape: Parameters<typeof vaultEntities>[0]): Entity[] {
  const entities = vaultEntities(shape);
  const words = new Set(entities.flatMap((entity) => (entity.type === 'word' ? [entity.value.lemma] : [])));
  let rev = Math.max(...entities.map((entity) => entity.value.rev));
  const missing = new Set(entities.flatMap((entity) => (entity.type === 'lookup' && entity.value.lemma !== null && !words.has(entity.value.lemma) ? [entity.value.lemma] : [])));
  return [...entities, ...[...missing].map((lemma): Entity => ({ type: 'word', value: { lemma, status: 'learning', rev: ++rev as Rev } }))];
}
function contentOf({ lane, user }: Account): string[] {
  return lane.store.read.changedSince(user, 0 as Rev, 1_000_000).entities.flatMap((entity) => {
    const line = toImportEntity(entity);
    return line === null ? [] : [JSON.stringify(line)];
  }).sort();
}
async function linesOf(file: Blob): Promise<{ header: Record<string, unknown>; entities: ImportEntity[] }> {
  const [first, ...rest] = (await file.text()).split('\n').filter((line) => line !== '');
  return { header: JSON.parse(first as string) as Record<string, unknown>, entities: rest.map((line) => JSON.parse(line) as ImportEntity) };
}
const idOf = (entity: ImportEntity): string | null => (entity.type === 'lookup' ? entity.value.id : null);
/** `BATCH` of `@meng/wire`, which tests/ does not depend on. */
const BATCH = { page: 500, bodyBytes: 1_048_576 } as const;
const HEADER = `${JSON.stringify({ format: 1, exportedAt: 1, complete: true })}\n`;
const linesFor = (entities: unknown[]): string => entities.map((entity) => `${JSON.stringify(entity)}\n`).join('');
const blobOf = (entities: ImportEntity[]): Blob => new Blob([HEADER, linesFor(entities)]);

const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((Date.UTC(2026, 10, 1) + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: null, capturedAt: Date.UTC(2026, 10, 1) as Timestamp,
  };
}

describe('Test 22: export and import a file', () => {
  test('a server export imported into an empty server gives back the same entities, except rev and committedAt', async () => {
    const from = await account();
    putEntities(from.lane.store, from.user, realVault({ lookups: 1_300, lemmas: 300, big: 20 }));
    const file = await exportFile(from.web);
    const { header, entities } = await linesOf(file);
    assert.equal(header.complete, true);
    assert.equal(header.format, 1);
    assert.equal(entities.length, contentOf(from).length, 'one line per live entity, across three pages of lookups');
    assert.equal(new Set(entities.map((entity) => JSON.stringify(entity))).size, entities.length);

    const to = await account('someone-else');
    const result = await importFile(to.web, file);
    assert.equal(result.rejected, 0);
    assert.equal(result.sent, entities.length);
    assert.deepEqual(contentOf(to), contentOf(from));
  });

  test('half a file and then the whole file give the same vault as one import of the whole file', async () => {
    const from = await account();
    putEntities(from.lane.store, from.user, realVault({ lookups: 600, lemmas: 120, big: 5 }));
    const file = await exportFile(from.web);
    const { entities } = await linesOf(file);
    const half = await account('half');
    await importFile(half.web, blobOf(entities.slice(0, Math.floor(entities.length / 2))));
    await importFile(half.web, file);
    const once = await account('once');
    await importFile(once.web, file);
    assert.deepEqual(contentOf(half), contentOf(once));
    assert.deepEqual(contentOf(once), contentOf(from));
  });

  test('an entity edited between two pages of a server export still has exactly one line', async () => {
    const from = await account();
    const lookups = Array.from({ length: BATCH.page + 50 }, (_, i) => lookupOf(`w${i}`, { meaning: `m${i}` }));
    putFacts(from.lane.store, from.user, lookups);
    const first = await from.web.exportPage(null);
    assert.equal(first.entities.length, BATCH.page);
    const inFirst = lookups[10]?.id as LookupId;
    const inSecond = lookups[BATCH.page + 10]?.id as LookupId;
    const { results } = await from.web.change([{ kind: 'lookup.hidden', lookupId: inFirst, hidden: true }, { kind: 'lookup.hidden', lookupId: inSecond, hidden: true }]);
    assert.deepEqual(results.map((result) => result.status), ['applied', 'applied']);
    const pages = [first];
    for (let next = first.next; next !== null; next = pages.at(-1)?.next ?? null) pages.push(await from.web.exportPage(next));
    const ids = pages.flatMap((page) => page.entities.map(idOf)).filter((id) => id === inFirst || id === inSecond);
    assert.deepEqual(ids.sort(), [inFirst, inSecond].sort());
  });

  test('a file of 200 long passages goes in batches under 1 MiB, and all 200 land', async () => {
    const to = await account();
    const long = (n: number, size: number): string => `${n} `.padEnd(size, 'Đoạn văn dài. ');
    const passages: ImportEntity[] = Array.from({ length: 200 }, (_, n) => {
      const at = (Date.UTC(2026, 9, 1) + n) as Timestamp;
      const text = long(n, LIMITS.text);
      return {
        type: 'lookup',
        value: {
          id: newLookupId(at), mode: 'passage', capturedAt: at, text, context: { sentence: text.slice(0, LIMITS.sentence), paragraph: text.slice(0, LIMITS.paragraph), before: '', after: '' },
          page: PAGE, anchor: null, answer: { kind: 'passage', contract: 'passage@1', translation: long(n, 4_000), sections: [] }, aiError: null, receipt: null, reusedFrom: null,
          lemma: null, hidden: false,
        },
      };
    });
    const file = blobOf(passages);
    assert.ok(file.size > BATCH.bodyBytes, `the file is ${file.size} bytes, more than one body`);
    const result = await importFile(to.web, file);
    assert.deepEqual(result, { sent: 200, added: 200, rejected: 0 });
    assert.ok(to.bodies.length > 1 && to.bodies.every((bytes) => bytes <= BATCH.bodyBytes), `bodies ${to.bodies.join(', ')}`);
    assert.equal(contentOf(to).length, 200);
  });

  test('a rate_limited page or batch waits for retryAt and is sent again, not the whole file', async () => {
    const limited = () => ({ code: 'rate_limited', message: 'too many requests in the write bucket', retryAt: Date.now() + 30 });
    const word = (n: number): ImportEntity => ({ type: 'word', value: { lemma: lemmaKey(`w${n}`), status: 'known' } });
    let refusals = 0;
    const pages = [{ entities: [word(1)], next: 'a', complete: true }, { entities: [word(2)], next: null, complete: true }];
    const asked: Array<string | null> = [];
    const file = await exportFile({
      exportPage: async (cursor) => {
        asked.push(cursor);
        if (cursor === 'a' && refusals++ === 0) throw limited();
        return pages[cursor === null ? 0 : 1] as (typeof pages)[number];
      },
    });
    assert.deepEqual(asked, [null, 'a', 'a']);
    assert.equal((await linesOf(file)).entities.length, 2);

    const batches: number[] = [];
    let refused = false;
    const result = await importFile({
      importEntities: async (entities) => {
        if (batches.length === 1 && !refused) {
          refused = true;
          throw limited();
        }
        batches.push(entities.length);
        return { added: entities.length, rejected: [], entities: [] };
      },
    }, blobOf(Array.from({ length: 450 }, (_, n) => word(n))));
    assert.deepEqual(batches, [200, 200, 50]);
    assert.deepEqual(result, { sent: 450, added: 450, rejected: 0 });
  });

  test('a malformed file throws invalid_request, naming the line', async () => {
    const to = await account();
    await assert.rejects(importFile(to.web, new Blob(['not a header\n'])), { code: 'invalid_request', message: /line 1/ });
    await assert.rejects(importFile(to.web, new Blob([HEADER, '{"type":"word","value":7}\n'])),
      { code: 'invalid_request', message: /line 2/ });
  });
});

describe('Test 22: export from the device', () => {
  async function signedInDevice() {
    const factory = new IDBFactory();
    const store = await openIdbStore(factory);
    const user = 'u-device' as UserId;
    assert.equal(await store.session.signIn(user, 'http://127.0.0.1:1', 'grant-1' as GrantId), true);
    return { factory, store, user, library: { exportPage: (cursor: string | null) => store.reads.exportPage(cursor, BATCH.page) } };
  }
  const saved = (text: string): Extract<Entity, { type: 'lookup' }> => ({ type: 'lookup', value: { ...lookupOf(text, { meaning: text }), rev: (++made) as Rev } });

  test('the file holds the replica, the drafts as entities with the parsed answer and an empty lemma, and the local entries; complete is false until a pull ends', async () => {
    const { factory, store, user, library } = await signedInDevice();
    const kept = saved('kept');
    await seedReplica([kept, { type: 'lookup.erased', value: { id: newLookupId(1 as Timestamp), rev: (++made) as Rev, erasedAt: 1 as Timestamp } }], factory);
    const draft = capture('ran');
    await store.drafts.open(draft);
    const answer: Answer = { kind: 'word', contract: 'word@1', meaning: 'chạy', lemma: lemmaKey('run'), sections: [] };
    await store.drafts.finish(draft.id, { kind: 'reused', from: kept.value.id, answer });
    const entry: Omit<DictionaryEntry, 'rev'> = {
      wordKey: wordKey('ran'), sources: ['google_gtx'], translation: 'chạy', phonetic: null, senses: [], definitions: [], fetchedAt: Date.UTC(2026, 10, 1) as Timestamp,
    };
    await store.local.put(draft.id, [{ type: 'dictionary', value: entry }, { type: 'ignore', value: { scope: 'host', value: 'mail.example', subdomains: false, ignored: true } }]);

    const before = await linesOf(await exportFile(library));
    assert.equal(before.header.complete, false, 'the replica has not been pulled in full');
    const lookups = before.entities.filter((entity) => entity.type === 'lookup');
    assert.deepEqual(lookups.map(idOf).sort(), [kept.value.id, draft.id].sort(), 'the tombstone has no line');
    const asDraft = lookups.find((entity) => idOf(entity) === draft.id);
    assert.ok(asDraft?.type === 'lookup');
    assert.deepEqual(asDraft.value.answer, answer);
    assert.equal(asDraft.value.lemma, null);
    assert.ok(before.entities.some((entity) => entity.type === 'dictionary' && entity.value.wordKey === entry.wordKey));
    assert.ok(before.entities.some((entity) => entity.type === 'ignore' && entity.value.value === 'mail.example'));

    const state = await store.replica.state(user);
    assert.equal(await store.replica.compare(user, state?.highestRev ?? (0 as Rev), { rev: 0 as Rev, digests: {} }, 'test'), 'equal');
    assert.equal((await linesOf(await exportFile(library))).header.complete, true, 'a pull reached the end');
    store.close();
  });

  test('a draft the server saves between two pages of the export has exactly one line', async () => {
    const { factory, store, user } = await signedInDevice();
    const replica = Array.from({ length: BATCH.page + 20 }, (_, i) => saved(`r${i}`));
    await seedReplica(replica, factory);
    const draft = capture('walked');
    await store.drafts.open(draft);
    await store.drafts.finish(draft.id, { kind: 'none', aiError: null });
    const first = await store.reads.exportPage(null, BATCH.page);
    assert.ok(first.entities.some((entity) => idOf(entity) === draft.id), 'the draft id sorts inside the first page');
    const savedDraft: Entity = { type: 'lookup', value: { ...lookupOf('walked'), id: draft.id, rev: (++made) as Rev } };
    await store.drafts.settle(user, { verdicts: [{ id: draft.id, status: 'saved' }], entities: [savedDraft] });
    const pages = [first];
    for (let next = first.next; next !== null; next = pages.at(-1)?.next ?? null) pages.push(await store.reads.exportPage(next, BATCH.page));
    assert.equal(pages.flatMap((page) => page.entities).filter((entity) => idOf(entity) === draft.id).length, 1);
    assert.equal(pages.flatMap((page) => page.entities).filter((entity) => entity.type === 'lookup').length, replica.length + 1);
    store.close();
  });

  test('a guest device exports its drafts and local entries, and the file is complete', async () => {
    const store = await openIdbStore(new IDBFactory());
    const draft = capture('ran');
    await store.drafts.open(draft);
    await store.drafts.finish(draft.id, { kind: 'none', aiError: 'provider_unavailable' });
    const { header, entities } = await linesOf(await exportFile({ exportPage: (cursor) => store.reads.exportPage(cursor, BATCH.page) }));
    assert.equal(header.complete, true);
    assert.deepEqual(entities.map(idOf), [draft.id]);
    store.close();
  });
});

describe('Test 20: an erased lookup is not in the export', () => {
  test('erase a saved lookup, then export: the file has no line for it', async () => {
    const from = await account();
    const [gone, stays] = [lookupOf('gone', { meaning: 'đi' }), lookupOf('stays', { meaning: 'ở' })];
    putFacts(from.lane.store, from.user, [gone, stays]);
    assert.deepEqual((await from.web.change([{ kind: 'lookup.erase', lookupId: gone.id }])).results.map((result) => result.status), ['applied']);
    const ids = (await linesOf(await exportFile(from.web))).entities.map(idOf);
    assert.ok(!ids.includes(gone.id) && ids.includes(stays.id), ids.join(', '));
  });
});

describe('Test 10: an export and import round trip keeps what this build does not know', () => {
  test('an unknown Entity.type is skipped, and unknown Open values come back unchanged', async () => {
    const to = await account();
    const base = lookupOf('ran', { meaning: 'chạy' });
    const { rev, committedAt, ...value } = base;
    const lookup: ImportEntity = {
      type: 'lookup', value: { ...value, aiError: 'a_future_error', receipt: { payer: 'a_future_payer', provider: 'a_future_provider', model: 'm', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: null } },
    };
    const word: ImportEntity = { type: 'word', value: { lemma: lemmaKey('run'), status: 'a_future_status' } };
    const entry: ImportEntity = {
      type: 'dictionary', value: { wordKey: wordKey('ran'), sources: ['a_future_source'], translation: 'chạy', phonetic: null, senses: [], definitions: [], fetchedAt: 1 as Timestamp },
    };
    const unknown = JSON.stringify({ type: 'a_future_entity', value: { anything: true } });
    const file = new Blob([HEADER, linesFor([word]), `${unknown}\n`, linesFor([lookup, entry])]);
    assert.deepEqual(await importFile(to.web, file), { sent: 3, added: 3, rejected: 0 });

    const back = (await linesOf(await exportFile(to.web))).entities;
    assert.ok(!back.some((entity) => (entity.type as string) === 'a_future_entity'));
    assert.deepEqual(back.find((entity) => entity.type === 'lookup'), lookup);
    assert.deepEqual(back.find((entity) => entity.type === 'word' && entity.value.lemma === 'run'), word);
    assert.deepEqual(back.find((entity) => entity.type === 'dictionary'), entry);
  });
});
