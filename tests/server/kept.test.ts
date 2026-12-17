import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TRIM_PER_WRITE, createVault, pullPage } from '@meng/core';
import type { Capture, Entity, LookupId, Timestamp } from '@meng/domain';
import { newLookupId, toImportEntity } from '@meng/domain';
import { DAY_MS, QUOTA, T0, call, capture, change, contentOf, draft, lookupIn, openServer, userOf, vaultFor } from './harness.ts';

const live = (entities: Entity[]): LookupId[] => entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : [])).sort();
const erased = (entities: Entity[]): LookupId[] => entities.flatMap((entity) => (entity.type === 'lookup.erased' ? [entity.value.id] : [])).sort();
const ids = (sources: Capture[]): LookupId[] => sources.map((source) => source.id).sort();
const sentences = (count: number, from = 0): Capture[] => Array.from({ length: count }, (_, i) => capture(`w${from + i}`, `Sentence ${from + i}.`));

describe('Test 36: an account keeps its newest lookups', () => {
  test('past the cap, each saved draft erases the oldest lookup, hidden ones included, and the pull carries the tombstones', () => {
    const server = openServer({ lookupsKept: 3 });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const sources = sentences(5);
    const [first, second, ...rest] = sources;
    assert.ok(first !== undefined && second !== undefined);
    vault.commitDrafts([draft(first, 'none')]);
    assert.equal(vault.append([change({ kind: 'lookup.hidden', lookupId: first.id, hidden: true })]).results[0]?.status, 'applied');
    for (const source of [second, ...rest]) {
      const pushed = vault.commitDrafts([draft(source, 'none')]);
      assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
      assert.ok(pushed.entities.every((entity) => entity.type !== 'lookup.erased'), 'a write answers only for what it was asked');
    }
    const { entities } = contentOf(server, alice);
    assert.deepEqual(live(entities), ids(rest));
    assert.deepEqual(erased(entities), ids([first, second]));
    const page = pullPage(server.store.read, userOf(alice), null, 500);
    assert.deepEqual(erased(page.entities), ids([first, second]));
    assert.ok(entities.some((entity) => entity.type === 'word' && entity.value.lemma === 'w0'), 'the word of an erased lookup stays');
  });

  test('a pushed draft counts from when it was made, so old guest drafts do not push out newer lookups, and a clock ahead counts as now', () => {
    const server = openServer({ lookupsKept: 2, quota: { ...QUOTA, personalPerDay: 10, projectPerMonth: 10 } });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const made = (text: string, at: number): Capture => ({ ...capture(text, `${text}.`), capturedAt: at as Timestamp, id: newLookupId(at as Timestamp) });
    server.now = (T0 + 10 * DAY_MS) as Timestamp;
    const own = [made('one', server.now - 2), made('two', server.now - 1)];
    for (const source of own) assert.equal(call(server, alice, source).outcome?.kind, 'answered');
    const guest = [made('old', T0), made('older', T0 - DAY_MS)];
    assert.deepEqual(vault.commitDrafts(guest.map((source) => draft(source, 'none'))).verdicts.map((verdict) => verdict.status), ['saved', 'saved']);
    assert.deepEqual(live(contentOf(server, alice).entities), ids(own), 'drafts made before the account\'s lookups go first');
    assert.deepEqual(erased(contentOf(server, alice).entities), ids(guest));

    const ahead = made('soon', T0 + 365 * DAY_MS);
    vault.commitDrafts([draft(ahead, 'none')]);
    assert.deepEqual(live(contentOf(server, alice).entities), ids([own[1] ?? assert.fail(), ahead]));
    server.now = (server.now + 1_000) as Timestamp;
    const next = made('next', server.now);
    vault.commitDrafts([draft(next, 'none')]);
    assert.deepEqual(live(contentOf(server, alice).entities), ids([ahead, next]), 'a clock a year ahead holds no place past the moment it arrived');
    server.now = (server.now + 1_000) as Timestamp;
    vault.commitDrafts([draft(made('last', server.now), 'none')]);
    assert.equal(lookupIn(contentOf(server, alice).entities, ahead.id)?.type, 'lookup.erased');
    const again = vault.commitDrafts([draft(guest[0] ?? assert.fail(), 'none')]);
    assert.equal(again.entities[0]?.type, 'lookup.erased', 'sending an erased lookup again does not bring it back');
  });

  test('a quota lookup counts from when the server ran it, so a device clock far behind does not lose it', () => {
    const server = openServer({ lookupsKept: 2, quota: { ...QUOTA, personalPerDay: 10, projectPerMonth: 10 } });
    const alice = server.signUp('alice');
    server.now = (T0 + 400 * DAY_MS) as Timestamp;
    const sources = sentences(3);
    for (const source of sources.slice(0, 2)) {
      assert.equal(call(server, alice, source).outcome?.kind, 'answered');
      server.now = (server.now + 1_000) as Timestamp;
    }
    const behind: Capture = { ...(sources[2] ?? assert.fail()), capturedAt: (T0 - 300 * DAY_MS) as Timestamp };
    assert.equal(call(server, alice, behind).outcome?.kind, 'answered');
    assert.deepEqual(live(contentOf(server, alice).entities), ids(sources.slice(1)));
  });

  test('a quota lookup trims too', () => {
    const server = openServer({ lookupsKept: 2, quota: { ...QUOTA, personalPerDay: 10, projectPerMonth: 10 } });
    const alice = server.signUp('alice');
    const sources = sentences(4);
    for (const source of sources) assert.equal(call(server, alice, source).outcome?.kind, 'answered');
    assert.deepEqual(live(contentOf(server, alice).entities), ids(sources.slice(2)));
    assert.deepEqual(erased(contentOf(server, alice).entities), ids(sources.slice(0, 2)));
  });

  test('an import trims, and the tombstone of an erased lookup keeps its file copy out', () => {
    const files = openServer();
    const writer = files.signUp('writer');
    const sources = sentences(4);
    vaultFor(files, writer).commitDrafts(sources.map((source) => draft(source, 'none')));
    const file = contentOf(files, writer).entities.flatMap((entity) => {
      const copy = entity.type === 'lookup' ? toImportEntity(entity) : null;
      return copy === null ? [] : [copy];
    });
    assert.equal(file.length, 4);

    const server = openServer({ lookupsKept: 2 });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    assert.deepEqual(vault.importEntities(file).rejected, []);
    assert.deepEqual(live(contentOf(server, alice).entities), ids(sources.slice(2)));
    const again = vault.importEntities(file);
    assert.equal(again.added, 0, 'each tombstone wins over the file');
    assert.deepEqual(erased(contentOf(server, alice).entities), ids(sources.slice(0, 2)));
  });

  test(`a vault far over the cap shrinks by at most ${TRIM_PER_WRITE} lookups a write`, () => {
    const server = openServer({ lookupsKept: 2 });
    const alice = server.signUp('alice');
    const keepAll = createVault(server.store, { owner: userOf(alice), actor: alice.actor }, server.deps.clock, { ...server.deps, lookupsKept: 0 });
    const old = sentences(TRIM_PER_WRITE + 10);
    for (let i = 0; i < old.length; i += 50) keepAll.commitDrafts(old.slice(i, i + 50).map((source) => draft(source, 'none')));
    assert.equal(live(contentOf(server, alice).entities).length, old.length);

    const vault = vaultFor(server, alice);
    vault.commitDrafts(sentences(1, old.length).map((source) => draft(source, 'none')));
    assert.equal(erased(contentOf(server, alice).entities).length, TRIM_PER_WRITE);
    vault.commitDrafts(sentences(1, old.length + 1).map((source) => draft(source, 'none')));
    assert.equal(live(contentOf(server, alice).entities).length, 2);
  });

  test('with no cap, every lookup stays', () => {
    const server = openServer({ lookupsKept: 0 });
    const alice = server.signUp('alice');
    const sources = sentences(5);
    vaultFor(server, alice).commitDrafts(sources.map((source) => draft(source, 'none')));
    assert.deepEqual(live(contentOf(server, alice).entities), ids(sources));
  });
});
