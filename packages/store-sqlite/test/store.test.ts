import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { test } from 'node:test';
import type { VaultTx } from '@meng/core';
import type { Capture, ChangeId, GrantId, GuestId, LedgerEntry, LookupId, Rev, Timestamp } from '@meng/domain';
import { decideRecall, deriveKeys, entityBytes, entityStamp, lemmaKey, wordKey } from '@meng/domain';
import { openSqliteStore } from '../src/index.ts';
import { T0, capture, lookupFor, rowsOf, signUp, tempFile, withStore } from './fixtures.ts';

const count = (file: string, table: string) => rowsOf<{ n: number }>(file, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;
const ledgerEntry = (lookupId: string, principal: LedgerEntry['principal'], payer: 'byok' | 'personal_quota' = 'personal_quota'): LedgerEntry => ({
  lookupId: lookupId as LookupId, at: T0, day: '2026-11-22', principal, contract: 'word@1', outcome: 'completed', units: 1,
  receipt: { payer, provider: 'anthropic', model: 'haiku', usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 7 },
});

test('work that throws after two inserts leaves no row behind', () => withStore((store, file) => {
  const alice = signUp(store, 'alice');
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'learning' });
    tx.ledger.insert(ledgerEntry('L1', { kind: 'user', quota: alice.quota }));
    throw new Error('boom');
  }), /boom/);
  assert.equal(count(file, 'words'), 0);
  assert.equal(count(file, 'ledger'), 0);
  assert.deepEqual(rowsOf(file, 'SELECT rev, bytes, digest_word FROM users'), [{ rev: 0, bytes: 0, digest_word: 0 }]);
}));

test('work that returns a thenable makes write throw, and nothing it wrote stays, before or after its await', async () => {
  const { file, cleanup } = tempFile();
  const store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  let late: Promise<void> = Promise.resolve();
  const work = async (tx: Parameters<Parameters<typeof store.write>[0]>[0]) => {
    tx.vault(alice.user).putWord({ lemma: lemmaKey('run'), rev: tx.vault(alice.user).nextRev(T0), status: 'learning' });
    await null;
    tx.vault(alice.user).putWord({ lemma: lemmaKey('walk'), rev: (T0 + 5) as Rev, status: 'learning' });
  };
  assert.throws(() => store.write((tx) => { late = work(tx); return late as never; }), /thenable/);
  await assert.rejects(late, /already ended/);
  assert.equal(count(file, 'words'), 0);
  assert.throws(() => store.write((tx) => {
    tx.vault(alice.user).putWord({ lemma: lemmaKey('run'), rev: tx.vault(alice.user).nextRev(T0), status: 'learning' });
    return { then() {} } as never;
  }), /thenable/, 'a thenable that is not a Promise is refused too');
  assert.equal(count(file, 'words'), 0);
  store.close();
  cleanup();
});

test('rev rises in commit order, is never below the clock, and a lower rev is refused', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const revs: number[] = [];
  for (let i = 0; i < 20; i++) {
    revs.push(store.write((tx) => {
      const vault = tx.vault(alice.user);
      const rev = vault.nextRev((T0 - 1000 + i) as Timestamp);
      vault.putWord({ lemma: lemmaKey(`w${i % 5}`), rev, status: 'learning' });
      return rev;
    }));
  }
  assert.ok(revs[0] >= T0 - 1000, 'the first rev is not below the clock');
  assert.deepEqual(revs, [...revs].sort((a, b) => a - b));
  assert.equal(new Set(revs).size, revs.length);
  const pulled = store.read.changedSince(alice.user, 0 as Rev, 500);
  assert.deepEqual(pulled.entities.map((entity) => entity.value.rev), revs.slice(-5));
  assert.equal(pulled.head.rev, revs.at(-1));
  assert.throws(() => store.write((tx) => tx.vault(alice.user).putWord({ lemma: lemmaKey('late'), rev: revs[3] as Rev, status: 'known' })), /not above the vault head/);
  assert.equal(store.read.changedSince(alice.user, revs.at(-1) as Rev, 500).entities.length, 0);
}));

test('a write path refuses a rev not above the head before it writes, so work that catches the refusal keeps nothing of it', () => withStore((store, file) => {
  const alice = signUp(store, 'alice');
  const saved = store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(capture('ran', 'They ran home.'), vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: 'raw', keptAt: lookup.capturedAt });
    vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'learning' });
    return lookup;
  });
  const fresh = lookupFor(capture('walk', 'We walk.'), 0 as Rev);
  const attempts: Record<string, (vault: VaultTx, rev: Rev) => void> = {
    putLookup: (vault, rev) => vault.putLookup({ ...fresh.lookup, rev }, { keys: fresh.keys, raw: 'raw', keptAt: fresh.lookup.capturedAt }),
    assignLookup: (vault, rev) => vault.assignLookup(saved.id, { lemma: lemmaKey('walk'), hidden: true }, rev),
    eraseLookup: (vault, rev) => vault.eraseLookup({ id: saved.id, rev, erasedAt: T0 }),
    putWord: (vault, rev) => vault.putWord({ lemma: lemmaKey('walk'), rev, status: 'known' }),
    putDictionary: (vault, rev) => vault.putDictionary({
      wordKey: wordKey('walk'), rev, sources: ['google_gtx'], translation: 'đi bộ', phonetic: null, senses: [], definitions: [], fetchedAt: T0,
    }),
    putIgnoreRule: (vault, rev) => vault.putIgnoreRule({ scope: 'host', value: 'example.com', subdomains: false, ignored: true, rev }),
  };
  const everything = () => ['users', 'lookups', 'words', 'dictionary', 'ignore_rules', 'changes'].map((table) => rowsOf(file, `SELECT * FROM ${table}`));
  const before = everything();
  for (const [name, attempt] of Object.entries(attempts)) {
    for (const below of [0, 1]) {
      const refusal = store.write((tx) => {
        const vault = tx.vault(alice.user);
        try {
          attempt(vault, (vault.head().rev - below) as Rev);
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      });
      assert.match(String(refusal), /not above the vault head/, `${name} at the head minus ${below} is refused`);
      assert.deepEqual(everything(), before, `${name} at the head minus ${below} leaves every row, the head and the fingerprints as they were`);
    }
  }
}));

test('related returns exactly the lookups of the same word or place, with _ and % taken literally', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const sentence = 'One sentence for every word.';
  const words = ['a_b', 'axb', 'a%b', 'aqqb', '5%0', '5x0', '500', 'run', 'runner', 'r_n'];
  const saved = new Map<string, LookupId>();
  for (const text of words) {
    store.write((tx) => {
      const vault = tx.vault(alice.user);
      const { lookup, keys } = lookupFor(capture(text, sentence), vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
      saved.set(text, lookup.id);
    });
  }
  const erased = capture('a_b', 'Another sentence.');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(erased, vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
    vault.eraseLookup({ id: lookup.id, rev: vault.nextRev(T0), erasedAt: T0 });
  });
  for (const text of words) {
    const probe = { ...capture(text, 'A sentence nobody looked up in.', { kind: 'web', url: 'https://example.com/other', title: 'B' }), anchor: null };
    const keys = deriveKeys(probe);
    assert.equal(keys.mode, 'word');
    const found = store.write((tx) => tx.vault(alice.user).related(keys));
    assert.deepEqual(found.map((candidate) => candidate.id), [saved.get(text)], `related(${text})`);
    assert.equal(found[0].keys.mode === 'word' && found[0].keys.wordKey, wordKey(text));
    assert.equal(found[0].answer?.kind, 'word');
  }
  const samePlace = deriveKeys({ ...capture('a_b', sentence), id: 'someone-else' as LookupId });
  assert.deepEqual(store.write((tx) => tx.vault(alice.user).related(samePlace)).map((candidate) => candidate.id), [saved.get('a_b')]);
  const selection = { exact: 'ran home', prefix: 'They ran', suffix: '' };
  const atPlace = { ...capture('ran', 'They ran home fast.'), anchor: selection };
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(atPlace, vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
  });
  const otherWord = deriveKeys({ ...capture('home', 'They ran home fast.'), anchor: selection });
  assert.ok(otherWord.mode === 'word' && otherWord.wordKey !== wordKey('ran') && otherWord.placeKey === deriveKeys(atPlace).placeKey);
  assert.deepEqual(store.write((tx) => tx.vault(alice.user).related(otherWord)).map((candidate) => candidate.id), [atPlace.id],
    'a lookup at the same place is related even when its word differs');
  const passage = capture('A whole passage, with a comma and a full stop.', 'A whole passage, with a comma and a full stop.');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(passage, vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: 'raw text', keptAt: lookup.capturedAt });
  });
  const again = deriveKeys({ ...passage, page: { kind: 'web', url: 'https://example.com/other', title: 'B' } });
  const found = store.write((tx) => tx.vault(alice.user).related(again));
  assert.deepEqual(found.map((candidate) => candidate.keys.mode), ['passage']);
}));

test('related returns at most BATCH.page live lookups, half of them per half, the ones with the newest rev', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const selection = { exact: 'the spot', prefix: 'At', suffix: '' };
  const place = { kind: 'web', url: 'https://example.com/place', title: 'P' } as const;
  const byRev = (saved: Array<{ id: LookupId; rev: Rev }>) => [...saved].sort((a, b) => b.rev - a.rev).slice(0, 250).map((lookup) => lookup.id).sort();
  const { sameWord, samePlace } = store.write((tx) => {
    const vault = tx.vault(alice.user);
    const save = (source: Capture) => {
      const { lookup, keys } = lookupFor(source, vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
      return { id: lookup.id, rev: lookup.rev };
    };
    const word = Array.from({ length: 600 }, (_, i) =>
      save(capture('run', 'They run.', { kind: 'web', url: `https://example.com/w${i}`, title: 'W' }, (T0 - i) as Timestamp)));
    const oldest = word[0];
    oldest.rev = vault.nextRev(T0);
    vault.assignLookup(oldest.id, { lemma: lemmaKey('run'), hidden: false }, oldest.rev);
    const at = Array.from({ length: 600 }, (_, i) => save({ ...capture(`w${i}`, 'At the spot.', place, (T0 - i) as Timestamp), anchor: selection }));
    vault.eraseLookup({ id: at[at.length - 1].id, rev: vault.nextRev(T0), erasedAt: T0 });
    return { sameWord: word, samePlace: at.slice(0, -1) };
  });
  const related = (source: Capture) => store.write((tx) => tx.vault(alice.user).related(deriveKeys(source))).map((candidate) => candidate.id).sort();
  const elsewhere = { kind: 'web', url: 'https://example.com/elsewhere', title: 'E' } as const;
  assert.deepEqual(related(capture('run', 'They run.', elsewhere)), byRev(sameWord), 'the 250 lookups of one word with the newest rev, an old one assigned since included');
  assert.deepEqual(related({ ...capture('unseen', 'At the spot.', place), anchor: selection }), byRev(samePlace), 'the 250 live lookups at one place with the newest rev');
  const both = related({ ...capture('run', 'At the spot.', place), anchor: selection });
  assert.deepEqual(both, [...byRev(sameWord), ...byRev(samePlace)].sort(), 'each half has its own cap');
  assert.equal(both.length, 500, 'the two halves together return BATCH.page lookups');
}));

test('a same-word, same-sentence lookup is reused only while it is among the newest 250 lookups of that word', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const page = (name: string) => ({ kind: 'web', url: `https://example.com/${name}`, title: name }) as const;
  const save = (source: Capture) => store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(source, vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
    return lookup.id;
  });
  const old = save(capture('run', 'They run fast.', page('first')));
  for (let i = 0; i < 249; i++) save(capture('run', `They run lap ${i}.`, page(`lap${i}`)));
  const query = deriveKeys(capture('run', 'They run fast.', page('again')));
  const recall = () => {
    const candidates = store.write((tx) => tx.vault(alice.user).related(query));
    return { seen: candidates.some((candidate) => candidate.id === old), recall: decideRecall(candidates, query, { force: false, aiAvailable: true }) };
  };
  const inside = recall();
  assert.equal(inside.seen, true, 'with 249 newer lookups of the word, the old one is a candidate');
  assert.equal(inside.recall.kind === 'reuse' && inside.recall.from, old, 'and its answer is copied without an AI call');
  save(capture('run', 'They run lap 249.', page('lap249')));
  const outside = recall();
  assert.equal(outside.seen, false, 'with 250 newer lookups of the word, the old one is outside the window');
  assert.deepEqual(outside.recall, { kind: 'none' }, 'so the new lookup calls AI');
}));

test('assignLookup moves only lemma, hidden and rev, and putLookup never writes over an id that has a row', () => withStore((store, file) => {
  const alice = signUp(store, 'alice');
  const { lookup, keys } = store.write((tx) => {
    const vault = tx.vault(alice.user);
    const made = lookupFor(capture('ran', 'They ran home.'), vault.nextRev(T0));
    vault.putLookup(made.lookup, { keys: made.keys, raw: 'the raw answer', keptAt: made.lookup.capturedAt });
    return made;
  });
  assert.ok(lookup.mode === 'word');
  const kept = () => rowsOf(file, 'SELECT id, erased_at, mode, captured_at, page_key, place_key, spot_key, facts, raw FROM lookups');
  const before = kept();
  const assigned = store.write((tx) => {
    const vault = tx.vault(alice.user);
    const rev = vault.nextRev(T0);
    vault.assignLookup(lookup.id, { lemma: lemmaKey('run'), hidden: true }, rev);
    return { ...lookup, lemma: lemmaKey('run'), hidden: true, rev };
  });
  assert.deepEqual(kept(), before, 'facts, raw and the key columns survive');
  assert.deepEqual(rowsOf(file, 'SELECT rev, lemma, hidden FROM lookups'), [{ rev: assigned.rev, lemma: 'run', hidden: 1 }]);
  assert.deepEqual(store.write((tx) => tx.vault(alice.user).lookup(lookup.id)), assigned);
  assert.deepEqual(rowsOf(file, 'SELECT rev, digest_lookup, bytes FROM users'), [{
    rev: assigned.rev, digest_lookup: entityStamp({ family: 'lookup', id: lookup.id }, assigned.rev), bytes: entityBytes({ type: 'lookup', value: assigned }) + Buffer.byteLength('the raw answer'),
  }]);

  const everything = () => ['users', 'lookups'].map((table) => rowsOf(file, `SELECT * FROM ${table}`));
  const unchanged = everything();
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putLookup({ ...lookup, rev: vault.nextRev(T0) }, { keys, raw: null, keptAt: lookup.capturedAt });
  }), /already has a live row/);
  assert.deepEqual(everything(), unchanged);

  const passage = store.write((tx) => {
    const vault = tx.vault(alice.user);
    const made = lookupFor(capture('A whole passage, with a comma.', 'A whole passage, with a comma.'), vault.nextRev(T0));
    vault.putLookup(made.lookup, { keys: made.keys, raw: null, keptAt: made.lookup.capturedAt });
    return made.lookup;
  });
  const withPassage = everything();
  for (const [id, lemma, refusal] of [[lookup.id, null, /word mode: it needs a lemma/], [passage.id, lemmaKey('run'), /passage mode: it has no lemma/]] as const) {
    store.write((tx) => {
      const vault = tx.vault(alice.user);
      assert.throws(() => vault.assignLookup(id, { lemma, hidden: false }, vault.nextRev(T0)), refusal);
    });
    assert.deepEqual(everything(), withPassage, 'a lemma that breaks the mode of the row changes no row');
  }

  const tombstone = store.write((tx) => {
    const stone = { id: lookup.id, rev: tx.vault(alice.user).nextRev(T0), erasedAt: T0 };
    tx.vault(alice.user).eraseLookup(stone);
    return stone;
  });
  assert.deepEqual(rowsOf(file, 'SELECT * FROM lookups WHERE id = ?', lookup.id), [{
    user_id: alice.user, id: lookup.id, rev: tombstone.rev, erased_at: T0, mode: null, lemma: null, hidden: null, captured_at: null,
    page_key: null, place_key: null, spot_key: null, facts: null, raw: null, kept_at: null,
  }], 'erasing a row that had raw, a lemma and hidden leaves no content column');
  assert.deepEqual(rowsOf(file, 'SELECT bytes FROM users'), [{ bytes: 128 + entityBytes({ type: 'lookup', value: passage }) }],
    'erasing gives back the row and its raw, and the tombstone keeps 128');
  const erased = everything();
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.assignLookup(lookup.id, { lemma: null, hidden: false }, vault.nextRev(T0));
  }), /is erased/);
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.assignLookup('never-saved' as LookupId, { lemma: null, hidden: false }, vault.nextRev(T0));
  }), /is missing/);
  assert.throws(() => store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putLookup({ ...lookup, rev: vault.nextRev(T0) }, { keys, raw: null, keptAt: lookup.capturedAt });
  }), /already has a tombstone/);
  assert.deepEqual(everything(), erased);
}));

test('deleting an account empties every vault table for it, keeps ledger, funds and usage_daily, and adds one to its closed count', () => withStore((store, file) => {
  const alice = signUp(store, 'alice');
  const bob = signUp(store, 'bob');
  for (const account of [alice, bob]) {
    store.write((tx) => {
      const vault = tx.vault(account.user);
      const { lookup, keys } = lookupFor(capture('run', 'They run home.'), vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: 'raw', keptAt: lookup.capturedAt });
      vault.eraseLookup({ id: `${account.user}-erased` as LookupId, rev: vault.nextRev(T0), erasedAt: T0 });
      vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'learning' });
      vault.putDictionary({
        wordKey: wordKey('run'), rev: vault.nextRev(T0), sources: ['google_gtx'], translation: 'chạy', phonetic: null, senses: [], definitions: [], fetchedAt: T0,
      });
      vault.putIgnoreRule({ scope: 'host', value: 'example.com', subdomains: true, ignored: true, rev: vault.nextRev(T0) });
      vault.log({ id: `${account.user}-c1` as ChangeId, at: T0, kind: 'word.status', lemma: lemmaKey('run'), status: 'known', actor: { kind: 'user', client: 'web' } });
      tx.accounts.createGrant({ id: `${account.user}-g` as GrantId, user: account.user, client: 'extension', agent: null, createdAt: T0, lastUsedAt: T0, revokedAt: null }, `${account.user}-hash`);
      tx.ledger.insert(ledgerEntry(`${account.user}-L`, { kind: 'user', quota: account.quota }));
      tx.ledger.add({ owner: `q_${account.quota}`, period: '2026-11-22' }, 1);
    });
  }
  store.write((tx) => {
    tx.ledger.insert(ledgerEntry('guest-L', { kind: 'guest', guest: 'g1' as GuestId }));
    tx.ledger.add({ owner: 'pool', period: '2026-11-22' }, 1);
    tx.ledger.addGuestUsage('2026-11-22', 'anthropic', 'haiku', { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
  });
  const kept = (table: string) => JSON.stringify(rowsOf(file, `SELECT * FROM ${table} ORDER BY 1, 2`));
  const before = { ledger: kept('ledger'), funds: kept('funds'), usage: kept('usage_daily') };
  assert.deepEqual([count(file, 'ledger'), count(file, 'funds'), count(file, 'usage_daily')], [3, 3, 1]);

  store.write((tx) => tx.accounts.deleteUser(bob.user));
  assert.deepEqual({ ledger: kept('ledger'), funds: kept('funds'), usage: kept('usage_daily') }, before, 'the first deletion keeps ledger, funds and usage_daily');
  assert.deepEqual(rowsOf(file, 'SELECT * FROM closed_accounts'), [{ quota_key: bob.quota, count: 1 }]);

  store.write((tx) => tx.accounts.deleteUser(alice.user));

  for (const table of ['users', 'identities', 'grants', 'lookups', 'words', 'dictionary', 'ignore_rules', 'changes']) {
    assert.equal(count(file, table), 0, `${table} keeps no row of a deleted account`);
  }
  assert.equal(kept('ledger'), before.ledger);
  assert.equal(kept('funds'), before.funds);
  assert.equal(kept('usage_daily'), before.usage);
  assert.equal(count(file, 'ledger'), 3);
  assert.deepEqual(rowsOf(file, 'SELECT * FROM closed_accounts ORDER BY quota_key'),
    [{ quota_key: alice.quota, count: 1 }, { quota_key: bob.quota, count: 1 }].sort((a, b) => (a.quota_key < b.quota_key ? -1 : 1)));
  assert.equal(store.read.account(alice.user), null);
  assert.equal(store.read.grantBySecret(`${alice.user}-hash`), null);

  const again = signUp(store, 'alice');
  assert.notEqual(again.user, alice.user, 'an account made after a deletion gets a new id');
  assert.equal(again.quota, alice.quota);
  store.write((tx) => tx.accounts.deleteUser(again.user));
  assert.deepEqual(rowsOf(file, 'SELECT count FROM closed_accounts WHERE quota_key = ?', alice.quota), [{ count: 2 }]);
}));

test('signing in again finds the account, and an account the server lost comes back under its old id', () => withStore((store, file) => {
  const first = signUp(store, 'carol');
  assert.deepEqual(signUp(store, 'carol'), first);
  const db = new Database(file);
  db.exec('PRAGMA foreign_keys = ON; DELETE FROM users;');
  db.close();
  assert.equal(store.read.account(first.user), null);
  assert.equal(signUp(store, 'carol').user, first.user);
}));

test('changedSince pages by rev with the head of the same snapshot, and exportPage gives every live entity once, by key', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    vault.putWord({ lemma: lemmaKey('run'), rev: vault.nextRev(T0), status: 'learning' });
    for (const text of ['b', 'a', 'c']) {
      const { lookup, keys } = lookupFor(capture(text, `Say ${text}.`), vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
    }
    vault.eraseLookup({ id: 'erased' as LookupId, rev: vault.nextRev(T0), erasedAt: T0 });
    vault.putWord({ lemma: lemmaKey('go'), rev: vault.nextRev(T0), status: 'learning' });
    vault.putDictionary({ wordKey: wordKey('go'), rev: vault.nextRev(T0), sources: ['google_gtx'], translation: 'đi', phonetic: null, senses: [], definitions: [], fetchedAt: T0 });
    for (const [scope, value] of [['page', 'https://a.example/x'], ['host', 'a.example'], ['host', 'b.example']] as const) {
      vault.putIgnoreRule({ scope, value, subdomains: false, ignored: true, rev: vault.nextRev(T0) });
    }
  });
  const all = store.read.changedSince(alice.user, 0 as Rev, 500);
  assert.equal(all.entities.length, 10);
  const revs = all.entities.map((entity) => entity.value.rev);
  assert.deepEqual(revs, [...revs].sort((a, b) => a - b), 'changedSince returns entities by rev, across families');
  assert.equal(all.entities[0].type, 'word');
  const everyExport = store.read.exportPage(alice.user, null, 500);
  assert.deepEqual(everyExport.entities.map((entity) => entity.type), ['lookup', 'lookup', 'lookup', 'word', 'word', 'dictionary', 'ignore', 'ignore', 'ignore']);
  assert.ok(everyExport.entities.every((entity) => !('rev' in entity.value)), 'an exported entity carries no rev');
  for (let limit = 1; limit <= 4; limit++) {
    const pulled = [];
    for (let after = 0 as Rev; ;) {
      const page = store.read.changedSince(alice.user, after, limit);
      assert.ok(page.entities.length <= limit);
      assert.deepEqual(page.head, all.head);
      if (page.entities.length === 0) break;
      pulled.push(...page.entities);
      after = page.entities[page.entities.length - 1].value.rev;
    }
    assert.deepEqual(pulled, all.entities, `changedSince in pages of ${limit}`);
    const exported = [];
    let cursor: string | null = null;
    do {
      const page = store.read.exportPage(alice.user, cursor, limit);
      assert.ok(page.entities.length <= limit);
      assert.equal(page.complete, true);
      exported.push(...page.entities);
      cursor = page.next;
    } while (cursor !== null);
    assert.deepEqual(exported, everyExport.entities, `exportPage in pages of ${limit}`);
  }
  assert.throws(() => store.read.exportPage(alice.user, '["nope"]', 5), { code: 'invalid_request', message: /invalid export cursor/ });
  assert.throws(() => store.read.exportPage(alice.user, 'not json', 5), { code: 'invalid_request', message: /invalid export cursor/ });
}));

test('the ledger, the counters, guest usage, funds and budget read back what was written', () => withStore((store, file) => {
  const alice = signUp(store, 'alice');
  const quota = { guestLifetime: 10, anonymousPoolPerDay: 1000, personalPerDay: 30, projectPerMonth: 20000, weights: { word: 1, passage: 3 } };
  const user = { kind: 'user', quota: alice.quota } as const;
  const guest = { kind: 'guest', guest: 'g1' as GuestId } as const;
  const guestEntry = ledgerEntry('G1', guest);
  store.write((tx) => {
    tx.ledger.insert({ ...ledgerEntry('L1', user), outcome: 'reserved', units: 3 });
    tx.ledger.insert(ledgerEntry('L2', user, 'byok'));
    tx.ledger.insert({ ...guestEntry, receipt: { ...guestEntry.receipt, payer: 'anonymous_pool', costMicroUsd: null } });
    tx.ledger.add({ owner: `q_${alice.quota}`, period: '2026-11-22' }, 3);
    tx.ledger.add({ owner: 'g_g1', period: 'lifetime' }, 1);
    tx.ledger.add({ owner: 'project', period: '2026-11' }, 4);
    tx.ledger.add({ owner: 'pool', period: '2026-11-22' }, 1);
    tx.ledger.add({ owner: 'pool', period: '2026-11-22' }, -1);
    for (const model of ['haiku', 'haiku', 'other']) tx.ledger.addGuestUsage('2026-11-22', 'anthropic', model, { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
  });
  assert.deepEqual(rowsOf(file, "SELECT * FROM funds WHERE owner = 'pool'"), [], 'a counter back at zero loses its row');
  store.write((tx) => {
    assert.deepEqual(tx.ledger.reserved((T0 + 1) as Timestamp).map((entry) => entry.lookupId), ['L1']);
    assert.deepEqual(tx.ledger.reserved(T0), [], 'a reservation taken at olderThan is not older than it');
    assert.equal(tx.ledger.byokRows(user, '2026-11-22'), 1);
    assert.equal(tx.ledger.used({ owner: 'project', period: '2026-11' }), 4);
    const final = { outcome: 'completed' as const, units: 3, receipt: { ...ledgerEntry('L1', user).receipt, usage: { input: 5, output: 6, cacheRead: 0, cacheWrite: 0 } } };
    tx.ledger.close('L1' as LookupId, final);
    assert.deepEqual(tx.ledger.entry('L1' as LookupId), { ...ledgerEntry('L1', user), ...final });
    tx.ledger.remove('G1' as LookupId);
    assert.equal(tx.ledger.entry('G1' as LookupId), null);
  });
  const now = (T0 + 3_600_000) as Timestamp;
  assert.deepEqual(store.read.funds(user, quota, now), [{ owner: 'personal', used: 3, limit: 30, resetsAt: Date.UTC(2026, 10, 23) }]);
  assert.deepEqual(store.read.funds(guest, quota, now), [{ owner: 'guest', used: 1, limit: 10, resetsAt: null }]);
  assert.deepEqual(store.read.budget(quota, now), { period: '2026-11', used: 4, limit: 20000 });
  assert.deepEqual(store.read.usage('2026-11-22'), [
    { payer: 'byok', model: 'haiku', lookups: 1, usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 7 },
    { payer: 'personal_quota', model: 'haiku', lookups: 1, usage: { input: 5, output: 6, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 7 },
    { payer: 'byok', model: 'haiku', lookups: 2, usage: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 }, costMicroUsd: null },
    { payer: 'byok', model: 'other', lookups: 1, usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, costMicroUsd: null },
  ]);
}));

test('reserved returns at most BATCH.page stale reservations, oldest first, and closing each page drains them all', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const user = { kind: 'user', quota: alice.quota } as const;
  const olderThan = (T0 + 600) as Timestamp;
  const id = (i: number) => `R${String(i).padStart(4, '0')}`;
  store.write((tx) => {
    for (let i = 0; i < 610; i++) tx.ledger.insert({ ...ledgerEntry(id(i), user), at: (T0 + 609 - i) as Timestamp, outcome: 'reserved' });
    tx.ledger.insert({ ...ledgerEntry('done', user), at: T0 });
  });
  const pages = store.write((tx) => {
    const seen: string[][] = [];
    for (let page = tx.ledger.reserved(olderThan); page.length > 0; page = tx.ledger.reserved(olderThan)) {
      seen.push(page.map((entry) => entry.lookupId));
      for (const entry of page) tx.ledger.close(entry.lookupId, { outcome: 'aborted', receipt: entry.receipt, units: entry.units });
    }
    return seen;
  });
  assert.deepEqual(pages.map((page) => page.length), [500, 100]);
  assert.deepEqual(pages.flat(), Array.from({ length: 600 }, (_, i) => id(609 - i)), 'every stale reservation once, oldest first');
  store.write((tx) => {
    assert.deepEqual(tx.ledger.reserved((T0 + 610) as Timestamp).map((entry) => entry.lookupId), Array.from({ length: 10 }, (_, i) => id(9 - i)),
      'the reservations at or after olderThan stay reserved');
    assert.equal(tx.ledger.entry('done' as LookupId)?.outcome, 'completed');
  });
}));

test('grants are found by secret, touched, revoked once, and listed per account', () => withStore((store) => {
  const alice = signUp(store, 'alice');
  const grant = { id: 'g-1' as GrantId, user: alice.user, client: 'web' as const, agent: null, createdAt: T0, lastUsedAt: T0, revokedAt: null };
  store.write((tx) => {
    tx.accounts.createGrant(grant, 'hash-1');
    tx.accounts.createGrant({ ...grant, id: 'g-2' as GrantId, createdAt: (T0 + 1) as Timestamp }, 'hash-2');
    tx.accounts.touchGrant(grant.id, (T0 + 5) as Timestamp);
    tx.accounts.revokeGrant(grant.id, (T0 + 6) as Timestamp);
    tx.accounts.revokeGrant(grant.id, (T0 + 9) as Timestamp);
  });
  assert.deepEqual(store.read.grantBySecret('hash-1'), { ...grant, lastUsedAt: T0 + 5, revokedAt: T0 + 6 });
  assert.deepEqual(store.read.grants(alice.user).map((each) => each.id), ['g-2', 'g-1']);
  assert.equal(store.read.grantBySecret('unknown'), null);
  assert.deepEqual(store.read.grant(grant.id), { ...grant, lastUsedAt: T0 + 5, revokedAt: T0 + 6 });
  assert.equal(store.read.grant('unknown' as GrantId), null);

  const agent = { name: 'Claude', host: 'claude.ai', client: 'client-hash', scopes: ['vault.read' as const] };
  store.write((tx) => {
    tx.accounts.createGrant({ ...grant, id: 'g-ai' as GrantId, client: 'mcp', agent }, 'hash-ai');
    tx.accounts.rotateGrant('g-ai' as GrantId, 'hash-ai-2');
  });
  assert.equal(store.read.grantBySecret('hash-ai'), null, 'a rotated refresh token no longer finds the grant');
  assert.deepEqual(store.read.grantBySecret('hash-ai-2'), { ...grant, id: 'g-ai', client: 'mcp', agent });

  const bob = signUp(store, 'bob');
  const many = Array.from({ length: 503 }, (_, i) => ({ ...grant, id: `b-${String(i).padStart(3, '0')}` as GrantId, user: bob.user, createdAt: (T0 + i) as Timestamp }));
  store.write((tx) => { for (const each of many) tx.accounts.createGrant(each, `hash-${each.id}`); });
  assert.deepEqual(store.read.grants(bob.user).map((each) => each.id), many.slice(-500).reverse().map((each) => each.id), 'the newest 500 grants, newest first');
}));
