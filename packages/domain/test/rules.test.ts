import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  Answer, Capture, Change, ChangeBody, ChangeScope, DictionaryEntry, Entity, ErasedLookup, IgnoreRule, ImportEntity, LemmaKey, Lookup, LookupId, LookupKeys,
  PageRef, PlaceKey, RecallCandidate, Rev, Timestamp, Unstamped, Word, WordKey, WordStatus,
} from '../src/index.ts';
import {
  assignLemma, bestPerPlace, decideRecall, deriveKeys, ignoreRulesFor, mergeImported, reduceChange, replacesEntry, wordKey,
} from '../src/index.ts';

const at = 1763800000000 as Timestamp;
const rev = 1 as Rev;
const id = (n: number) => `0196a3b2-0000-7000-8000-${String(n).padStart(12, '0')}` as LookupId;
const changeId = (n: number) => `0196a3b2-0000-7000-9000-${String(n).padStart(12, '0')}` as Change['id'];
const wordAnswer = (lemma: string | null, meaning = 'nghĩa'): Answer => ({ kind: 'word', contract: 'word@1', meaning, lemma: lemma as LemmaKey | null, sections: [] });
const passageAnswer: Answer = { kind: 'passage', contract: 'passage@1', translation: 'bản dịch', sections: [] };

const capture = (n: number, text: string, sentence: string, url: string, anchor: Capture['anchor'] = null): Capture => ({
  id: id(n), text, context: { sentence, paragraph: sentence, before: '', after: '' }, page: { kind: 'web', url, title: '' }, anchor, capturedAt: at,
});
const here = capture(100, 'ran', 'The dog ran home.', 'https://example.com/a', { exact: 'ran', prefix: 'The dog ', suffix: ' home' });
const hereKeys = deriveKeys(here);
const elsewhereKeys = deriveKeys(capture(101, 'ran', 'The dog ran home.', 'https://example.com/b', { exact: 'ran', prefix: 'The dog ', suffix: ' home' }));
const candidate = (n: number, keys: LookupKeys, answer: Answer | null, extra: Partial<RecallCandidate> = {}): RecallCandidate => ({
  id: id(n), keys, answer, hidden: false, lemma: null, ...extra,
});

describe('decideRecall', () => {
  const ai = { force: false, aiAvailable: true };
  const noAi = { force: false, aiAvailable: false };

  test('step 1: force skips every candidate', () => {
    assert.deepEqual(decideRecall([candidate(1, hereKeys, wordAnswer('run'))], hereKeys, { force: true, aiAvailable: true }), { kind: 'none' });
  });

  test('step 2: an answered lookup at the same place is replayed, the newest one first', () => {
    const recall = decideRecall([candidate(1, hereKeys, wordAnswer('run')), candidate(3, hereKeys, wordAnswer('run')), candidate(2, hereKeys, wordAnswer('run'))], hereKeys, ai);
    assert.deepEqual(recall, { kind: 'replay', id: id(3) });
  });

  test('step 2: a hidden lookup at the same place is not replayed, but its answer is reused', () => {
    const hidden = candidate(1, hereKeys, wordAnswer('run'), { hidden: true });
    assert.deepEqual(decideRecall([hidden], hereKeys, ai), { kind: 'reuse', from: id(1), answer: wordAnswer('run') });
    assert.deepEqual(decideRecall([hidden], hereKeys, noAi), { kind: 'reuse', from: id(1), answer: wordAnswer('run') });
  });

  test('step 2: an unanswered lookup is replayed only while AI cannot be called', () => {
    const unanswered = candidate(1, hereKeys, null);
    assert.deepEqual(decideRecall([unanswered], hereKeys, ai), { kind: 'none' });
    assert.deepEqual(decideRecall([unanswered], hereKeys, noAi), { kind: 'replay', id: id(1) });
  });

  test('step 2 replays the answered lookup at the place over a newer unanswered one, with AI on or off', () => {
    const older = candidate(1, hereKeys, wordAnswer('run'));
    const newer = candidate(2, hereKeys, null);
    assert.deepEqual(decideRecall([older, newer], hereKeys, noAi), { kind: 'replay', id: id(1) });
    assert.deepEqual(decideRecall([older, newer], hereKeys, ai), { kind: 'replay', id: id(1) });
    assert.deepEqual(decideRecall([candidate(1, hereKeys, null), candidate(2, hereKeys, wordAnswer('run'))], hereKeys, noAi), { kind: 'replay', id: id(2) });
  });

  test('step 2 with AI off and no answered lookup at the place replays the newest unanswered one', () => {
    const recall = decideRecall([candidate(1, hereKeys, null), candidate(3, hereKeys, null), candidate(2, hereKeys, null)], hereKeys, noAi);
    assert.deepEqual(recall, { kind: 'replay', id: id(3) });
  });

  test('step 2 with AI on skips unanswered lookups at the place, so step 3 still reuses an answer from elsewhere', () => {
    const recall = decideRecall([candidate(2, hereKeys, null), candidate(1, elsewhereKeys, wordAnswer('run'))], hereKeys, ai);
    assert.deepEqual(recall, { kind: 'reuse', from: id(1), answer: wordAnswer('run') });
  });

  test('step 2 never counts a hidden lookup, answered or not', () => {
    const shown = candidate(1, hereKeys, wordAnswer('run', 'shown'));
    const hiddenAnswered = candidate(2, hereKeys, wordAnswer('run', 'hidden'), { hidden: true });
    assert.deepEqual(decideRecall([shown, hiddenAnswered], hereKeys, ai), { kind: 'replay', id: id(1) });
    assert.deepEqual(decideRecall([candidate(1, hereKeys, null), hiddenAnswered], hereKeys, noAi), { kind: 'replay', id: id(1) });
    assert.deepEqual(decideRecall([candidate(1, hereKeys, null), candidate(2, hereKeys, null, { hidden: true })], hereKeys, noAi), { kind: 'replay', id: id(1) });
    assert.deepEqual(decideRecall([candidate(1, hereKeys, null, { hidden: true })], hereKeys, noAi), { kind: 'none' });
  });

  test('step 3: the same word in the same sentence on another page is reused, newest answered first', () => {
    const recall = decideRecall([candidate(1, elsewhereKeys, wordAnswer('run', 'old')), candidate(2, elsewhereKeys, wordAnswer('run', 'new')), candidate(3, elsewhereKeys, null)], hereKeys, ai);
    assert.deepEqual(recall, { kind: 'reuse', from: id(2), answer: wordAnswer('run', 'new') });
  });

  test('step 3: a passage is never reused, and another sentence is not the same spot', () => {
    const passage = deriveKeys(capture(102, 'The dog ran home.', 'The dog ran home.', 'https://example.com/a'));
    const passageElsewhere = deriveKeys(capture(103, 'The dog ran home.', 'The dog ran home.', 'https://example.com/b'));
    assert.deepEqual(decideRecall([candidate(1, passageElsewhere, passageAnswer)], passage, ai), { kind: 'none' });
    const otherSentence = deriveKeys(capture(104, 'ran', 'She ran away.', 'https://example.com/b'));
    assert.deepEqual(decideRecall([candidate(1, otherSentence, wordAnswer('run'))], hereKeys, ai), { kind: 'none' });
  });

  test('step 4: an unanswered lookup elsewhere does not block a new call', () => {
    assert.deepEqual(decideRecall([candidate(1, elsewhereKeys, null)], hereKeys, ai), { kind: 'none' });
    assert.deepEqual(decideRecall([], hereKeys, ai), { kind: 'none' });
  });
});

describe('assignLemma', () => {
  const ran = wordKey('ran');
  const prior = (n: number, lemma: string | null, word: WordKey = ran) =>
    candidate(n, { ...hereKeys, mode: 'word', wordKey: word } as LookupKeys, wordAnswer(lemma), { lemma: lemma as LemmaKey | null });

  test('the answer lemma wins, normalized by lemmaKey', () => {
    assert.equal(assignLemma(ran, wordAnswer('  Run '), [prior(1, 'sprint')]), 'run');
  });

  test('an unusable answer lemma falls back: no letter or digit, longer than LIMITS.lemma, or more than four words', () => {
    assert.equal(assignLemma(ran, wordAnswer(' … '), []), 'ran');
    assert.equal(assignLemma(ran, wordAnswer('\u0301'), []), 'ran', 'a lone combining mark has no letter');
    assert.equal(assignLemma(ran, wordAnswer('\u2764\ufe0f'), []), 'ran', 'a variation selector has no letter');
    assert.equal(assignLemma(ran, wordAnswer('x'.repeat(65)), []), 'ran');
    assert.equal(assignLemma(ran, wordAnswer('x'.repeat(64)), []), 'x'.repeat(64));
    assert.equal(assignLemma(ran, wordAnswer('one two three four five'), []), 'ran');
    assert.equal(assignLemma(ran, wordAnswer('one two three four'), []), 'one two three four');
  });

  test('without an answer lemma, the newest candidate of the same word with a lemma gives it', () => {
    const candidates = [prior(1, 'run'), prior(3, 'running'), prior(2, 'rerun'), prior(4, null), prior(5, 'walk', wordKey('walked'))];
    assert.equal(assignLemma(ran, wordAnswer(null), candidates), 'running');
    assert.equal(assignLemma(ran, null, candidates), 'running');
    assert.equal(assignLemma(ran, passageAnswer, candidates), 'running');
  });

  test('with nothing else, the word key is the lemma', () => {
    assert.equal(assignLemma(ran, null, []), 'ran');
    assert.equal(assignLemma(ran, null, [prior(1, 'walk', wordKey('walked'))]), 'ran');
    const caron = wordKey('J\u030c');
    assert.equal(assignLemma(caron, null, []), caron);
  });
});

const lookup = (n: number, extra: Partial<Lookup> = {}): Lookup => ({
  ...here, id: id(n), mode: 'word', committedAt: at, answer: wordAnswer('run'), aiError: null, receipt: null, reusedFrom: null, rev, hidden: false,
  lemma: 'run' as LemmaKey, ...extra,
} as Lookup);
const passageLookup = (n: number): Lookup => ({ ...lookup(n), mode: 'passage', lemma: null, answer: passageAnswer });
const tombstone = (n: number): ErasedLookup => ({ id: id(n), rev, erasedAt: at });
const learning = (lemma: string): Word => ({ lemma: lemma as LemmaKey, rev, status: 'learning' });
const scope = (part: Partial<ChangeScope>): ChangeScope => ({ word: null, lookup: null, rule: null, ...part });
const change = (body: ChangeBody): Change => ({ id: changeId(1), at, ...body });

describe('reduceChange', () => {
  test('lookup.erase on an id never seen leaves a tombstone, so a draft that arrives later is not saved', () => {
    assert.deepEqual(reduceChange(scope({}), change({ kind: 'lookup.erase', lookupId: id(7) })), {
      status: 'applied', put: [{ type: 'lookup.erased', value: { id: id(7), erasedAt: at } }],
    });
  });

  test('lookup.erase on a live lookup leaves a tombstone, and on a tombstone writes nothing', () => {
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7) }), change({ kind: 'lookup.erase', lookupId: id(7) })), {
      status: 'applied', put: [{ type: 'lookup.erased', value: { id: id(7), erasedAt: at } }],
    });
    assert.deepEqual(reduceChange(scope({ lookup: tombstone(7) }), change({ kind: 'lookup.erase', lookupId: id(7) })), { status: 'applied', put: [] });
  });

  test('a change to a tombstone is rejected', () => {
    const onTombstone = scope({ lookup: tombstone(7), word: learning('walk') });
    assert.deepEqual(reduceChange(onTombstone, change({ kind: 'lookup.hidden', lookupId: id(7), hidden: true })), { status: 'rejected', code: 'not_found' });
    assert.deepEqual(reduceChange(onTombstone, change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'walk' as LemmaKey })), { status: 'rejected', code: 'not_found' });
  });

  test('a change to a lookup that does not exist is rejected', () => {
    assert.deepEqual(reduceChange(scope({}), change({ kind: 'lookup.hidden', lookupId: id(7), hidden: true })), { status: 'rejected', code: 'not_found' });
    assert.deepEqual(reduceChange(scope({}), change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'walk' as LemmaKey })), { status: 'rejected', code: 'not_found' });
  });

  test('lookup.hidden overwrites hidden, and the same value writes nothing', () => {
    const { rev: _, ...value } = lookup(7);
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7) }), change({ kind: 'lookup.hidden', lookupId: id(7), hidden: true })), {
      status: 'applied', put: [{ type: 'lookup', value: { ...value, hidden: true } }],
    });
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7) }), change({ kind: 'lookup.hidden', lookupId: id(7), hidden: false })), { status: 'applied', put: [] });
  });

  test('lookup.lemma moves the lookup and creates the target word as learning when it is missing', () => {
    const { rev: _, ...value } = lookup(7);
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7) }), change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'sprint' as LemmaKey })), {
      status: 'applied', put: [{ type: 'lookup', value: { ...value, lemma: 'sprint' } }, { type: 'word', value: { lemma: 'sprint', status: 'learning' } }],
    });
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7), word: learning('sprint') }), change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'sprint' as LemmaKey })), {
      status: 'applied', put: [{ type: 'lookup', value: { ...value, lemma: 'sprint' } }],
    });
    assert.deepEqual(reduceChange(scope({ lookup: lookup(7), word: learning('run') }), change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'run' as LemmaKey })), { status: 'applied', put: [] });
  });

  test('lookup.lemma to a lemma that fails isLemmaKey is an invalid request, before the lookup is looked at', () => {
    for (const lemma of ['', ' ', '…', 'Dog', '\u0301', '\ufe0f']) {
      const invalid = change({ kind: 'lookup.lemma', lookupId: id(7), lemma: lemma as LemmaKey });
      for (const held of [scope({ lookup: lookup(7) }), scope({}), scope({ lookup: tombstone(7) }), scope({ lookup: passageLookup(7) })]) {
        assert.deepEqual(reduceChange(held, invalid), { status: 'rejected', code: 'invalid_request' }, JSON.stringify(lemma));
      }
    }
  });

  test('lookup.lemma on a passage is an invalid request', () => {
    assert.deepEqual(reduceChange(scope({ lookup: passageLookup(7) }), change({ kind: 'lookup.lemma', lookupId: id(7), lemma: 'run' as LemmaKey })), { status: 'rejected', code: 'invalid_request' });
  });

  test('word.status overwrites a known word, rejects an unknown one, and the same value writes nothing', () => {
    const body = { kind: 'word.status', lemma: 'run' as LemmaKey, status: 'known' } as const;
    assert.deepEqual(reduceChange(scope({ word: learning('run') }), change(body)), { status: 'applied', put: [{ type: 'word', value: { lemma: 'run', status: 'known' } }] });
    assert.deepEqual(reduceChange(scope({}), change(body)), { status: 'rejected', code: 'not_found' });
    assert.deepEqual(reduceChange(scope({ word: { ...learning('run'), status: 'known' } }), change(body)), { status: 'applied', put: [] });
  });

  test('ignore.rule creates a rule, overwrites subdomains and ignored, and the same value writes nothing', () => {
    const body = { kind: 'ignore.rule', scope: 'host', value: 'example.com', subdomains: true, ignored: true } as const;
    const put = [{ type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: true, ignored: true } }];
    assert.deepEqual(reduceChange(scope({}), change(body)), { status: 'applied', put });
    const existing: IgnoreRule = { scope: 'host', value: 'example.com', subdomains: false, ignored: true, rev };
    assert.deepEqual(reduceChange(scope({ rule: existing }), change(body)), { status: 'applied', put });
    assert.deepEqual(reduceChange(scope({ rule: { ...existing, subdomains: true } }), change(body)), { status: 'applied', put: [] });
    assert.deepEqual(reduceChange(scope({ rule: { ...existing, subdomains: true } }), change({ ...body, ignored: false })), {
      status: 'applied', put: [{ type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: true, ignored: false } }],
    });
  });
});

const entry = (word: string, fetchedAt: number, sources: DictionaryEntry['sources']): Omit<DictionaryEntry, 'rev'> => ({
  wordKey: word as WordKey, sources, translation: null, phonetic: null, senses: [], definitions: [], fetchedAt: fetchedAt as Timestamp,
});

describe('replacesEntry', () => {
  const full = entry('ran', 100, ['google_gtx', 'free_dictionary']);
  const refetch = (fetchedAt: number, sources: DictionaryEntry['sources']) => ({ ...entry('ran', fetchedAt, sources), translation: 'chạy' });

  test('an entry fetched later with every source and other content replaces the old one', () => {
    assert.equal(replacesEntry(full, refetch(200, ['free_dictionary', 'google_gtx'])), true);
    assert.equal(replacesEntry(full, refetch(200, ['google_gtx', 'free_dictionary', 'google_dict'])), true);
  });

  test('an entry fetched later that lost a source does not', () => {
    assert.equal(replacesEntry(full, refetch(200, ['google_gtx'])), false);
  });

  test('an entry fetched at the same time or earlier does not', () => {
    assert.equal(replacesEntry(full, refetch(100, ['google_gtx', 'free_dictionary'])), false);
    assert.equal(replacesEntry(full, refetch(50, ['google_gtx', 'free_dictionary', 'google_dict'])), false);
  });

  test('an entry fetched later with the same content does not, and every field but fetchedAt is content', () => {
    assert.equal(replacesEntry(full, entry('ran', 200, ['google_gtx', 'free_dictionary'])), false);
    const reordered = Object.fromEntries(Object.entries(entry('ran', 200, ['google_gtx', 'free_dictionary'])).reverse()) as ReturnType<typeof entry>;
    assert.equal(replacesEntry(full, reordered), false, 'the order of the fields does not count');
    const nested = { ...full, senses: [{ pos: 'verb', terms: ['chạy'] }], definitions: [{ pos: 'verb', gloss: 'moved fast', example: null }] };
    const nestedReordered = { ...nested, fetchedAt: 200 as Timestamp, senses: [{ terms: ['chạy'], pos: 'verb' }], definitions: [{ example: null, gloss: 'moved fast', pos: 'verb' }] };
    assert.equal(replacesEntry(nested, nestedReordered), false, 'the order of the fields inside senses and definitions does not count');
    const later = entry('ran', 200, ['google_gtx', 'free_dictionary']);
    const differing: Partial<Omit<DictionaryEntry, 'rev'>>[] = [
      { translation: 'chạy' }, { phonetic: '/ræn/' }, { senses: [{ pos: 'verb', terms: ['chạy'] }] }, { definitions: [{ pos: 'verb', gloss: 'moved fast', example: null }] },
    ];
    for (const change of differing) assert.equal(replacesEntry(full, { ...later, ...change }), true, JSON.stringify(change));
  });
});

describe('dictionary entries on the device, per design.md 3.3', () => {
  const now = (at + 1000) as Timestamp;
  type Held = Omit<DictionaryEntry, 'rev'>;
  function device(server: Held | null, replica: Held | null, local: Held | null) {
    const state = { server, replica, local, imports: 0 };
    const shown = () => (state.local !== null && (state.replica === null || replacesEntry(state.replica, state.local)) ? state.local : state.replica);
    return {
      state,
      refetch(fetched: Held) {
        const current = shown();
        if (current === null || replacesEntry(current, fetched)) state.local = fetched;
      },
      sync() {
        if (state.local === null) return;
        state.imports++;
        const merge = mergeImported(state.server === null ? null : { type: 'dictionary', value: { ...state.server, rev } }, { type: 'dictionary', value: state.local }, now);
        if (merge.status === 'put' && merge.entity.type === 'dictionary') state.server = merge.entity.value;
        const arrived = state.server;
        assert.ok(arrived !== null);
        state.replica = arrived;
        if (!replacesEntry(arrived, state.local)) state.local = null;
      },
    };
  }
  const held = entry('ran', at - 10_000, ['google_gtx']);
  const syncs = (d: ReturnType<typeof device>, count: number) => { for (let i = 0; i < count; i++) d.sync(); return d.state.imports; };

  test('an entry in local whose content the server already holds is sent once and leaves local', () => {
    const d = device(held, held, { ...held, fetchedAt: (at - 5_000) as Timestamp });
    assert.equal(syncs(d, 5), 1);
    assert.equal(d.state.local, null);
  });

  test('"Tra lại" with the same content writes nothing to local and sends nothing', () => {
    const d = device(held, held, null);
    d.refetch({ ...held, fetchedAt: (at - 1_000) as Timestamp });
    assert.equal(d.state.local, null);
    assert.equal(syncs(d, 5), 0);
  });

  test('"Tra lại" with new content is sent once, replaces the server entry, and leaves local', () => {
    const d = device(held, held, null);
    d.refetch({ ...held, fetchedAt: (at - 1_000) as Timestamp, translation: 'chạy' });
    assert.equal(syncs(d, 5), 1);
    assert.equal(d.state.server?.translation, 'chạy');
    assert.equal(d.state.local, null);
  });

  test('a new entry from a fast clock is clamped by the server and still leaves local after one sync', () => {
    const d = device(held, held, null);
    d.refetch({ ...held, fetchedAt: (now + 86_400_000) as Timestamp, translation: 'chạy' });
    assert.equal(syncs(d, 5), 1);
    assert.equal(d.state.server?.fetchedAt, now);
    assert.equal(d.state.local, null);
  });
});

type Vault = Map<string, Entity>;
const keyOf = (entity: Unstamped | ImportEntity): string => {
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': return `lookup\n${entity.value.id}`;
    case 'word': return `word\n${entity.value.lemma}`;
    case 'dictionary': return `dictionary\n${entity.value.wordKey}`;
    case 'ignore': return `ignore\n${entity.value.scope}\n${entity.value.value}`;
  }
};
const stamped = (entity: Unstamped): Entity => ({ type: entity.type, value: { ...entity.value, rev } } as Entity);
function importInto(vault: Vault, incoming: ImportEntity, now: Timestamp): number {
  const merge = mergeImported(vault.get(keyOf(incoming)) ?? null, incoming, now);
  assert.notEqual(merge.status, 'rejected');
  if (merge.status !== 'put') return 0;
  vault.set(keyOf(merge.entity), stamped(merge.entity));
  if (merge.entity.type !== 'lookup' || merge.entity.value.mode !== 'word') return 1;
  const word: ImportEntity = { type: 'word', value: { lemma: merge.entity.value.lemma, status: 'learning' } };
  const wordMerge = mergeImported(vault.get(keyOf(word)) ?? null, word, now);
  if (wordMerge.status !== 'put') return 1;
  vault.set(keyOf(wordMerge.entity), stamped(wordMerge.entity));
  return 2;
}
const importAll = (vault: Vault, items: ImportEntity[], now: Timestamp): number => items.reduce((writes, item) => writes + importInto(vault, item, now), 0);
const snapshot = (vault: Vault) => [...vault.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const shuffled = <T>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};
const batches = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

function fileEntities(): ImportEntity[] {
  const statuses: WordStatus[] = ['learning', 'known', 'skipped'];
  const lookupWord = (i: number) => `w${i % 60}`;
  const answerLemma = (i: number) => `lemma${i % 40}`;
  const out: ImportEntity[] = [];
  for (let i = 0; i < 200; i++) {
    const word = lookupWord(i);
    const passage = i % 7 === 0;
    const facts = { ...capture(1000 + i, passage ? `Sentence number ${i}. Another one.` : word, `about ${word}`, `https://example.com/${i % 13}`), committedAt: at };
    out.push({
      type: 'lookup',
      value: {
        ...facts, mode: passage ? 'passage' : 'word', answer: passage ? passageAnswer : wordAnswer(i % 3 === 0 ? null : answerLemma(i)), aiError: null, receipt: null,
        reusedFrom: null, lemma: i % 5 === 0 && !passage ? (`given${i % 20}` as LemmaKey) : null, hidden: i % 4 === 0,
      },
    } as ImportEntity);
  }
  const sharedWithAnswers = Array.from({ length: 40 }, (_, i) => answerLemma(i));
  const sharedWithLookupWords = Array.from({ length: 80 }, (_, i) => `w${i}`);
  [...sharedWithAnswers, ...sharedWithLookupWords].forEach((lemma, i) => out.push({ type: 'word', value: { lemma: lemma as LemmaKey, status: statuses[i % 3]! } }));
  for (let i = 0; i < 100; i++) out.push({ type: 'dictionary', value: entry(`d${i}`, i % 10 === 0 ? at + 86_400_000 : at - i, ['google_gtx']) });
  for (let i = 0; i < 80; i++) out.push({ type: 'ignore', value: { scope: i % 2 ? 'page' : 'host', value: `site${i}.example.com`, subdomains: i % 3 === 0, ignored: i % 5 !== 0 } });
  return out;
}

describe('mergeImported', () => {
  const kept = { status: 'kept' };
  const now = (at + 1000) as Timestamp;
  const before = (): Vault => {
    const vault: Vault = new Map();
    vault.set(`lookup\n${id(1003)}`, { type: 'lookup.erased', value: tombstone(1003) });
    vault.set('word\nw1', { type: 'word', value: { ...learning('w1') } });
    vault.set('word\nw2', { type: 'word', value: { lemma: 'w2' as LemmaKey, rev, status: 'known' } });
    vault.set('dictionary\nd5', { type: 'dictionary', value: { ...entry('d5', at - 1_000_000, ['google_gtx', 'free_dictionary']), rev } });
    vault.set('dictionary\nd6', { type: 'dictionary', value: { ...entry('d6', at - 1_000_000, ['google_gtx']), rev } });
    return vault;
  };

  const orders = (file: ImportEntity[]): ImportEntity[][] => [file, [...file].reverse(), shuffled(file), shuffled(file), shuffled(file)];

  test('one import gives the same vault in any order and any batch split', () => {
    const file = fileEntities();
    assert.equal(file.length, 500);
    assert.equal(new Set(file.map(keyOf)).size, 500, 'every key appears once');
    const results = [];
    for (const order of orders(file)) {
      for (const size of [1, 7, 500]) {
        const vault = before();
        for (const batch of batches(order, size)) importAll(vault, batch, now);
        results.push(snapshot(vault));
      }
    }
    for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
  });

  test('a second import of the same file writes nothing, at the same server clock or a later one', () => {
    const file = fileEntities();
    const pastTheFutureEntries = (at + 2 * 86_400_000) as Timestamp;
    for (const order of orders(file)) {
      for (const later of [now, (now + 60_000) as Timestamp, pastTheFutureEntries]) {
        const vault = before();
        assert.ok(importAll(vault, order, now) > 0);
        assert.equal(importAll(vault, order, later), 0, `second import ${later - now} ms after the first`);
      }
    }
  });

  test('a tombstone in the vault beats the same id in the file', () => {
    const vault = before();
    const file = fileEntities();
    importAll(vault, file, now);
    assert.equal(vault.get(`lookup\n${id(1003)}`)?.type, 'lookup.erased');
    const sameId = file.find((item) => item.type === 'lookup' && item.value.id === id(1003));
    assert.ok(sameId);
    assert.deepEqual(mergeImported({ type: 'lookup.erased', value: tombstone(1003) }, sameId, now), kept);
  });

  test('a lookup is inserted once, with the hidden flag of the file and committedAt from the server', () => {
    const value = { ...capture(9, 'ran', 'The dog ran home.', 'https://example.com/a'), mode: 'word', answer: wordAnswer('Run'), aiError: null, receipt: null, reusedFrom: null, lemma: null, hidden: true } as const;
    const merge = mergeImported(null, { type: 'lookup', value }, now);
    assert.ok(merge.status === 'put' && merge.entity.type === 'lookup');
    const put = merge.entity;
    assert.equal(put.value.committedAt, now);
    assert.equal(put.value.hidden, true);
    assert.equal(put.value.lemma, 'run', 'answer.lemma under the rules of assignLemma');
    assert.deepEqual(mergeImported({ type: 'lookup', value: lookup(9) }, { type: 'lookup', value }, now), kept);
  });

  test('a word lookup without a lemma gets answer.lemma or else wordKey(text); the file lemma wins; a passage has none', () => {
    const base = { ...capture(9, 'Ran,', 'The dog ran home.', 'https://example.com/a'), mode: 'word', aiError: null, receipt: null, reusedFrom: null, hidden: false } as const;
    const lemmaOf = (value: Extract<ImportEntity, { type: 'lookup' }>['value']) => {
      const merge = mergeImported(null, { type: 'lookup', value }, now);
      assert.ok(merge.status === 'put' && merge.entity.type === 'lookup');
      return merge.entity.value.lemma;
    };
    assert.equal(lemmaOf({ ...base, answer: wordAnswer(null), lemma: null }), 'ran');
    assert.equal(lemmaOf({ ...base, answer: wordAnswer('one two three four five'), lemma: null }), 'ran');
    assert.equal(lemmaOf({ ...base, answer: null, lemma: null }), 'ran');
    assert.equal(lemmaOf({ ...base, answer: wordAnswer('run'), lemma: 'sprint' as LemmaKey }), 'sprint');
    assert.equal(lemmaOf({ ...base, mode: 'passage', answer: passageAnswer, lemma: 'sprint' as LemmaKey }), null);
    assert.equal(lemmaOf({ ...base, answer: null, lemma: '' as LemmaKey }), 'ran', 'an empty file lemma counts as no lemma');
    assert.equal(lemmaOf({ ...base, answer: wordAnswer('\u0301'), lemma: null }), 'ran', 'an answer lemma with no letter falls back');
  });

  test('a word lookup whose file lemma fails isLemmaKey, and a word whose lemma fails it, are invalid requests', () => {
    const invalid = { status: 'rejected', code: 'invalid_request' };
    const base = { ...capture(9, 'ran', 'The dog ran home.', 'https://example.com/a'), mode: 'word', answer: wordAnswer('run'), aiError: null, receipt: null, reusedFrom: null, hidden: false } as const;
    for (const lemma of [' ', '…', 'Dog', ' dog', '\u0301', '\ufe0f']) {
      for (const held of [null, { type: 'lookup', value: lookup(9) }, { type: 'lookup.erased', value: tombstone(9) }] as const) {
        assert.deepEqual(mergeImported(held, { type: 'lookup', value: { ...base, lemma: lemma as LemmaKey } }, now), invalid, `${JSON.stringify(lemma)} over ${held?.type ?? 'nothing'}`);
      }
      for (const held of [null, { type: 'word', value: learning('dog') }] as const) {
        assert.deepEqual(mergeImported(held, { type: 'word', value: { lemma: lemma as LemmaKey, status: 'known' } }, now), invalid, JSON.stringify(lemma));
      }
    }
  });

  test('a word lookup whose text has no letter or digit, and a word with an empty lemma, are invalid requests', () => {
    const invalid = { status: 'rejected', code: 'invalid_request' };
    const base = { ...capture(9, '', 'The dog ran home.', 'https://example.com/a'), mode: 'word', aiError: null, receipt: null, reusedFrom: null, hidden: false } as const;
    for (const text of ['\u2026,', '!!!', '', '  ', '\u{1F600}', '\u0301', '\u2764\ufe0f', '#\ufe0f\u20e3', '\u2026\u0301,']) {
      for (const held of [null, { type: 'lookup', value: lookup(9) }, { type: 'lookup.erased', value: tombstone(9) }] as const) {
        const over = `${JSON.stringify(text)} over ${held?.type ?? 'nothing'}`;
        assert.deepEqual(mergeImported(held, { type: 'lookup', value: { ...base, text, answer: null, lemma: null } }, now), invalid, over);
        assert.deepEqual(mergeImported(held, { type: 'lookup', value: { ...base, text, answer: wordAnswer('run'), lemma: 'run' as LemmaKey } }, now), invalid, over);
      }
    }
    assert.deepEqual(mergeImported(null, { type: 'word', value: { lemma: '' as LemmaKey, status: 'known' } }, now), invalid);
  });

  test('a passage lookup whose text has no letter or digit is inserted, and kept when the vault holds its id', () => {
    const base = { ...capture(9, '', 'The dog ran home.', 'https://example.com/a'), mode: 'passage', answer: passageAnswer, aiError: null, receipt: null, reusedFrom: null, lemma: null, hidden: false } as const;
    for (const text of ['\u2026,', '!!!', '', '\u0301']) {
      const merge = mergeImported(null, { type: 'lookup', value: { ...base, text } }, now);
      assert.ok(merge.status === 'put' && merge.entity.type === 'lookup' && merge.entity.value.lemma === null, JSON.stringify(text));
      assert.deepEqual(mergeImported({ type: 'lookup.erased', value: tombstone(9) }, { type: 'lookup', value: { ...base, text } }, now), kept, JSON.stringify(text));
    }
    const withFileLemma = mergeImported(null, { type: 'lookup', value: { ...base, text: 'The dog ran home.', lemma: 'Dog' as LemmaKey } }, now);
    assert.ok(withFileLemma.status === 'put' && withFileLemma.entity.type === 'lookup' && withFileLemma.entity.value.lemma === null, 'a passage drops the file lemma, valid or not');
  });

  test('a word lookup is checked for a letter or digit only, not against the whole mode rule', () => {
    const value = { ...capture(9, 'one two three four', 'one two three four', 'https://example.com/a'), mode: 'word', answer: null, aiError: null, receipt: null, reusedFrom: null, lemma: null, hidden: false } as const;
    const merge = mergeImported(null, { type: 'lookup', value }, now);
    assert.ok(merge.status === 'put' && merge.entity.type === 'lookup' && merge.entity.value.lemma === 'one two three four');
  });

  test('a word takes the status of the file only while the server still has it as learning', () => {
    const known: ImportEntity = { type: 'word', value: { lemma: 'run' as LemmaKey, status: 'known' } };
    const learningFile: ImportEntity = { type: 'word', value: { lemma: 'run' as LemmaKey, status: 'learning' } };
    assert.deepEqual(mergeImported(null, known, now), { status: 'put', entity: { type: 'word', value: { lemma: 'run', status: 'known' } } });
    assert.deepEqual(mergeImported({ type: 'word', value: learning('run') }, known, now), { status: 'put', entity: { type: 'word', value: { lemma: 'run', status: 'known' } } });
    assert.deepEqual(mergeImported({ type: 'word', value: { ...learning('run'), status: 'skipped' } }, known, now), kept);
    assert.deepEqual(mergeImported({ type: 'word', value: { ...learning('run'), status: 'known' } }, learningFile, now), kept);
    assert.deepEqual(mergeImported({ type: 'word', value: learning('run') }, learningFile, now), kept);
  });

  test('an ignore rule is inserted only when the vault has none', () => {
    const rule: ImportEntity = { type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: false, ignored: true } };
    assert.deepEqual(mergeImported(null, rule, now), { status: 'put', entity: rule });
    assert.deepEqual(mergeImported({ type: 'ignore', value: { ...rule.value, ignored: false, rev } }, rule, now), kept);
  });

  test('a dictionary entry fetched in the future is clamped to the server clock at import', () => {
    const future = { ...entry('ran', now + 86_400_000, ['google_gtx']), translation: 'chạy' };
    assert.deepEqual(mergeImported(null, { type: 'dictionary', value: future }, now), { status: 'put', entity: { type: 'dictionary', value: { ...future, fetchedAt: now } } });
    const existing: Entity = { type: 'dictionary', value: { ...entry('ran', now - 10, ['google_gtx']), rev } };
    assert.deepEqual(mergeImported(existing, { type: 'dictionary', value: future }, now), { status: 'put', entity: { type: 'dictionary', value: { ...future, fetchedAt: now } } });
    const atNow: Entity = { type: 'dictionary', value: { ...entry('ran', now, ['google_gtx']), rev } };
    assert.deepEqual(mergeImported(atNow, { type: 'dictionary', value: future }, now), kept, 'clamped to now, it is not later than an entry fetched at now');
  });

  test('a dictionary entry replaces the vault entry only under replacesEntry, and only when its content differs', () => {
    const existing: Entity = { type: 'dictionary', value: { ...entry('ran', at, ['google_gtx', 'free_dictionary']), rev } };
    const refetched = { ...entry('ran', at + 10, ['google_gtx', 'free_dictionary']), translation: 'chạy' };
    assert.deepEqual(mergeImported(existing, { type: 'dictionary', value: { ...refetched, sources: ['google_gtx'] } }, now), kept);
    assert.deepEqual(mergeImported(existing, { type: 'dictionary', value: refetched }, now), { status: 'put', entity: { type: 'dictionary', value: refetched } });
    const sameContentLater = entry('ran', at + 10, ['google_gtx', 'free_dictionary']);
    assert.deepEqual(mergeImported(existing, { type: 'dictionary', value: sameContentLater }, now), kept, 'the same content fetched later writes nothing');
    const reordered = Object.fromEntries(Object.entries(sameContentLater).reverse()) as typeof sameContentLater;
    assert.deepEqual(mergeImported(existing, { type: 'dictionary', value: reordered }, now), kept, 'the order of the fields does not count');
  });
});

describe('ignoreRulesFor', () => {
  const page = (url: string): PageRef => ({ kind: 'web', url, title: '' });
  const rule = (scope: IgnoreRule['scope'], value: string, extra: Partial<IgnoreRule> = {}): IgnoreRule => ({ scope, value, subdomains: false, ignored: true, rev, ...extra });

  test('a page rule matches every URL of that page that differs only by tracking parameters or the fragment', () => {
    const pageRule = rule('page', 'https://example.com/article?id=7&utm_source=feed');
    for (const url of [
      'https://example.com/article?id=7',
      'https://example.com/article?utm_medium=x&id=7&utm_campaign=y',
      'https://example.com/article?id=7&fbclid=abc',
      'https://example.com/article?gclid=1&id=7#comments',
    ]) assert.deepEqual(ignoreRulesFor([pageRule], page(url)), [pageRule], url);
    assert.deepEqual(ignoreRulesFor([pageRule], page('https://example.com/article?id=8')), []);
    assert.deepEqual(ignoreRulesFor([pageRule], page('https://example.com/article')), []);
  });

  test('a page rule for a PDF matches the file from any URL', () => {
    const pdfRule = rule('page', 'pdf:5f1c0a9e7b');
    const pdf = (url: string | null, fingerprint = '5f1c0a9e7b'): PageRef => ({ kind: 'pdf', fingerprint, url, title: '', pageIndex: 2 });
    assert.deepEqual(ignoreRulesFor([pdfRule], pdf('https://example.com/paper.pdf')), [pdfRule]);
    assert.deepEqual(ignoreRulesFor([pdfRule], pdf(null)), [pdfRule]);
    assert.deepEqual(ignoreRulesFor([pdfRule], pdf(null, 'other')), []);
  });

  test('a host rule matches the host, and subdomains only when asked', () => {
    const exact = rule('host', 'example.com');
    const withSubdomains = rule('host', 'example.com', { subdomains: true });
    assert.deepEqual(ignoreRulesFor([exact, withSubdomains], page('https://example.com/a')), [exact, withSubdomains]);
    assert.deepEqual(ignoreRulesFor([exact, withSubdomains], page('https://news.Example.com/a')), [withSubdomains]);
    assert.deepEqual(ignoreRulesFor([exact, withSubdomains], page('https://badexample.com/a')), []);
    assert.deepEqual(ignoreRulesFor([withSubdomains], { kind: 'pdf', fingerprint: 'f', url: 'https://cdn.example.com/x.pdf', title: '', pageIndex: 0 }), [withSubdomains]);
    assert.deepEqual(ignoreRulesFor([exact], { kind: 'pdf', fingerprint: 'f', url: null, title: '', pageIndex: 0 }), []);
    assert.deepEqual(ignoreRulesFor([exact], page('not a url')), []);
  });

  test('only rules with ignored: true count', () => {
    const off = rule('host', 'example.com', { ignored: false });
    const pageOff = rule('page', 'https://example.com/a', { ignored: false });
    assert.deepEqual(ignoreRulesFor([off, pageOff], page('https://example.com/a')), []);
  });
});

describe('bestPerPlace', () => {
  const item = (n: number, place: string, answered: boolean) => ({ id: id(n), placeKey: place as PlaceKey, answered });

  test('one lookup per place: the answered one, then the newest', () => {
    const items = [item(1, 'p', true), item(3, 'p', false), item(2, 'p', true), item(4, 'q', false), item(5, 'q', false), item(6, 'r', true)];
    const best = bestPerPlace(items);
    assert.deepEqual(best.map((x) => x.id).sort(), [id(2), id(5), id(6)]);
    assert.equal(new Set(best.map((x) => x.placeKey)).size, best.length);
  });

  test('three lookups at one place keep exactly one', () => {
    assert.deepEqual(bestPerPlace([item(1, 'p', false), item(2, 'p', false), item(3, 'p', false)]), [item(3, 'p', false)]);
    assert.deepEqual(bestPerPlace([]), []);
  });
});
