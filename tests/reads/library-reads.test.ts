import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import type {
  Answer, DictionaryEntry, Entity, GrantId, IgnoreRule, LemmaKey, LibraryReads, Lookup, LookupQuery, Page, PageRef, Rev, Timestamp, Word, WordKey, WordQuery, WordStatus,
} from '@meng/domain';
import { WORD_STATUSES, lemmaKey, newLookupId } from '@meng/domain';
import { openIdbStore, seedReplica } from '@meng/store-idb';
import { openSqliteStore } from '@meng/store-sqlite';
import { putEntities, testerOf, vaultEntities } from './seed.ts';

interface Both { sqlite: LibraryReads; idb: LibraryReads; close: () => void }
async function both(entities: Entity[]): Promise<Both> {
  const dir = mkdtempSync(join(tmpdir(), 'meng-reads-'));
  const server = openSqliteStore(join(dir, 'vault.sqlite'));
  const user = testerOf(server);
  putEntities(server, user, entities);
  const factory = new IDBFactory();
  const device = await openIdbStore(factory);
  assert.equal(await device.session.signIn(user, 'http://127.0.0.1:1', 'grant-1' as GrantId), true);
  await seedReplica(entities, factory);
  return { sqlite: server.read.library(user), idb: device.reads, close: () => { device.close(); server.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const T = Date.UTC(2026, 0, 1);
const PAGE_A: PageRef = { kind: 'web', url: 'https://ví-dụ.vn/bài?utm_source=feed&a=1', title: 'Bài' };
const PAGE_B: PageRef = { kind: 'web', url: 'https://example.com/b', title: 'B' };
const PDF: PageRef = { kind: 'pdf', fingerprint: 'fp1', url: null, title: 'Sách', pageIndex: 3 };
const wordAnswer = (meaning: string): Answer => ({ kind: 'word', contract: 'word@1', meaning, lemma: null, sections: [] });

/** One lemma outside the BMP and one in FF00–FFFF: there, code point order differs from IndexedDB key order. */
function matrixEntities(): Entity[] {
  const entities: Entity[] = [];
  let rev = 0;
  let clock = 0;
  const nextRev = () => ++rev as Rev;
  const look = (text: string, options: { lemma?: string; sentence?: string; page?: PageRef; at?: number; hidden?: boolean; answer?: Answer | null; passage?: boolean }): Lookup => {
    const at = (T + clock++ * 1000) as Timestamp;
    const sentence = options.sentence ?? `Câu có ${text}.`;
    const base = {
      id: newLookupId(at), capturedAt: (options.at ?? at) as Timestamp, committedAt: at, text, context: { sentence, paragraph: sentence, before: '', after: '' },
      page: options.page ?? PAGE_B, anchor: { exact: text, prefix: '', suffix: '' }, answer: options.answer === undefined ? wordAnswer(`nghĩa ${text}`) : options.answer,
      aiError: null, receipt: null, reusedFrom: null, rev: nextRev(), hidden: options.hidden ?? false,
    };
    const lookup: Lookup = options.passage === true ? { ...base, mode: 'passage', lemma: null } : { ...base, mode: 'word', lemma: lemmaKey(options.lemma ?? text) };
    entities.push({ type: 'lookup', value: lookup });
    return lookup;
  };
  const erase = (lookup: Lookup) => entities.push({ type: 'lookup.erased', value: { id: lookup.id, rev: nextRev(), erasedAt: (T + clock++ * 1000) as Timestamp } });
  const word = (lemma: string, status: WordStatus) => entities.push({ type: 'word', value: { lemma: lemmaKey(lemma), rev: nextRev(), status } satisfies Word });

  look('Chạy', { lemma: 'chạy', sentence: 'Tôi Chạy về nhà.', page: PAGE_A, at: 100, answer: wordAnswer('đi nhanh bằng chân') });
  look('chạy', { sentence: 'Tôi Chạy về nhà.', at: 300, answer: null });
  look('chạy', { sentence: 'Câu-Riêng có chạy.', page: PDF, at: 200, answer: { kind: 'unparsed', contract: 'word@1', raw: 'x' } });
  look('chạy', { sentence: 'Ẩn đi chạy.', at: 999, hidden: true, answer: wordAnswer('nghĩa ẩn') });
  word('chạy', 'known');
  look('RUN', { lemma: 'run', sentence: 'They RUN fast.', at: 300, answer: wordAnswer('chạy (EN)') });
  look('ran', { lemma: 'run', sentence: 'He ran.', page: PAGE_A, at: 50 });
  look('running', { lemma: 'run', sentence: 'Nghĩa-test running.', at: 60, answer: wordAnswer('Nghĩa-ĐặcBiệt') });
  erase(look('run', { at: 5000 }));
  look('Đi', { lemma: 'đi', sentence: 'Đi học.', page: PDF, at: 300, answer: wordAnswer('go') });
  word('đi', 'skipped');
  look('ẩn', { sentence: 'Một.', hidden: true });
  look('ẩn', { sentence: 'Hai.', hidden: true, page: PAGE_A });
  word('ẩn', 'learning');
  for (let i = 0; i <= 50; i++) look(`form${i}`, { lemma: 'many', sentence: `Câu số ${i}.`, at: 400 + i, page: i % 2 === 0 ? PAGE_A : PAGE_B });
  look('formh', { lemma: 'many', sentence: 'Ẩn dạng.', hidden: true });
  look('𝐚', { at: 300 });
  look('ａ', { at: 300, answer: null });
  word('mồcôi', 'known');
  erase(look('gone', {}));
  look('The quick brown fox jumps. Over the dog.', { passage: true, page: PAGE_A, answer: { kind: 'passage', contract: 'passage@1', translation: 'bản dịch Duy-Nhất', sections: [] } });
  look('Một đoạn đã ẩn. Hai câu.', { passage: true, page: PDF, hidden: true, answer: { kind: 'passage', contract: 'passage@1', translation: 'khác', sections: [] } });
  look('Đoạn không có câu trả lời. Thật.', { passage: true, answer: null });
  for (const form of ['chạy', 'ran', 'form50', 'formh', 'form3']) {
    entities.push({ type: 'dictionary', value: {
      wordKey: form as WordKey, rev: nextRev(), sources: ['google_gtx'], translation: `dịch ${form}`, phonetic: null, senses: [], definitions: [], fetchedAt: T as Timestamp,
    } satisfies DictionaryEntry });
  }
  const rules: Array<Omit<IgnoreRule, 'rev'>> = [
    { scope: 'host', value: 'example.com', subdomains: true, ignored: true }, { scope: 'page', value: 'https://ví-dụ.vn/bài', subdomains: false, ignored: false },
    { scope: 'page', value: '\u{1D41A}', subdomains: false, ignored: true }, { scope: 'host', value: 'ａ.com', subdomains: false, ignored: false },
    { scope: 'page', value: 'pdf:fp1', subdomains: false, ignored: true },
  ];
  for (const rule of rules) entities.push({ type: 'ignore', value: { ...rule, rev: nextRev() } });
  return entities;
}

async function walk<Q extends { cursor: string | null; limit: number }, T>(stores: Both, read: (reads: LibraryReads, query: Q) => Promise<Page<T>>, query: Q, label: string): Promise<T[]> {
  const walked: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; ; page++) {
    const from: Q = { ...query, cursor, limit: 2 };
    const server = await read(stores.sqlite, from);
    assert.deepEqual(await read(stores.idb, from), server, `${label}, page ${page}`);
    assert.ok(server.items.length <= 2);
    walked.push(...server.items);
    if (server.next === null) break;
    cursor = server.next;
  }
  const whole = await read(stores.sqlite, { ...query, cursor: null, limit: 500 });
  assert.deepEqual(await read(stores.idb, { ...query, cursor: null, limit: 500 }), whole, `${label}, one page`);
  assert.deepEqual(walked, whole.items, `${label}: the walk at limit 2 gives the rows of one page`);
  return whole.items;
}
const words = (reads: LibraryReads, query: WordQuery) => reads.words(query);
const lookups = (reads: LibraryReads, query: LookupQuery) => reads.lookups(query);
const lemmasOf = (items: Array<{ word: Word }>) => items.map((item) => item.word.lemma);

describe('Test 21: LibraryReads on store-sqlite and store-idb', () => {
  let stores: Both;
  before(async () => { stores = await both(matrixEntities()); });
  after(() => stores.close());

  test('words: every sort, every status subset and every search give the same pages on both stores', async () => {
    const subsets: Array<WordStatus[] | undefined> = [undefined, [], ...WORD_STATUSES.map((status) => [status]),
      ['learning', 'known'], ['learning', 'skipped'], ['known', 'skipped'], [...WORD_STATUSES]];
    const searches = [undefined, 'CHẠY', 'RAN', 'FORM5', 'Đ', 'zzz', 'đặcbiệt', ''];
    for (const sort of ['alpha', 'recent', 'most_looked'] as const) {
      for (const statuses of subsets) {
        for (const search of searches) {
          const query: WordQuery = { sort, cursor: null, limit: 2, ...(statuses === undefined ? {} : { statuses }), ...(search === undefined ? {} : { search }) };
          await walk(stores, words, query, JSON.stringify(query));
        }
      }
    }
  });

  test('words: the order, the counts and the fallback word follow views.ts', async () => {
    const all = await walk(stores, words, { sort: 'alpha', cursor: null, limit: 2 }, 'alpha');
    assert.deepEqual(lemmasOf(all), ['chạy', 'many', 'run', 'đi', 'ａ', '𝐚'], 'code point order; ẩn has only hidden lookups, mồcôi and gone none');
    assert.deepEqual(lemmasOf(await walk(stores, words, { sort: 'recent', cursor: null, limit: 2 }, 'recent')), ['many', 'chạy', 'run', 'đi', 'ａ', '𝐚']);
    assert.deepEqual(lemmasOf(await walk(stores, words, { sort: 'most_looked', cursor: null, limit: 2 }, 'most')), ['many', 'run', 'chạy', 'đi', 'ａ', '𝐚']);
    const [chay] = all;
    assert.deepEqual(chay, { word: { lemma: 'chạy', rev: 5, status: 'known' }, spots: 2, lookups: 3, lastLookupAt: 300, meaning: 'đi nhanh bằng chân' },
      'the hidden lookup counts nowhere, and the newest word answer wins over a null and an unparsed one');
    assert.deepEqual(all[2], { word: { lemma: 'run', rev: 0, status: 'learning' }, spots: 3, lookups: 3, lastLookupAt: 300, meaning: 'Nghĩa-ĐặcBiệt' }, 'no words row');
    assert.equal(all[4].meaning, null);
    assert.deepEqual(lemmasOf(await walk(stores, words, { sort: 'alpha', cursor: null, limit: 2, search: 'CHẠY' }, 'case')), ['chạy']);
    assert.deepEqual(lemmasOf(await walk(stores, words, { sort: 'alpha', cursor: null, limit: 2, search: 'RAN' }, 'text')), ['run']);
    assert.deepEqual(lemmasOf(await walk(stores, words, { sort: 'alpha', cursor: null, limit: 2, statuses: ['learning'] }, 'learning')), ['many', 'run', 'ａ', '𝐚']);
    assert.deepEqual(await stores.sqlite.words({ sort: 'alpha', cursor: null, limit: 2, statuses: [] }), { items: [], next: null });
  });

  test('word: forms, dictionary and summary agree, and a lemma with no candidate is null', async () => {
    for (const lemma of ['chạy', 'run', 'many', 'đi', '𝐚', 'ẩn', 'mồcôi', 'gone', 'nothing'] as LemmaKey[]) {
      assert.deepEqual(await stores.idb.word(lemma), await stores.sqlite.word(lemma), lemma);
    }
    const many = await stores.sqlite.word('many' as LemmaKey);
    assert.ok(many !== null);
    assert.equal(many.forms.length, 50);
    assert.deepEqual(many.forms.slice(0, 3), ['formh', 'form50', 'form49'], 'newest first, a hidden lookup counts');
    assert.ok(!many.forms.includes('form1' as WordKey) && !many.forms.includes('form0' as WordKey));
    assert.deepEqual(many.dictionary.map((entry) => entry.wordKey), ['formh', 'form50', 'form3']);
    assert.equal(many.summary.spots, 51);
    assert.deepEqual((await stores.sqlite.word('run' as LemmaKey))?.forms, ['running', 'ran', 'run']);
    for (const lemma of ['ẩn', 'mồcôi', 'gone']) assert.equal(await stores.sqlite.word(lemma as LemmaKey), null, lemma);
  });

  test('lookups: every hidden value, mode, page, lemma and search give the same pages on both stores', async () => {
    const filters: Array<Pick<LookupQuery, 'page' | 'lemma'>> = [
      {}, { page: 'https://ví-dụ.vn/bài?a=1&utm_medium=x' }, { page: 'pdf:fp1' }, { lemma: 'chạy' as LemmaKey }, { lemma: 'many' as LemmaKey }, { lemma: 'ẩn' as LemmaKey },
      { page: 'pdf:fp1', lemma: 'chạy' as LemmaKey },
    ];
    for (const hidden of ['exclude', 'include', 'only'] as const) {
      for (const mode of [undefined, 'word', 'passage'] as const) {
        for (const filter of filters) {
          for (const search of [undefined, 'CHẠY', 'câu-riêng', 'nghĩa-đặcbiệt', 'DUY-NHẤT', 'zzz']) {
            const query: LookupQuery = { hidden, cursor: null, limit: 2, ...filter, ...(mode === undefined ? {} : { mode }), ...(search === undefined ? {} : { search }) };
            await walk(stores, lookups, query, JSON.stringify(query));
          }
        }
      }
    }
  });

  test('lookups: filters and search hit the fields views.ts names', async () => {
    const texts = async (query: Omit<LookupQuery, 'cursor' | 'limit'>) => (await walk(stores, lookups, { ...query, cursor: null, limit: 2 }, JSON.stringify(query))).map((lookup) => lookup.text);
    assert.deepEqual(await texts({ hidden: 'exclude', search: 'câu-riêng' }), ['chạy'], 'sentence');
    assert.deepEqual(await texts({ hidden: 'exclude', search: 'nghĩa-đặcbiệt' }), ['running'], 'meaning');
    assert.deepEqual(await texts({ hidden: 'include', search: 'duy-nhất' }), ['The quick brown fox jumps. Over the dog.'], 'translation');
    assert.deepEqual(await texts({ hidden: 'only', lemma: 'ẩn' as LemmaKey }), ['ẩn', 'ẩn']);
    assert.deepEqual(await texts({ hidden: 'include', mode: 'passage' }), ['Đoạn không có câu trả lời. Thật.', 'Một đoạn đã ẩn. Hai câu.', 'The quick brown fox jumps. Over the dog.']);
    assert.deepEqual(await texts({ hidden: 'include', page: 'pdf:fp1', mode: 'word' }), ['Đi', 'chạy']);
    const all = await texts({ hidden: 'include' });
    assert.ok(!all.includes('gone') && all.filter((text) => text === 'run').length === 0, 'tombstones are not lookups');
  });

  test('ignoreRules: both states, in (scope, value) code point order', async () => {
    const rules = await walk(stores, (reads, query: { cursor: string | null; limit: number }) => reads.ignoreRules(query), { cursor: null, limit: 2 }, 'ignore');
    assert.deepEqual(rules.map((rule) => [rule.scope, rule.value, rule.ignored]), [
      ['host', 'example.com', true], ['host', 'ａ.com', false], ['page', 'https://ví-dụ.vn/bài', false], ['page', 'pdf:fp1', true], ['page', '\u{1D41A}', true],
    ]);
  });

  test('a cursor that does not belong to the query is invalid_request on both stores', async () => {
    for (const reads of [stores.sqlite, stores.idb]) {
      await assert.rejects(reads.words({ sort: 'alpha', cursor: '[300,"chạy"]', limit: 2 }), { code: 'invalid_request' });
      await assert.rejects(reads.words({ sort: 'recent', cursor: 'nope', limit: 2 }), { code: 'invalid_request' });
      await assert.rejects(reads.lookups({ hidden: 'exclude', cursor: '9', limit: 2 }), { code: 'invalid_request' });
      await assert.rejects(reads.ignoreRules({ cursor: '["host"]', limit: 2 }), { code: 'invalid_request' });
    }
  });
});

test('on a 3,000-lookup vault the stores agree, and limit 10,000 returns 500 rows from each', async () => {
  const stores = await both(vaultEntities({ lookups: 3000, lemmas: 800, big: 0 }));
  try {
    for (const sort of ['alpha', 'recent', 'most_looked'] as const) {
      const server = await stores.sqlite.words({ sort, cursor: null, limit: 10_000 });
      assert.equal(server.items.length, 500, sort);
      assert.notEqual(server.next, null);
      assert.deepEqual(await stores.idb.words({ sort, cursor: null, limit: 10_000 }), server, sort);
      const rest = await stores.sqlite.words({ sort, cursor: server.next, limit: 500 });
      assert.deepEqual(await stores.idb.words({ sort, cursor: server.next, limit: 500 }), rest, `${sort}, second page`);
    }
    for (const hidden of ['exclude', 'include', 'only'] as const) {
      const server = await stores.sqlite.lookups({ hidden, cursor: null, limit: 10_000 });
      assert.ok(server.items.length <= 500, hidden);
      assert.deepEqual(await stores.idb.lookups({ hidden, cursor: null, limit: 10_000 }), server, hidden);
    }
    assert.equal((await stores.sqlite.lookups({ hidden: 'include', cursor: null, limit: 10_000 })).items.length, 500);
    assert.deepEqual(await stores.idb.ignoreRules({ cursor: null, limit: 10_000 }), await stores.sqlite.ignoreRules({ cursor: null, limit: 10_000 }));
  } finally {
    stores.close();
  }
});

test('with no session on the device, every read is empty, even with rows left in the replica', async () => {
  const factory = new IDBFactory();
  const device = await openIdbStore(factory);
  await seedReplica(matrixEntities(), factory);
  try {
    assert.deepEqual(await device.reads.words({ sort: 'alpha', cursor: null, limit: 10 }), { items: [], next: null });
    assert.equal(await device.reads.word('chạy' as LemmaKey), null);
    assert.deepEqual(await device.reads.lookups({ hidden: 'include', cursor: null, limit: 10 }), { items: [], next: null });
    assert.deepEqual(await device.reads.ignoreRules({ cursor: null, limit: 10 }), { items: [], next: null });
  } finally {
    device.close();
  }
});
