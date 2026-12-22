import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { test } from 'node:test';
import type { Lookup, PageRef, Rev, Timestamp } from '@meng/domain';
import { KEYS_VERSION, captureOf, deriveKeys, ignoreRulesFor } from '@meng/domain';
import { MIGRATIONS, openSqliteStore } from '../src/index.ts';
import { T0, capture, lookupFor, openToRead, rowsOf, signUp, tempFile } from './fixtures.ts';

const schemaOf = (db: Database) =>
  db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
function exec(file: string, sql: string): void {
  const db = new Database(file);
  try { db.exec(sql); } finally { db.close(); }
}

test('a new file gets exactly the schema of MIGRATIONS, its user_version, WAL, a quota salt and the key version', () => {
  const { file, cleanup } = tempFile();
  openSqliteStore(file).close();
  const expected = new Database(':memory:');
  for (const migration of MIGRATIONS) expected.exec(migration);
  const db = openToRead(file);
  assert.deepEqual(schemaOf(db), schemaOf(expected));
  assert.deepEqual(db.prepare('PRAGMA user_version').get(), { user_version: MIGRATIONS.length });
  assert.deepEqual(db.prepare('PRAGMA journal_mode').get(), { journal_mode: 'wal' });
  const settings = Object.fromEntries((db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>).map((row) => [row.key, row.value]));
  assert.equal(settings.keys_version, String(KEYS_VERSION));
  assert.match(String(settings.quota_salt), /^[A-Za-z0-9_-]{43}$/);
  db.close();
  expected.close();

  openSqliteStore(file).close();
  assert.deepEqual(rowsOf(file, "SELECT value FROM settings WHERE key = 'quota_salt'"), [{ value: settings.quota_salt }], 'reopening keeps the salt');
  cleanup();
});

test('eight processes that open one new file at the same moment all succeed, and leave one schema and one quota salt', async () => {
  const expected = new Database(':memory:');
  for (const migration of MIGRATIONS) expected.exec(migration);
  for (let round = 0; round < 3; round++) {
    const { file, cleanup } = tempFile();
    const startAt = Date.now() + 500;
    const source = `import { openSqliteStore } from ${JSON.stringify(import.meta.resolve('../src/index.ts'))};
      while (Date.now() < ${startAt});
      openSqliteStore(${JSON.stringify(file)}).close();`;
    const exits = await Promise.all(Array.from({ length: 8 }, () => new Promise<{ status: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ['--eval', source]);
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on('exit', (status) => resolve({ status, stderr }));
    })));
    assert.deepEqual(exits, Array.from({ length: 8 }, () => ({ status: 0, stderr: '' })), `round ${round}`);
    const db = openToRead(file);
    assert.deepEqual(schemaOf(db), schemaOf(expected));
    assert.deepEqual(db.prepare('PRAGMA user_version').get(), { user_version: MIGRATIONS.length });
    assert.deepEqual((db.prepare('SELECT key FROM settings ORDER BY key').all() as Array<{ key: string }>).map((row) => row.key), ['keys_version', 'quota_salt']);
    db.close();
    cleanup();
  }
  expected.close();
});

test('a file whose user_version is higher than this server knows is refused, and left as it was', () => {
  const { file, cleanup } = tempFile();
  openSqliteStore(file).close();
  const newer = MIGRATIONS.length + 1;
  exec(file, `PRAGMA user_version = ${newer}`);
  const before = rowsOf(file, 'SELECT * FROM settings ORDER BY key');
  assert.throws(() => openSqliteStore(file), (error: Error) => error.message.includes(`user_version ${newer}`) && error.message.includes(`only ${MIGRATIONS.length}`));
  assert.deepEqual(rowsOf(file, 'PRAGMA user_version'), [{ user_version: newer }]);
  assert.deepEqual(rowsOf(file, 'SELECT * FROM settings ORDER BY key'), before);
  cleanup();
});

test('a file from an older key rule gets its three key columns rebuilt from facts, and nothing else moves', () => {
  const { file, cleanup } = tempFile();
  let store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  const pdf: PageRef = { kind: 'pdf', fingerprint: 'f00d', url: null, title: 'Paper', pageIndex: 3 };
  const sources = [
    capture('ran', 'They ran home.'), capture('a_b', 'Code a_b here.'), capture('A whole passage, long enough to be one.', 'A whole passage, long enough to be one.'),
    { ...capture('ran', 'They ran home.', pdf), anchor: null }, { ...capture('đi', ''), anchor: null },
  ];
  const saved: Lookup[] = [];
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    for (const source of sources) {
      const { lookup, keys } = lookupFor(source, vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
      saved.push(lookup);
    }
    vault.eraseLookup({ id: saved[1].id, rev: vault.nextRev(T0), erasedAt: T0 });
    vault.putIgnoreRule({ scope: 'page', value: 'https://example.com/a?id=7&utm_source=mail', subdomains: false, ignored: true, rev: vault.nextRev(T0) });
  });
  store.close();
  const userBefore = rowsOf(file, 'SELECT * FROM users');
  const revsBefore = rowsOf(file, 'SELECT id, rev, erased_at, mode, lemma, hidden, facts FROM lookups ORDER BY id');
  exec(file, `UPDATE settings SET value = '${KEYS_VERSION - 1}' WHERE key = 'keys_version';
    UPDATE lookups SET page_key = 'old:' || page_key, place_key = 'old:' || place_key, spot_key = 'old:' || spot_key WHERE erased_at IS NULL;`);

  store = openSqliteStore(file);
  const live = saved.filter((lookup) => lookup.id !== saved[1].id);
  const columns = rowsOf<{ id: string; page_key: string; place_key: string; spot_key: string }>(
    file, 'SELECT id, page_key, place_key, spot_key FROM lookups WHERE erased_at IS NULL ORDER BY id');
  assert.deepEqual(columns, live.map((lookup) => {
    const keys = deriveKeys(captureOf(lookup));
    return { id: lookup.id, page_key: keys.pageKey, place_key: keys.placeKey, spot_key: keys.spotKey };
  }).sort((a, b) => (a.id < b.id ? -1 : 1)));
  assert.deepEqual(rowsOf(file, 'SELECT page_key, place_key, spot_key FROM lookups WHERE erased_at IS NOT NULL'), [{ page_key: null, place_key: null, spot_key: null }]);
  assert.deepEqual(rowsOf(file, "SELECT value FROM settings WHERE key = 'keys_version'"), [{ value: String(KEYS_VERSION) }]);
  assert.deepEqual(rowsOf(file, 'SELECT * FROM users'), userBefore, 'rev, fingerprints and size are untouched');
  assert.deepEqual(rowsOf(file, 'SELECT id, rev, erased_at, mode, lemma, hidden, facts FROM lookups ORDER BY id'), revsBefore);

  const found = store.write((tx) => tx.vault(alice.user).related(deriveKeys(sources[0])));
  assert.deepEqual(found.map((candidate) => candidate.id), [saved[0].id, saved[3].id].sort());

  const rule = store.write((tx) => tx.vault(alice.user).ignoreRule('page', 'https://example.com/a?id=7&utm_source=mail'));
  assert.ok(rule !== null);
  const sameDocument: PageRef = { kind: 'web', url: 'https://example.com/a?utm_medium=x&id=7&fbclid=y#top', title: 'A' };
  assert.deepEqual(ignoreRulesFor([rule], sameDocument), [rule], 'a page rule set under the old key rule still matches its page under the new one');
  assert.deepEqual(ignoreRulesFor([rule], { ...sameDocument, url: 'https://example.com/a?id=8' }), []);
  store.close();
  cleanup();
});

test('the key rebuild reaches every lookup, past its first page of 1000 rows', () => {
  const { file, cleanup } = tempFile();
  let store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    for (let i = 0; i < 1001; i++) {
      const { lookup, keys } = lookupFor(capture(`w${i}`, `Sentence ${i}.`), vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
    }
  });
  store.close();
  exec(file, `UPDATE settings SET value = '${KEYS_VERSION - 1}' WHERE key = 'keys_version'; UPDATE lookups SET page_key = 'old:' || page_key;`);
  store = openSqliteStore(file);
  assert.deepEqual(rowsOf(file, "SELECT COUNT(*) AS n FROM lookups WHERE page_key LIKE 'old:%'"), [{ n: 0 }]);
  store.close();
  cleanup();
});

test('reopening a file at the current key version leaves the key columns alone', () => {
  const { file, cleanup } = tempFile();
  let store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  store.write((tx) => {
    const vault = tx.vault(alice.user);
    const { lookup, keys } = lookupFor(capture('ran', 'They ran home.'), vault.nextRev(T0));
    vault.putLookup(lookup, { keys, raw: null, keptAt: lookup.capturedAt });
  });
  store.close();
  exec(file, "UPDATE lookups SET page_key = 'kept'");
  store = openSqliteStore(file);
  assert.deepEqual(rowsOf(file, 'SELECT page_key FROM lookups'), [{ page_key: 'kept' }]);
  assert.equal(store.read.changedSince(alice.user, 0 as Rev, 10).entities.length, 1);
  store.close();
  cleanup();
});

test('the kept_at migration gives every live lookup stored before it its committedAt, and leaves a tombstone at NULL', () => {
  const { file, cleanup } = tempFile();
  let store = openSqliteStore(file);
  const alice = signUp(store, 'alice');
  const [live, gone] = store.write((tx) => {
    const vault = tx.vault(alice.user);
    return ['ran', 'went'].map((text) => {
      const { lookup, keys } = lookupFor(capture(text, `They ${text} home.`), vault.nextRev(T0));
      vault.putLookup(lookup, { keys, raw: null, keptAt: 1 as Timestamp });
      return lookup;
    });
  });
  store.write((tx) => tx.vault(alice.user).eraseLookup({ id: (gone ?? assert.fail()).id, rev: tx.vault(alice.user).nextRev(T0), erasedAt: T0 }));
  store.close();
  exec(file, `DROP INDEX ix_lookups_kept; ALTER TABLE lookups DROP COLUMN kept_at;
    CREATE INDEX ix_lookups_live ON lookups (user_id, facts ->> '$.committedAt', id) WHERE erased_at IS NULL; DROP TABLE held_keys;
    DROP TABLE group_members; DROP TABLE key_groups; DROP TABLE group_blocks; ALTER TABLE ledger DROP COLUMN group_id; ALTER TABLE ledger DROP COLUMN group_lead; PRAGMA user_version = 7`);
  store = openSqliteStore(file);
  assert.ok(live !== undefined && gone !== undefined);
  assert.deepEqual(rowsOf(file, 'SELECT kept_at FROM lookups WHERE id = ?', live.id), [{ kept_at: live.committedAt }]);
  assert.deepEqual(rowsOf(file, 'SELECT kept_at FROM lookups WHERE id = ?', gone.id), [{ kept_at: null }]);
  store.close();
  cleanup();
});
