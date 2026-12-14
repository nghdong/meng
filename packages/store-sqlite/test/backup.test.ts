import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { test } from 'node:test';
import { backupSqlite, openSqliteStore } from '../src/index.ts';
import { rowsOf, signUp, tempFile } from './fixtures.ts';

const HANG = { timeout: 10_000 };

test('backupSqlite writes one consistent file of the running store, replaces the target on a rerun, and clears a temporary file a cut run left', HANG, () => {
  const { file, cleanup } = tempFile();
  const target = `${file}.backup`;
  const store = openSqliteStore(file);
  try {
    signUp(store, 'alice');
    writeFileSync(`${target}.tmp`, 'left by a backup that died');
    backupSqlite(file, target);
    assert.equal(existsSync(`${target}.tmp`), false);
    assert.equal(existsSync(`${target}-wal`), false);
    assert.equal(rowsOf<{ n: number }>(target, 'SELECT count(*) AS n FROM users')[0]?.n, 1);
    signUp(store, 'bob');
    backupSqlite(file, target);
    assert.equal(rowsOf<{ n: number }>(target, 'SELECT count(*) AS n FROM users')[0]?.n, 2, 'the rerun did not replace the earlier backup');
    assert.deepEqual(rowsOf<{ integrity_check: string }>(target, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    const restored = openSqliteStore(target);
    restored.close();
  } finally {
    store.close();
    cleanup();
  }
});

test('a closed store leaves only its data file, backupSqlite copies it, and a missing file stays an error', HANG, () => {
  const { file, cleanup } = tempFile();
  const target = `${file}.backup`;
  try {
    const store = openSqliteStore(file);
    signUp(store, 'alice');
    store.close();
    const dir = dirname(file);
    assert.deepEqual(readdirSync(dir), [basename(file)], 'the close left the -wal and -shm files');
    backupSqlite(file, target);
    assert.equal(rowsOf<{ n: number }>(target, 'SELECT count(*) AS n FROM users')[0]?.n, 1);
    assert.deepEqual(readdirSync(dir).sort(), [basename(file), basename(target)], 'the backup left more than the data file and the copy');
    assert.throws(() => backupSqlite(`${file}.missing`, target), /unable to open/);
    assert.equal(existsSync(`${file}.missing`), false, 'the backup created the file it was asked to copy');
  } finally {
    cleanup();
  }
});
