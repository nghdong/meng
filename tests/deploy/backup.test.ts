import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const BACKUP = join(import.meta.dirname, '../../deploy/gcp/backup.sh');

/** `docker exec meng meng backup /backup/<file>` stands in as a shim that writes <file> into the volume directory. */
function run(volume: string, bin: string, label: string, failing: false | 'exec' | 'all' = false, image?: string): { status: number | null; stdout: string; calls: string } {
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "$*" >> "${bin}/calls"
[ "${failing}" = all ] && exit 1
[ "${failing}" = exec ] && [ "$1" = exec ] && exit 1
for arg; do last=$arg; done
echo db > "${volume}/\${last#/backup/}"
`);
  chmodSync(join(bin, 'docker'), 0o755);
  rmSync(join(bin, 'calls'), { force: true });
  const result = spawnSync('sh', [BACKUP, label, ...(image === undefined ? [] : [image])], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, MENG_BACKUP_DIR: volume, MENG_STATE: join(volume, 'no-state') },
  });
  let calls = '';
  try { calls = readFileSync(join(bin, 'calls'), 'utf8'); } catch { /* no call */ }
  return { status: result.status, stdout: result.stdout.trim(), calls };
}

test('backup.sh keeps the newest 7 backups of each kind and never counts a cut .tmp', () => {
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
    for (let n = 0; n < 7; n++) {
      const file = join(volume, `pre-0.1.${n}-20261210T00000${n}Z.sqlite`);
      writeFileSync(file, 'db');
      utimesSync(file, old + 1000 + n, old + 1000 + n);
    }
    const result = run(volume, bin, 'nightly');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^\/backup\/nightly-\d{8}T\d{6}Z\.sqlite$/);
    const left = readdirSync(volume).sort();
    assert.equal(left.filter((name) => name.startsWith('nightly-') && name.endsWith('.sqlite')).length, 7);
    assert.equal(left.filter((name) => name.startsWith('pre-')).length, 7, 'the nightly run pushed out no pre-deploy backup');
    assert.ok(left.includes(result.stdout.slice('/backup/'.length)), 'the new backup is kept');
    assert.ok(!left.includes('nightly-20261200.sqlite') && !left.includes('nightly-20261201.sqlite'), 'the two oldest went');
    assert.ok(left.includes('cut.sqlite.tmp'));

    assert.notEqual(run(volume, bin, 'nightly', 'all').status, 0, 'a failed backup fails the script');
    assert.equal(readdirSync(volume).filter((name) => name.endsWith('.sqlite')).length, 14, 'and prunes nothing');
    assert.equal(run(volume, bin, 'pre-0.2.0').status, 0);
    const pre = readdirSync(volume).filter((name) => name.startsWith('pre-'));
    assert.equal(pre.length, 7);
    assert.ok(!pre.includes('pre-0.1.0-20261210T000000Z.sqlite'), 'the oldest pre-deploy backup went');
    assert.equal(readdirSync(volume).filter((name) => name.startsWith('nightly-')).length, 7, 'and no nightly one');
    assert.equal(run(volume, bin, 'bad label').status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('backup.sh drops nightly and pre-deploy backups of more than 14 days, and none made by hand', () => {
  const root = mkdtempSync(join(tmpdir(), 'meng-backup-sh-'));
  const volume = join(root, 'volume');
  const bin = join(root, 'bin');
  mkdirSync(volume);
  mkdirSync(bin);
  try {
    const days = (count: number): number => Date.now() / 1000 - count * 86_400;
    for (const [name, age] of [['nightly-a', 15], ['nightly-b', 13], ['pre-0.1.0-a', 40], ['pre-0.2.0-b', 13], ['cap-c', 90]] as const) {
      const file = join(volume, `${name}.sqlite`);
      writeFileSync(file, 'db');
      utimesSync(file, days(age), days(age));
    }
    assert.notEqual(run(volume, bin, 'nightly', 'all').status, 0);
    assert.deepEqual(readdirSync(volume).sort(), ['cap-c.sqlite', 'nightly-b.sqlite', 'pre-0.2.0-b.sqlite'], 'a failed backup still drops the old ones');
    utimesSync(join(volume, 'nightly-b.sqlite'), days(20), days(20));
    utimesSync(join(volume, 'pre-0.2.0-b.sqlite'), days(19), days(19));
    assert.notEqual(run(volume, bin, 'nightly', 'all').status, 0);
    assert.deepEqual(readdirSync(volume).sort(), ['cap-c.sqlite', 'pre-0.2.0-b.sqlite'], 'and never the newest, which may be the only copy');
    const { status, stdout } = run(volume, bin, 'nightly');
    assert.equal(status, 0);
    assert.deepEqual(readdirSync(volume).sort(), ['cap-c.sqlite', stdout.slice('/backup/'.length)].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('when meng does not answer, backup.sh copies with a one-off container of the given image', () => {
  const root = mkdtempSync(join(tmpdir(), 'meng-backup-sh-'));
  const volume = join(root, 'volume');
  const bin = join(root, 'bin');
  mkdirSync(volume);
  mkdirSync(bin);
  try {
    const image = 'docker.io/nghdong/meng-server:0.3.0@sha256:abc';
    const result = run(volume, bin, 'pre-0.4.0', 'exec', image);
    assert.equal(result.status, 0);
    assert.match(result.calls, new RegExp(`^run --rm --entrypoint meng -v meng-data:/data -v meng-backup:/backup ${image.replace(/[.]/g, '\\.')} backup /backup/pre-0\\.4\\.0-`, 'm'));
    assert.ok(readdirSync(volume).some((name) => name.startsWith('pre-0.4.0-')));
    assert.notEqual(run(volume, bin, 'pre-0.4.1', 'exec').status, 0, 'with no image known, it fails instead of guessing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
