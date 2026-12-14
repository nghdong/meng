import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const DEPLOYER = join(import.meta.dirname, '../../deploy/gcp/deployer.sh');
const OLD = `docker.io/nghdong/meng-server:0.1.0@sha256:${'a'.repeat(64)}`;
const NEW = `docker.io/nghdong/meng-server:0.2.0@sha256:${'b'.repeat(64)}`;

/** Stand-ins for the commands deployer.sh runs on the VM. `$FAKE/request` is the GitHub API's answer, `$FAKE/running`
 *  the image of the meng container, `$FAKE/good` the images whose /healthz answers ok inside the VM, `$FAKE/tunnel` makes
 *  the tunnel answer, and `$FAKE/reports` collects the guest attribute writes. */
const SHIMS: Record<string, string> = {
  curl: String.raw`#!/bin/sh
out= head= data= url=
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift ;; -D) head=$2; shift ;; -w|-H|-X|--max-time) shift ;; --data) data=$2; shift ;; -*) ;; *) url=$1 ;;
  esac
  shift
done
case $url in
  */guest-attributes/*) printf '%s\n' "$data" >> "$FAKE/reports" ;;
  https://api.github.com/*)
    if [ -f "$FAKE/request" ]; then cp "$FAKE/request" "$out"; else echo '[]' > "$out"; fi
    printf 'ETag: "e1"\r\n' > "$head"; printf 200 ;;
  */healthz) [ -f "$FAKE/tunnel" ] && printf ok || exit 22 ;;
esac
`,
  docker: String.raw`#!/bin/sh
case $1 in
  inspect) cat "$FAKE/running" ;;
  pull) [ ! -f "$FAKE/pull-fails" ] ;;
  exec) grep -qxF "$(cat "$FAKE/running")" "$FAKE/good" 2>/dev/null ;;
  image) echo "$*" >> "$FAKE/prunes" ;;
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

interface Lane { running: string | null; good: string[]; request?: string; handled?: string; fail?: Array<'pull' | 'backup'>; tunnel?: boolean }

const github = (image: string, id: number): string => JSON.stringify([{ id, environment: 'meng-vm', payload: { image } }]);

function deploy(lane: Lane): { reports: string[]; image: string | null; restarts: number; backups: string[]; prunes: number } {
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
    if (lane.tunnel !== false) writeFileSync(join(fake, 'tunnel'), '');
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
      prunes: lines('prunes').length,
    };
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

test('a healthy image goes live after a backup labelled with its version', () => {
  const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 42) });
  assert.equal(result.image, NEW);
  assert.deepEqual(result.backups, ['pre-0.2.0']);
  assert.equal(result.restarts, 1);
  assert.equal(result.reports.at(-1), `ok 42 ${NEW} /backup/pre-0.2.0-20261214T000000Z.sqlite tunnel-ok`);
  assert.equal(result.prunes, 1, 'the images no longer in use are pruned');
});

test('the health check runs inside the VM: a tunnel that does not answer is a warning, not a rollback', () => {
  const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 42), tunnel: false });
  assert.equal(result.image, NEW);
  assert.equal(result.reports.at(-1), `ok 42 ${NEW} /backup/pre-0.2.0-20261214T000000Z.sqlite tunnel-unreachable`);
});

test('the VM runs only an image of nghdong/meng-server pinned by digest', () => {
  for (const image of ['docker.io/someone/evil:1@sha256:' + 'c'.repeat(64), 'docker.io/nghdong/meng-server:0.2.0', `${NEW};reboot`]) {
    const result = deploy({ running: OLD, good: [OLD, image], request: github(image, 44) });
    assert.deepEqual([result.image, result.restarts, result.backups], [OLD, 0, []], image);
    assert.equal(result.reports.at(-1), `refused 44 ${image} not-an-allowed-image`);
  }
});

test('an image that fails /healthz is rolled back to the image that ran before', () => {
  const result = deploy({ running: OLD, good: [OLD], request: github(NEW, 42) });
  assert.equal(result.image, OLD);
  assert.equal(result.restarts, 2);
  assert.equal(result.prunes, 0, 'nothing is pruned after a rollback');
  assert.equal(result.reports.at(-1), `rolled-back 42 ${NEW} ${OLD} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('when the old image fails too, the VM reports broken with the backup to restore, and restores nothing by itself', () => {
  const result = deploy({ running: OLD, good: [], request: github(NEW, 42) });
  assert.equal(result.reports.at(-1), `broken 42 ${NEW} ${OLD} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('a failed backup or pull changes nothing on the VM', () => {
  for (const [fail, why] of [['backup', 'backup-failed'], ['pull', 'pull-failed']] as const) {
    const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 42), fail: [fail] });
    assert.equal(result.image, OLD, fail);
    assert.equal(result.restarts, 0, fail);
    assert.equal(result.reports.at(-1), `failed 42 ${NEW} ${why}`);
  }
});

test('the image already live answers ok with no restart, and a request already handled is not run again', () => {
  const live = deploy({ running: OLD, good: [OLD], request: github(OLD, 43) });
  assert.equal(live.restarts, 0);
  assert.deepEqual(live.backups, []);
  assert.equal(live.reports.at(-1), `ok 43 ${OLD} already-live`);
  const again = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 42), handled: '42' });
  assert.deepEqual([again.reports, again.restarts, again.image], [[], 0, OLD]);
});

test('no request yet: the deployer waits and touches nothing', () => {
  const result = deploy({ running: OLD, good: [OLD] });
  assert.deepEqual([result.reports, result.restarts, result.image], [[], 0, OLD]);
});
