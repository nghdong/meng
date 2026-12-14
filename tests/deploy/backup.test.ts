import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const BACKUP = join(import.meta.dirname, '../../deploy/gcp/backup.sh');

/** `docker exec meng meng backup /backup/<file>` stands in as a shim that writes <file> into the volume directory. */
function run(volume: string, bin: string, label: string, failing = false): { status: number | null; stdout: string } {
  writeFileSync(join(bin, 'docker'), failing ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\nfile=\${5#/backup/}\necho db > "${volume}/$file"\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const result = spawnSync('sh', [BACKUP, label], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, MENG_BACKUP_DIR: volume } });
  return { status: result.status, stdout: result.stdout.trim() };
}

test('backup.sh keeps the newest 7 backups and never counts a cut .tmp', () => {
  const root = mkdtempSync(join(tmpdir(), 'meng-backup-sh-'));
  const volume = join(root, 'volume');
  const bin = join(root, 'bin');
  mkdirSync(volume);
  mkdirSync(bin);
  try {
    const old = Date.now() / 1000 - 86_400;
    for (let day = 0; day < 8; day++) {
      const file = join(volume, `nightly-2026120${day}.sqlite`);
      writeFileSync(file, 'db');
      utimesSync(file, old + day * 60, old + day * 60);
    }
    writeFileSync(join(volume, 'cut.sqlite.tmp'), 'half');
    const result = run(volume, bin, 'pre-0.2.0');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^\/backup\/pre-0\.2\.0-\d{8}T\d{6}Z\.sqlite$/);
    const left = readdirSync(volume).sort();
    assert.equal(left.filter((name) => name.endsWith('.sqlite')).length, 7);
    assert.ok(left.includes(result.stdout.slice('/backup/'.length)), 'the new backup is kept');
    assert.ok(!left.includes('nightly-20261200.sqlite') && !left.includes('nightly-20261201.sqlite'), 'the two oldest went');
    assert.ok(left.includes('cut.sqlite.tmp'));

    assert.notEqual(run(volume, bin, 'nightly', true).status, 0, 'a failed backup fails the script');
    assert.equal(readdirSync(volume).filter((name) => name.endsWith('.sqlite')).length, 7, 'and prunes nothing');
    assert.equal(run(volume, bin, 'bad label').status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
