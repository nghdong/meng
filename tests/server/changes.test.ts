import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Change, Entity, ImportEntity, ImportResult, Timestamp } from '@meng/domain';
import { DICTIONARY_SOURCES, lemmaKey, newLookupId, refOf, revOf, toImportEntity, wordKey } from '@meng/domain';
import { DAY_MS, T0, capture, change, contentOf, draft, lookupIn, openServer, vaultFor, wordAnswer } from './harness.ts';
import type { Server } from './harness.ts';

const keyOf = (entity: Entity): string => JSON.stringify(refOf(entity));
function seeded(server: Server) {
  const alice = server.signUp('alice');
  const vault = vaultFor(server, alice);
  const ran = capture('ran', 'The dog ran home.');
  const walked = capture('walked', 'She walked home.');
  const passage = capture('The dog ran home, and then it slept.', 'The dog ran home, and then it slept.');
  const pushed = vault.commitDrafts([draft(ran, 'reused'), draft(walked, 'reused', { answer: wordAnswer('đi bộ', 'walk') }), draft(passage, 'none')]);
  assert.deepEqual(pushed.verdicts.map((verdict) => verdict.status), ['saved', 'saved', 'saved']);
  return { alice, vault, ran, walked, passage };
}
const statuses = (results: Array<{ status: string; code?: unknown }>): string[] =>
  results.map((result) => ('code' in result ? `${result.status} ${String(result.code)}` : result.status));

describe('Test 27: a batch of changes', () => {
  test('sending the whole batch again, and each of its prefixes, gets duplicate for every change and writes nothing', () => {
    const server = openServer();
    const { alice, vault, ran, walked, passage } = seeded(server);
    const batch: Change[] = [
      change({ kind: 'word.status', lemma: lemmaKey('run'), status: 'known' }),
      change({ kind: 'lookup.hidden', lookupId: ran.id, hidden: true }),
      change({ kind: 'lookup.lemma', lookupId: walked.id, lemma: lemmaKey('stroll') }),
      change({ kind: 'word.status', lemma: lemmaKey('stroll'), status: 'skipped' }),
      change({ kind: 'ignore.rule', scope: 'host', value: 'example.com', subdomains: true, ignored: true }),
      change({ kind: 'word.status', lemma: lemmaKey('run'), status: 'known' }),
      change({ kind: 'lookup.erase', lookupId: passage.id }),
    ];
    const applied = vault.append(batch);
    assert.deepEqual(applied.results, batch.map(({ id }) => ({ id, status: 'applied' })));

    const after = contentOf(server, alice);
    const revs = applied.entities.map(revOf);
    assert.deepEqual(revs, [...revs].sort((a, b) => a - b));
    assert.equal(new Set(revs).size, revs.length);
    const held = new Map(after.entities.map((entity) => [keyOf(entity), entity]));
    const latest = new Map(applied.entities.map((entity) => [keyOf(entity), entity]));
    for (const [key, entity] of latest) assert.deepEqual(held.get(key), entity, 'the result holds what the vault now holds');
    const stroll = after.entities.find((entity) => entity.type === 'word' && entity.value.lemma === 'stroll');
    assert.ok(stroll?.type === 'word' && stroll.value.status === 'skipped', 'a change sees the word that the change before it created');
    assert.equal(lookupIn(after.entities, passage.id)?.type, 'lookup.erased');

    for (let length = batch.length; length >= 1; length--) {
      const prefix = batch.slice(0, length);
      assert.deepEqual(vault.append(prefix), { results: prefix.map(({ id }) => ({ id, status: 'duplicate' })), entities: [] });
      assert.deepEqual(contentOf(server, alice), after);
    }
  });

  test('a broken change in a batch is rejected, the others still apply, and a rejected change is not logged', () => {
    const server = openServer();
    const { alice, vault, ran, walked, passage } = seeded(server);
    assert.equal(vault.append([change({ kind: 'lookup.erase', lookupId: walked.id })]).results[0]?.status, 'applied');
    const batch: Change[] = [
      change({ kind: 'lookup.hidden', lookupId: ran.id, hidden: true }),
      change({ kind: 'lookup.hidden', lookupId: newLookupId(T0), hidden: true }),
      change({ kind: 'lookup.hidden', lookupId: walked.id, hidden: true }),
      change({ kind: 'lookup.lemma', lookupId: passage.id, lemma: lemmaKey('dog') }),
      change({ kind: 'word.status', lemma: lemmaKey('nothing'), status: 'known' }),
      change({ kind: 'ignore.rule', scope: 'page', value: 'https://example.com/a', subdomains: false, ignored: true }),
    ];
    const result = vault.append(batch);
    assert.deepEqual(statuses(result.results), ['applied', 'rejected not_found', 'rejected not_found', 'rejected invalid_request', 'rejected not_found', 'applied']);
    assert.deepEqual(result.entities.map((entity) => entity.type), ['lookup', 'ignore']);
    const after = contentOf(server, alice);
    assert.deepEqual(statuses(vault.append(batch).results), ['duplicate', 'rejected not_found', 'rejected not_found', 'rejected invalid_request', 'rejected not_found', 'duplicate']);
    assert.deepEqual(contentOf(server, alice), after);
  });
});

describe('a later lookup of a word', () => {
  test('a later lookup of a word the user marked known saves the lookup and leaves the word known', () => {
    const server = openServer();
    const { alice, vault } = seeded(server);
    assert.equal(vault.append([change({ kind: 'word.status', lemma: lemmaKey('run'), status: 'known' })]).results[0]?.status, 'applied');
    const later = capture('ran', 'They ran to the bus.', { kind: 'web', url: 'https://example.com/b', title: 'B' });
    assert.deepEqual(vault.commitDrafts([draft(later, 'explained')]).verdicts, [{ id: later.id, status: 'saved' }]);
    const run = contentOf(server, alice).entities.find((entity) => entity.type === 'word' && entity.value.lemma === 'run');
    assert.ok(run?.type === 'word');
    assert.equal(run.value.status, 'known');
  });

  test('an unanswered word lookup takes its lemma from the newest earlier lookup of the word', () => {
    const server = openServer();
    const { alice, vault } = seeded(server);
    const later = capture('ran', 'They ran to the bus.', { kind: 'web', url: 'https://example.com/b', title: 'B' });
    assert.equal(vault.commitDrafts([draft(later, 'none')]).verdicts[0]?.status, 'saved');
    const stored = lookupIn(contentOf(server, alice).entities, later.id);
    assert.equal(stored?.type === 'lookup' ? stored.value.lemma : null, 'run');
  });

  test('after the user moves a lookup to another lemma, an unanswered lookup of the same text gets that lemma', () => {
    const server = openServer();
    const { alice, vault, ran } = seeded(server);
    assert.equal(vault.append([change({ kind: 'lookup.lemma', lookupId: ran.id, lemma: lemmaKey('sprint') })]).results[0]?.status, 'applied');
    const later = capture('ran', 'They ran to the bus.', { kind: 'web', url: 'https://example.com/b', title: 'B' });
    assert.equal(vault.commitDrafts([draft(later, 'none')]).verdicts[0]?.status, 'saved');
    const stored = lookupIn(contentOf(server, alice).entities, later.id);
    assert.equal(stored?.type === 'lookup' ? stored.value.lemma : null, 'sprint');
  });
});

describe('importEntities', () => {
  test('a vault exported into another one lands whole, and importing it again writes nothing', () => {
    const server = openServer();
    const { alice, vault } = seeded(server);
    vault.append([
      change({ kind: 'word.status', lemma: lemmaKey('walk'), status: 'known' }),
      change({ kind: 'ignore.rule', scope: 'host', value: 'example.com', subdomains: false, ignored: true }),
    ]);
    const exported = contentOf(server, alice).entities.map(toImportEntity).filter((entity) => entity !== null);
    const bob = server.signUp('bob');
    const into = vaultFor(server, bob);
    const first = into.importEntities(exported);
    assert.deepEqual({ added: first.added, rejected: first.rejected }, { added: exported.length, rejected: [] });
    const landed = contentOf(server, bob);
    assert.deepEqual(landed.entities.map(toImportEntity).map((entity) => entity?.type), exported.map((entity) => entity.type));
    const again = into.importEntities([...exported].reverse());
    assert.deepEqual({ added: again.added, rejected: again.rejected }, { added: 0, rejected: [] });
    assert.deepEqual(new Set(again.entities.map(keyOf)), new Set(landed.entities.map(keyOf)));
    assert.deepEqual(contentOf(server, bob), landed);
  });

  test('a word lookup brings its learning word along, and a word lookup with no word in its text is invalid_request', () => {
    const server = openServer();
    const { alice } = seeded(server);
    const lookups = contentOf(server, alice).entities.map(toImportEntity).filter((entity): entity is Extract<ImportEntity, { type: 'lookup' }> =>
      entity?.type === 'lookup' && entity.value.mode === 'word');
    const ran = lookups[0];
    assert.ok(ran !== undefined);
    const bob = server.signUp('bob');
    const blank: ImportEntity = { type: 'lookup', value: { ...ran.value, id: newLookupId(T0), text: '...' } };
    const result = vaultFor(server, bob).importEntities([ran, blank]);
    assert.deepEqual(result.rejected, [{ index: 1, code: 'invalid_request' }]);
    assert.equal(result.added, 1);
    assert.deepEqual(result.entities.map((entity) => entity.type), ['lookup', 'word']);
    const word = result.entities[1];
    assert.ok(word?.type === 'word' && ran.value.lemma !== null && word.value.lemma === ran.value.lemma && word.value.status === 'learning');
  });
  test('a dictionary entry fetched later replaces the one held, an older one is kept, and a fetchedAt ahead of the server clock is clamped to it', () => {
    const server = openServer();
    const vault = vaultFor(server, server.signUp('alice'));
    const fetched = (at: number, translation: string): ImportEntity => ({
      type: 'dictionary', value: { wordKey: wordKey('run'), sources: [DICTIONARY_SOURCES[0]], translation, phonetic: null, senses: [], definitions: [], fetchedAt: at as Timestamp },
    });
    const held = (result: ImportResult): [number, string | null, number] => {
      const entity = result.entities[0];
      assert.ok(entity?.type === 'dictionary');
      return [result.added, entity.value.translation, entity.value.fetchedAt];
    };
    assert.deepEqual(held(vault.importEntities([fetched(T0 - 2 * DAY_MS, 'chạy')])), [1, 'chạy', T0 - 2 * DAY_MS]);
    assert.deepEqual(held(vault.importEntities([fetched(T0 - 3 * DAY_MS, 'cũ')])), [0, 'chạy', T0 - 2 * DAY_MS]);
    assert.deepEqual(held(vault.importEntities([fetched(T0 - DAY_MS, 'chạy bộ')])), [1, 'chạy bộ', T0 - DAY_MS]);
    assert.deepEqual(held(vault.importEntities([fetched(T0 + DAY_MS, 'tương lai')])), [1, 'tương lai', T0]);
    assert.deepEqual(held(vault.importEntities([fetched(T0 + 2 * DAY_MS, 'xa hơn')])), [0, 'tương lai', T0]);
    server.now = (T0 + DAY_MS) as Timestamp;
    assert.deepEqual(held(vault.importEntities([fetched(T0 + DAY_MS, 'mới')])), [1, 'mới', T0 + DAY_MS]);
  });
});
