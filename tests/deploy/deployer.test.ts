import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const DEPLOYER = join(import.meta.dirname, '../../deploy/gcp/deployer.sh');
const OLD = 'docker.io/nghdong/meng-server:0.1.0@sha256:aaa';
const NEW = 'docker.io/nghdong/meng-server:0.2.0@sha256:bbb';

/** Stand-ins for the commands deployer.sh runs on the VM. `$FAKE/running` is the image of the meng container,
 *  `$FAKE/good` lists the images whose /healthz answers ok, and `$FAKE/reports` collects the guest attribute writes. */
const SHIMS: Record<string, string> = {
  curl: String.raw`#!/bin/sh
out= head= data= url=
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift ;; -D) head=$2; shift ;; -w|-H|-X) shift ;; --data) data=$2; shift ;; -*) ;; *) url=$1 ;;
  esac
  shift
done
case $url in
  */guest-attributes/*) printf '%s\n' "$data" >> "$FAKE/reports" ;;
  */attributes/meng-deploy*)
    if [ -f "$FAKE/request" ]; then cp "$FAKE/request" "$out"; printf 'ETag: e1\r\n' > "$head"; printf 200; else printf 404; fi ;;
  */healthz) grep -qxF "$(cat "$FAKE/running")" "$FAKE/good" 2>/dev/null && printf ok || exit 22 ;;
esac
`,
  docker: String.raw`#!/bin/sh
case $1 in
  inspect) cat "$FAKE/running" ;;
  pull) [ ! -f "$FAKE/pull-fails" ] ;;
esac
`,
  systemctl: String.raw`#!/bin/sh
echo "$*" >> "$FAKE/restarts"
cp "$MENG_STATE/image" "$FAKE/running"
`,
  backup: String.raw`#!/bin/sh
[ -f "$FAKE/backup-fails" ] && exit 1
echo "$1" >> "$FAKE/backup-log"
echo "/backup/$1-20261214T000000Z.sqlite"
`,
};

interface Lane { running: string | null; good: string[]; request?: string; handled?: string; fail?: Array<'pull' | 'backup'> }

function deploy(lane: Lane): { reports: string[]; image: string | null; restarts: number; backups: string[] } {
  const fake = mkdtempSync(join(tmpdir(), 'meng-deployer-'));
  try {
    for (const [name, text] of Object.entries(SHIMS)) {
      writeFileSync(join(fake, name), text);
      chmodSync(join(fake, name), 0o755);
    }
    const state = join(fake, 'state');
    spawnSync('mkdir', [state]);
    if (lane.running !== null) {
      writeFileSync(join(state, 'image'), `${lane.running}\n`);
      writeFileSync(join(fake, 'running'), lane.running);
    }
    writeFileSync(join(fake, 'good'), lane.good.map((image) => `${image}\n`).join(''));
    if (lane.request !== undefined) writeFileSync(join(fake, 'request'), lane.request);
    if (lane.handled !== undefined) writeFileSync(join(state, 'handled'), `${lane.handled}\n`);
    for (const what of lane.fail ?? []) writeFileSync(join(fake, `${what}-fails`), '');
    const run = spawnSync('sh', [DEPLOYER], {
      encoding: 'utf8', timeout: 20_000,
      env: {
        ...process.env, PATH: `${fake}:${process.env.PATH ?? ''}`, FAKE: fake, MENG_STATE: state, MENG_DEPLOYER_ONCE: '1',
        MENG_HEALTH_TRIES: '2', MENG_HEALTH_INTERVAL: '0', MENG_BACKUP_CMD: join(fake, 'backup'),
      },
    });
    assert.equal(run.status, 0, run.stderr);
    const lines = (file: string): string[] => (existsSync(join(fake, file)) ? readFileSync(join(fake, file), 'utf8').split('\n').filter((line) => line !== '') : []);
    return {
      reports: lines('reports').map((line) => line.replace(/ \S+$/, '')),
      image: existsSync(join(state, 'image')) ? readFileSync(join(state, 'image'), 'utf8').trim() : null,
      restarts: lines('restarts').length,
      backups: lines('backup-log'),
    };
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

test('a healthy image goes live after a backup labelled with its version', () => {
  const result = deploy({ running: OLD, good: [OLD, NEW], request: `${NEW} 42-1` });
  assert.equal(result.image, NEW);
  assert.deepEqual(result.backups, ['pre-0.2.0']);
  assert.equal(result.restarts, 1);
  assert.equal(result.reports.at(-1), `ok 42-1 ${NEW} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('an image that fails /healthz is rolled back to the image that ran before', () => {
  const result = deploy({ running: OLD, good: [OLD], request: `${NEW} 42-1` });
  assert.equal(result.image, OLD);
  assert.equal(result.restarts, 2);
  assert.equal(result.reports.at(-1), `rolled-back 42-1 ${NEW} ${OLD} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('when the old image fails too, the VM reports broken with the backup to restore, and restores nothing by itself', () => {
  const result = deploy({ running: OLD, good: [], request: `${NEW} 42-1` });
  assert.equal(result.reports.at(-1), `broken 42-1 ${NEW} ${OLD} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('a failed backup or pull changes nothing on the VM', () => {
  for (const [fail, why] of [['backup', 'backup-failed'], ['pull', 'pull-failed']] as const) {
    const result = deploy({ running: OLD, good: [OLD, NEW], request: `${NEW} 42-1`, fail: [fail] });
    assert.equal(result.image, OLD, fail);
    assert.equal(result.restarts, 0, fail);
    assert.equal(result.reports.at(-1), `failed 42-1 ${NEW} ${why}`);
  }
});

test('the image already live answers ok with no restart, and a request already handled is not run again', () => {
  const live = deploy({ running: OLD, good: [OLD], request: `${OLD} 43-1` });
  assert.equal(live.restarts, 0);
  assert.deepEqual(live.backups, []);
  assert.equal(live.reports.at(-1), `ok 43-1 ${OLD} already-live`);
  const again = deploy({ running: OLD, good: [OLD, NEW], request: `${NEW} 42-1`, handled: '42-1' });
  assert.deepEqual([again.reports, again.restarts, again.image], [[], 0, OLD]);
});

test('no request yet: the deployer waits and touches nothing', () => {
  const result = deploy({ running: OLD, good: [OLD] });
  assert.deepEqual([result.reports, result.restarts, result.image], [[], 0, OLD]);
});
