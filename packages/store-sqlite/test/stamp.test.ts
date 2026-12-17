import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VaultTx } from '@meng/core';
import type { ChangeBody, ChangeId, Entity, EntityFamily, LemmaKey, LoggedChange, Lookup, LookupId, Rev, Timestamp, UserId, WordKey, WordStatus } from '@meng/domain';
import { DIGEST_MODULUS, captureOf, deriveKeys, entityBytes, entityStamp, lemmaKey, newChangeId, refOf, wordKey } from '@meng/domain';
import { openSqliteStore } from '../src/index.ts';
import { T0, capture, lookupFor, rowsOf, signUp, tempFile } from './fixtures.ts';

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FAMILIES: EntityFamily[] = ['lookup', 'word', 'dictionary', 'ignore'];
const keyOf = (entity: Entity): string => JSON.stringify(refOf(entity));

class ExpectedVault {
  readonly entities = new Map<string, Entity>();
  readonly changes: LoggedChange[] = [];
  readonly raws = new Map<LookupId, string | null>();
  put(entity: Entity) { this.entities.set(keyOf(entity), entity); }
  digest(family: EntityFamily): number {
    return [...this.entities.values()].filter((entity) => refOf(entity).family === family)
      .reduce((sum, entity) => (sum + entityStamp(refOf(entity), entity.value.rev)) % DIGEST_MODULUS, 0);
  }
  bytes(): number {
    const raw = (entity: Entity): number => (entity.type === 'lookup' ? Buffer.byteLength(this.raws.get(entity.value.id) ?? '') : 0);
    return [...this.entities.values()].reduce((sum, entity) => sum + entityBytes(entity) + raw(entity), 0)
      + this.changes.reduce((sum, change) => sum + entityBytes(change), 0);
  }
  live(): Lookup[] {
    return [...this.entities.values()].flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));
  }
  holds(id: LookupId): boolean {
    return [...this.entities.values()].some((entity) => { const ref = refOf(entity); return ref.family === 'lookup' && ref.id === id; });
  }
}

const WORDS = ['run', 'ran', 'a_b', '50%', 'đi', 'été', 'walk', 'x'];
const SENTENCES = ['They ran home.', 'A sentence.', 'Một câu khác.', ''];
const STATUSES: WordStatus[] = ['learning', 'known', 'skipped'];

function step(vault: VaultTx, expected: ExpectedVault, everyLookup: Lookup[], pick: <T>(items: readonly T[]) => T, chance: () => number, at: Timestamp): void {
  const rev = (): Rev => vault.nextRev(at);
  const log = (body: ChangeBody) => {
    const change: LoggedChange = { id: newChangeId(at), at, ...body, actor: { kind: 'user', client: pick(['web', 'extension'] as const) } };
    vault.log(change);
    expected.changes.push(change);
  };
  const putLookup = (lookup: Lookup) => {
    const raw = chance() < 0.5 ? null : 'Nghĩa: chữ thô của câu trả lời';
    vault.putLookup(lookup, { keys: deriveKeys(captureOf(lookup)), raw, keptAt: lookup.capturedAt });
    expected.put({ type: 'lookup', value: lookup });
    expected.raws.set(lookup.id, raw);
    everyLookup.push(lookup);
  };
  const notHere = (): Lookup | null => {
    const other = everyLookup.length === 0 ? null : pick(everyLookup);
    return other === null || expected.holds(other.id) ? null : other;
  };
  const assign = (lookup: Lookup) => {
    vault.assignLookup(lookup.id, { lemma: lookup.lemma, hidden: lookup.hidden }, lookup.rev);
    expected.put({ type: 'lookup', value: lookup });
  };
  const live = expected.live();
  switch (pick(['draft', 'draft', 'status', 'hidden', 'lemma', 'rule', 'erase', 'erase-unknown', 'import-dictionary', 'import-word', 'import-rule', 'import-lookup', 'assign-elsewhere'] as const)) {
    case 'draft': {
      const text = chance() < 0.2 ? 'A passage, long enough to be one.' : pick(WORDS);
      putLookup(lookupFor(capture(text, pick(SENTENCES), undefined, at), rev(), { hidden: chance() < 0.2, answered: chance() < 0.7 }).lookup);
      return;
    }
    case 'status': {
      const lemma = lemmaKey(pick(WORDS));
      const status = pick(STATUSES);
      const word = { lemma, rev: rev(), status };
      vault.putWord(word);
      expected.put({ type: 'word', value: word });
      log({ kind: 'word.status', lemma, status });
      return;
    }
    case 'hidden': {
      if (live.length === 0) return;
      const lookup = pick(live);
      assign({ ...lookup, hidden: !lookup.hidden, rev: rev() });
      log({ kind: 'lookup.hidden', lookupId: lookup.id, hidden: !lookup.hidden });
      return;
    }
    case 'lemma': {
      const words = live.filter((lookup) => lookup.mode === 'word');
      if (words.length === 0) return;
      const lookup = pick(words);
      const lemma = lemmaKey(pick(WORDS));
      assign({ ...lookup, lemma, rev: rev() });
      log({ kind: 'lookup.lemma', lookupId: lookup.id, lemma });
      return;
    }
    case 'rule': {
      const rule = { scope: pick(['page', 'host'] as const), value: pick(['example.com', 'https://example.com/a?utm_source=x']), subdomains: chance() < 0.5, ignored: chance() < 0.7 };
      const stamped = { ...rule, rev: rev() };
      vault.putIgnoreRule(stamped);
      expected.put({ type: 'ignore', value: stamped });
      log({ kind: 'ignore.rule', ...rule });
      return;
    }
    case 'erase':
    case 'erase-unknown': {
      const id = live.length > 0 && chance() < 0.8 ? pick(live).id : (notHere()?.id ?? (`never-${Math.floor(chance() * 1e9)}` as LookupId));
      const tombstone = { id, rev: rev(), erasedAt: at };
      vault.eraseLookup(tombstone);
      expected.put({ type: 'lookup.erased', value: tombstone });
      log({ kind: 'lookup.erase', lookupId: id });
      return;
    }
    case 'import-dictionary': {
      const entry = {
        wordKey: wordKey(pick(WORDS)), rev: rev(), sources: [pick(['google_gtx', 'google_dict', 'a-source-from-a-newer-server'])],
        translation: chance() < 0.5 ? null : 'nghĩa', phonetic: null, senses: [{ pos: 'verb', terms: ['đi'] }], definitions: [], fetchedAt: at,
      };
      vault.putDictionary(entry);
      expected.put({ type: 'dictionary', value: entry });
      return;
    }
    case 'import-word': {
      const word = { lemma: lemmaKey(pick(WORDS)), rev: rev(), status: pick([...STATUSES, 'a-status-from-a-newer-server']) };
      vault.putWord(word);
      expected.put({ type: 'word', value: word });
      return;
    }
    case 'import-rule': {
      const rule = { scope: 'host' as const, value: pick(['news.example.org', 'example.com']), subdomains: false, ignored: true, rev: rev() };
      vault.putIgnoreRule(rule);
      expected.put({ type: 'ignore', value: rule });
      return;
    }
    case 'import-lookup': {
      const other = notHere();
      if (other !== null) putLookup({ ...other, rev: rev() });
      return;
    }
    case 'assign-elsewhere': {
      const other = notHere();
      if (other === null) return;
      assert.throws(() => vault.assignLookup(other.id, { lemma: other.lemma, hidden: !other.hidden }, rev()), /is missing/,
        'an id that only another account holds cannot be assigned here');
      return;
    }
  }
}

interface UserDigests { id: string; bytes: number; digest_lookup: number; digest_word: number; digest_dictionary: number; digest_ignore: number }
function recomputed(file: string, user: UserId): { digests: Record<EntityFamily, number>; bytes: number } {
  const sum = (stamps: number[]) => stamps.reduce((total, stamp) => (total + stamp) % DIGEST_MODULUS, 0);
  const lookups = rowsOf<{ id: string; rev: number; erased_at: number | null; hidden: number; lemma: string | null; facts: string | null; raw: string | null }>(
    file, 'SELECT id, rev, erased_at, hidden, lemma, facts, raw FROM lookups WHERE user_id = ?', user);
  const words = rowsOf<{ lemma: string; rev: number; status: string }>(file, 'SELECT lemma, rev, status FROM words WHERE user_id = ?', user);
  const dictionary = rowsOf<{ word_key: string; rev: number; entry: string }>(file, 'SELECT word_key, rev, entry FROM dictionary WHERE user_id = ?', user);
  const rules = rowsOf<{ scope: string; value: string; rev: number; subdomains: number; ignored: number }>(
    file, 'SELECT scope, value, rev, subdomains, ignored FROM ignore_rules WHERE user_id = ?', user);
  const changes = rowsOf<{ id: string; actor_client: string; at: number; body: string }>(file, 'SELECT id, actor_client, at, body FROM changes WHERE user_id = ?', user);
  const json = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  return {
    digests: {
      lookup: sum(lookups.map((row) => entityStamp({ family: 'lookup', id: row.id as LookupId }, row.rev as Rev))),
      word: sum(words.map((row) => entityStamp({ family: 'word', lemma: row.lemma as LemmaKey }, row.rev as Rev))),
      dictionary: sum(dictionary.map((row) => entityStamp({ family: 'dictionary', wordKey: row.word_key as WordKey }, row.rev as Rev))),
      ignore: sum(rules.map((row) => entityStamp({ family: 'ignore', scope: row.scope as 'page' | 'host', value: row.value }, row.rev as Rev))),
    },
    bytes: [
      ...lookups.map((row) => 128 + (row.erased_at !== null ? 0 : json({ ...JSON.parse(row.facts as string), rev: row.rev, hidden: row.hidden === 1, lemma: row.lemma }))
        + Buffer.byteLength(row.raw ?? '')),
      ...words.map((row) => 128 + json(row)),
      ...dictionary.map((row) => 128 + json({ ...JSON.parse(row.entry), wordKey: row.word_key, rev: row.rev })),
      ...rules.map((row) => 128 + json({ scope: row.scope, value: row.value, subdomains: row.subdomains === 1, ignored: row.ignored === 1, rev: row.rev })),
      ...changes.map((row) => 128 + json({ id: row.id, at: row.at, ...JSON.parse(row.body), actor: { kind: 'user', client: row.actor_client } })),
    ].reduce((total, size) => total + size, 0),
  };
}

test('after 200 random sequences of draft saves, changes, erases and imports, every stored fingerprint and size equals the recomputed one', () => {
  const { file, cleanup } = tempFile();
  let store = openSqliteStore(file);
  const accounts: Array<{ user: UserId; expected: ExpectedVault }> = [];
  const everyLookup: Lookup[] = [];
  for (let sequence = 0; sequence < 200; sequence++) {
    const next = mulberry32(sequence + 1);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
    const account = { user: signUp(store, `user-${sequence}`).user, expected: new ExpectedVault() };
    accounts.push(account);
    const steps = 5 + Math.floor(next() * 40);
    for (let i = 0; i < steps; i++) {
      const at = (T0 + sequence * 1000 + i) as Timestamp;
      store.write((tx) => {
        const vault = tx.vault(account.user);
        for (let n = 1 + Math.floor(next() * 3); n > 0; n--) step(vault, account.expected, everyLookup, pick, next, at);
      });
    }
    if (sequence % 50 === 49) {
      store.close();
      store = openSqliteStore(file);
    }
  }
  for (const [index, { user, expected }] of accounts.entries()) {
    const label = `sequence ${index}`;
    const [stored] = rowsOf<UserDigests>(file, 'SELECT * FROM users WHERE id = ?', user);
    const fromRows = recomputed(file, user);
    for (const family of FAMILIES) {
      assert.equal(stored[`digest_${family}`], expected.digest(family), `${label}: stored ${family} fingerprint equals the expected one`);
      assert.equal(fromRows.digests[family], expected.digest(family), `${label}: ${family} fingerprint recomputed from the rows equals the expected one`);
    }
    assert.equal(stored.bytes, expected.bytes(), `${label}: users.bytes equals the size of what the test wrote`);
    assert.equal(fromRows.bytes, expected.bytes(), `${label}: the size recomputed from the rows equals the expected one`);
    const head = store.write((tx) => tx.vault(user).head());
    assert.deepEqual(head.digests, Object.fromEntries(FAMILIES.map((family) => [family, expected.digest(family)])), `${label}: head`);
    const pulled = store.read.changedSince(user, 0 as Rev, 500).entities;
    assert.deepEqual(new Map(pulled.map((entity) => [keyOf(entity), entity])), expected.entities, `${label}: the rows read back are the entities written`);
  }
  store.close();
  cleanup();
});

test('a write that throws moves neither the fingerprint nor the size', () => {
  const { file, cleanup } = tempFile();
  const store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'learning' });
  });
  const before = rowsOf(file, 'SELECT * FROM users');
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'known' });
    vault.log({ id: 'c1' as ChangeId, at: T0, kind: 'word.status', lemma: lemmaKey('run'), status: 'known', actor: { kind: 'user', client: 'web' } });
    throw new Error('boom');
  }), /boom/);
  assert.deepEqual(rowsOf(file, 'SELECT * FROM users'), before);
  store.close();
  cleanup();
});
