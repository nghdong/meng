import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const DEPLOYER = join(import.meta.dirname, '../../deploy/gcp/deployer.sh');
const OLD = `docker.io/nghdong/meng-server:0.1.0@sha256:${'a'.repeat(64)}`;
const NEW = `docker.io/nghdong/meng-server:0.2.0@sha256:${'b'.repeat(64)}`;

/** Stand-ins for the commands deployer.sh runs on the VM. `$FAKE/registry` holds "<repo:tag> <digest> <revision>" per
 *  tag on Docker Hub, `$FAKE/request` is the GitHub API's answer, `$FAKE/running`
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
  */actions/runs/*|*/git/ref/tags/*)
    if [ -f "$FAKE/limited" ]; then printf 403; exit; fi
    case $url in
      */approvals) file=$FAKE/approvals ;;
      */jobs*) file=$FAKE/jobs ;;
      */git/ref/tags/*) file=$FAKE/tag-$(basename "$url") ;;
      *) file=$FAKE/run ;;
    esac
    if [ -f "$file" ]; then cp "$file" "$out"; printf 200; else printf 404; fi ;;
  */deployments*)
    if [ -f "$FAKE/request" ]; then cp "$FAKE/request" "$out"; else echo '[]' > "$out"; fi
    printf 'ETag: "e1"\r\n' > "$head"; printf 200 ;;
  */healthz) [ -f "$FAKE/tunnel" ] && printf ok || exit 22 ;;
esac
`,
  docker: String.raw`#!/bin/sh
case $1 in
  inspect)
    if [ "$4" = meng ]; then cat "$FAKE/running"; exit; fi
    line=$(grep -F "$4 " "$FAKE/registry" | head -n 1)
    [ -n "$line" ] || exit 1
    set -- "$3" $line
    case $1 in
      *RepoDigests*) printf 'nghdong/meng-server@%s ' "$3" ;;
      *revision*) printf '%s' "$4" ;;
    esac ;;
  pull) [ ! -f "$FAKE/pull-fails" ] ;;
  exec)
    running=$(cat "$FAKE/running")
    # $FAKE/slow names an image that fails its first health check run, as a server still migrating would.
    if [ -f "$FAKE/slow" ] && [ "$(cat "$FAKE/slow")" = "$running" ] && [ ! -f "$FAKE/slow-seen" ]; then
      [ "$(cat "$FAKE/restarts" 2>/dev/null | wc -l)" -ge 3 ] || exit 1
      : > "$FAKE/slow-seen"
    fi
    grep -qxF "$running" "$FAKE/good" 2>/dev/null ;;
  image) echo "$*" >> "$FAKE/prunes" ;;
esac
`,
  systemctl: String.raw`#!/bin/sh
echo "$*" >> "$FAKE/restarts"
cp "$MENG_STATE/image" "$FAKE/running"
`,
  backup: String.raw`#!/bin/sh
[ -f "$FAKE/backup-fails" ] && exit 1
echo "$1 $2" >> "$FAKE/backup-log"
echo "/backup/$1-20261214T000000Z.sqlite"
`,
};

interface Lane {
  running: string | null; good: string[]; request?: string; handled?: string; fail?: Array<'pull' | 'backup'>; tunnel?: boolean;
  run?: Record<string, unknown>; approvals?: unknown[]; registry?: string[]; attempts?: string; journal?: string;
  jobs?: unknown[]; tags?: Record<string, string>; slowFirst?: string; limited?: boolean;
}

const SHA = 'c0ffee';
const RUN = { id: 7, path: '.github/workflows/release-server.yml', head_branch: 'main', head_sha: SHA, status: 'in_progress', event: 'workflow_dispatch', run_attempt: 1, display_title: 'release server' };
const DEPLOY_RUN = (title: string): Record<string, unknown> => ({ path: '.github/workflows/deploy-server.yml', display_title: title });
const JOBS = [{ name: 'ci / check', status: 'completed' }, { name: 'deploy / deploy', status: 'in_progress' }];
const APPROVED = [{ state: 'approved', user: { login: 'nghdong' }, environments: [{ name: 'production' }] }];
const github = (image: string, id: number, extra: { creator?: string; allow_downgrade?: boolean; run_id?: number; run_attempt?: number } = {}): string =>
  JSON.stringify([{ id, sha: SHA, environment: 'meng-vm', creator: { login: extra.creator ?? 'github-actions[bot]' },
    payload: { image, run_id: extra.run_id ?? 7, run_attempt: extra.run_attempt ?? 1, allow_downgrade: extra.allow_downgrade ?? false } }]);

function deploy(lane: Lane): { reports: string[]; image: string | null; restarts: number; backups: string[]; prunes: number; handled: string | null; attempts: string | null; journal: boolean } {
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
    writeFileSync(join(fake, 'run'), JSON.stringify({ ...RUN, ...lane.run }));
    writeFileSync(join(fake, 'jobs'), JSON.stringify({ jobs: lane.jobs ?? JOBS }));
    // A release run tags server-v<version> on its commit: by default every version asked for has its tag on SHA.
    const versions = [...(lane.request === undefined ? [] : [lane.request]), ...lane.good].join(' ').match(/meng-server:(\d+\.\d+\.\d+)@/g) ?? [];
    const tags = lane.tags ?? Object.fromEntries(versions.map((v) => [`server-v${v.slice('meng-server:'.length, -1)}`, SHA]));
    for (const [tag, sha] of Object.entries(tags)) writeFileSync(join(fake, `tag-${tag}`), JSON.stringify({ object: { sha, type: 'commit' } }));
    if (lane.slowFirst !== undefined) writeFileSync(join(fake, 'slow'), lane.slowFirst);
    if (lane.limited === true) writeFileSync(join(fake, 'limited'), '');
    const asked = lane.request === undefined ? [] : (JSON.parse(lane.request) as Array<{ payload: { image: string } }>).map((item) => item.payload.image);
    const images = [...lane.good, ...asked, ...(lane.running === null ? [] : [lane.running])].filter((image) => /^[^@;]+@sha256:[0-9a-f]+$/.test(image));
    const registry = lane.registry ?? images.map((image) => `${image.split('@')[0]} ${image.split('@')[1]} ${SHA}`);
    writeFileSync(join(fake, 'registry'), registry.map((line) => `${line}\n`).join(''));
    if (lane.attempts !== undefined) writeFileSync(join(state, 'attempts'), `${lane.attempts}\n`);
    if (lane.journal !== undefined) writeFileSync(join(state, 'journal'), `${lane.journal}\n`);
    writeFileSync(join(fake, 'approvals'), JSON.stringify(lane.approvals ?? APPROVED));
    const run = spawnSync('sh', [DEPLOYER], {
      encoding: 'utf8', timeout: 20_000,
      env: {
        ...process.env, PATH: `${fake}:${process.env.PATH ?? ''}`, FAKE: fake, MENG_STATE: state, MENG_DEPLOYER_ONCE: '1',
        MENG_HEALTH_TRIES: '2', MENG_HEALTH_INTERVAL: '0', MENG_BACKUP_CMD: join(fake, 'backup'), MENG_REPO_API: 'https://api.github.com/repos/nghdong/meng',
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
      handled: existsSync(join(state, 'handled')) ? readFileSync(join(state, 'handled'), 'utf8').trim() : null,
      attempts: existsSync(join(state, 'attempts')) ? readFileSync(join(state, 'attempts'), 'utf8').trim() : null,
      journal: existsSync(join(state, 'journal')),
    };
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

test('a healthy image goes live after a backup labelled with its version', () => {
  const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 42) });
  assert.equal(result.image, NEW);
  assert.deepEqual(result.backups, [`pre-0.2.0 ${OLD}`], 'labelled with the version, with the previous image for a one-off backup');
  assert.equal(result.journal, false, 'the journal is gone once decided');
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
  const sha = `docker.io/nghdong/meng-server:${'f'.repeat(40)}@sha256:${'c'.repeat(64)}`;
  for (const image of ['docker.io/someone/evil:1.0.0@sha256:' + 'c'.repeat(64), 'docker.io/nghdong/meng-server:0.2.0', `${NEW};reboot`, sha, `${NEW}\nx`, `x\n${NEW}`]) {
    const result = deploy({ running: OLD, good: [OLD, image], request: github(image, 44) });
    assert.deepEqual([result.image, result.restarts, result.backups], [OLD, 0, []], image);
    assert.equal(result.reports.at(-1), 'refused 44 - not-an-allowed-image');
  }
});

test('an image that fails /healthz is rolled back to the image that ran before', () => {
  const result = deploy({ running: OLD, good: [OLD], request: github(NEW, 42) });
  assert.equal(result.image, OLD);
  assert.equal(result.restarts, 2);
  assert.equal(result.prunes, 0, 'nothing is pruned after a rollback');
  assert.equal(result.reports.at(-1), `rolled-back 42 ${NEW} ${OLD} /backup/pre-0.2.0-20261214T000000Z.sqlite`);
});

test('when the old image fails too, the new one is tried once more, and only then is the server reported broken', () => {
  const slow = deploy({ running: OLD, good: [NEW], request: github(NEW, 42), slowFirst: NEW });
  assert.deepEqual([slow.image, slow.restarts, slow.journal], [NEW, 3, false], 'a migration that was only slow');
  assert.equal(slow.reports.at(-1), `ok 42 ${NEW} /backup/pre-0.2.0-20261214T000000Z.sqlite slow-start tunnel-ok`);
  const result = deploy({ running: OLD, good: [], request: github(NEW, 42) });
  assert.deepEqual([result.image, result.restarts], [NEW, 3], 'the new image stays: the old one cannot open the migrated file');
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

test('only a running release or deploy workflow on main, approved for production by Đông, can deploy', () => {
  const refused: Array<[Partial<Lane>, string, Parameters<typeof github>[2]?]> = [
    [{}, 'not-created-by-a-workflow', { creator: 'nghdong' }],
    [{ run: { path: '.github/workflows/rogue.yml' } }, 'not-a-release-workflow'],
    [{ run: { head_branch: 'claude/some-branch' } }, 'run-not-on-main'],
    [{ run: { head_sha: 'other' } }, 'run-of-another-commit'],
  ];
  for (const [lane, why, extra] of refused) {
    const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 45, extra), ...lane });
    assert.deepEqual([result.image, result.restarts, result.handled], [OLD, 0, '45'], why);
    assert.equal(result.reports.at(-1), `refused 45 ${NEW} ${why}`);
  }
  const viaDeploy = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 46), run: DEPLOY_RUN('Deploy server 0.2.0') });
  assert.equal(viaDeploy.image, NEW, 'the Deploy server workflow may deploy too');
});

test('the approval is bound to this attempt of the run and to the image it asked for', () => {
  const cases: Array<[Partial<Lane>, string, Parameters<typeof github>[2]?]> = [
    [{ run: { run_attempt: 2 } }, 'not-the-current-attempt'],
    [{}, 'release-may-not-downgrade', { allow_downgrade: true }],
    [{ tags: { 'server-v0.2.0': 'an-older-commit' } }, 'image-not-released-by-this-run'],
    [{ run: DEPLOY_RUN('Deploy server 0.1.0') }, 'image-not-asked-by-this-run'],
    [{ run: DEPLOY_RUN('Deploy server 0.2.0') }, 'image-not-asked-by-this-run', { allow_downgrade: true }],
  ];
  for (const [lane, why, extra] of cases) {
    const result = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 60, extra), ...lane });
    assert.deepEqual([result.image, result.restarts, result.handled], [OLD, 0, '60'], why);
    assert.equal(result.reports.at(-1), `refused 60 ${NEW} ${why}`);
  }
  const waiting = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 61), jobs: [{ name: 'deploy / deploy', status: 'waiting' }] });
  assert.deepEqual([waiting.image, waiting.handled], [OLD, null]);
  assert.equal(waiting.reports.at(-1), `waiting 61 ${NEW} deploy-job-not-running`, 'the deploy job waits for the approval of this attempt');
  const noTag = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 62), tags: {} });
  assert.equal(noTag.reports.at(-1), `waiting 62 ${NEW} release-tag-unreadable`);
});

test('a run GitHub cannot confirm yet is asked again for a few polls, then refused', () => {
  const unconfirmed: Array<[Partial<Lane>, string]> = [
    [{ run: { status: 'completed' } }, 'run-not-running'],
    [{ approvals: [] }, 'production-not-approved'],
    [{ approvals: [{ ...APPROVED[0], state: 'rejected' }] }, 'production-not-approved'],
    [{ approvals: [{ ...APPROVED[0], user: { login: 'someone' } }] }, 'production-not-approved'],
    [{ approvals: [{ ...APPROVED[0], environments: [{ name: 'chrome-web-store' }] }] }, 'production-not-approved'],
  ];
  for (const [lane, why] of unconfirmed) {
    const first = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 45), ...lane });
    assert.deepEqual([first.image, first.restarts, first.handled, first.attempts], [OLD, 0, null, '45 1'], why);
    assert.equal(first.reports.at(-1), `waiting 45 ${NEW} ${why}`);
    const last = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 45), attempts: '45 9', ...lane });
    assert.deepEqual([last.image, last.handled, last.attempts], [OLD, '45', null], why);
    assert.equal(last.reports.at(-1), `refused 45 ${NEW} ${why}`);
  }
  const limited = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 45), attempts: '45 9', limited: true });
  assert.deepEqual([limited.handled, limited.attempts], [null, '45 9'], 'a rate limit uses up no try');
  assert.equal(limited.reports.at(-1), `waiting 45 ${NEW} run-unreadable-rate-limited`);
  const confirmed = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 45), attempts: '45 3' });
  assert.deepEqual([confirmed.image, confirmed.attempts], [NEW, null], 'confirmed on a later poll, it deploys');
});

test('the tag must name the digest it carries, and a release image must come from the deployment commit', () => {
  const oldDigestNewTag = `docker.io/nghdong/meng-server:9.9.9@sha256:${'a'.repeat(64)}`;
  const forged = deploy({ running: NEW, good: [OLD, NEW, oldDigestNewTag], request: github(oldDigestNewTag, 51),
    registry: [`docker.io/nghdong/meng-server:9.9.9 sha256:${'9'.repeat(64)} ${SHA}`] });
  assert.deepEqual([forged.image, forged.restarts, forged.backups], [NEW, 0, []]);
  assert.equal(forged.reports.at(-1), `refused 51 ${oldDigestNewTag} tag-does-not-name-this-digest`);
  const otherCommit = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 52),
    registry: [`docker.io/nghdong/meng-server:0.2.0 ${NEW.split('@')[1]} deadbeef`] });
  assert.equal(otherCommit.reports.at(-1), `refused 52 ${NEW} image-not-built-from-this-commit`);
  const redeploy = deploy({ running: OLD, good: [OLD, NEW], request: github(NEW, 53), run: DEPLOY_RUN('Deploy server 0.2.0'),
    registry: [`docker.io/nghdong/meng-server:0.2.0 ${NEW.split('@')[1]} deadbeef`] });
  assert.equal(redeploy.image, NEW, 'Deploy server runs an earlier release, built from an earlier commit');
});

test('a deploy cut between the switch and its verdict is finished at the next start', () => {
  const backup = '/backup/pre-0.2.0-20261214T000000Z.sqlite';
  const good = deploy({ running: NEW, good: [OLD, NEW], journal: `42 ${NEW} ${OLD} ${backup}` });
  assert.deepEqual([good.image, good.journal], [NEW, false]);
  assert.equal(good.reports.at(-1), `ok 42 ${NEW} ${backup} tunnel-ok`);
  const bad = deploy({ running: NEW, good: [OLD], journal: `42 ${NEW} ${OLD} ${backup}` });
  assert.deepEqual([bad.image, bad.journal, bad.restarts], [OLD, false, 1]);
  assert.equal(bad.reports.at(-1), `rolled-back 42 ${NEW} ${OLD} ${backup}`);
});

test('a lower version needs allow_downgrade, since an image older than a migration takes the server down', () => {
  const down = deploy({ running: NEW, good: [OLD, NEW], request: github(OLD, 47) });
  assert.deepEqual([down.image, down.restarts], [NEW, 0]);
  assert.equal(down.reports.at(-1), `refused 47 ${OLD} downgrade-from-0.2.0`);
  const asked = deploy({ running: NEW, good: [OLD, NEW], request: github(OLD, 48, { allow_downgrade: true }), run: DEPLOY_RUN('Deploy server 0.1.0 allow-downgrade') });
  assert.equal(asked.image, OLD);
  const ten = `docker.io/nghdong/meng-server:0.10.0@sha256:${'d'.repeat(64)}`;
  assert.equal(deploy({ running: NEW, good: [NEW, ten], request: github(ten, 49) }).image, ten, '0.10.0 is above 0.2.0');
  const fromSha = `docker.io/nghdong/meng-server:${'e'.repeat(40)}`;
  assert.equal(deploy({ running: fromSha, good: [fromSha, OLD], request: github(OLD, 50) }).image, OLD, 'the first release after an image tagged by commit');
});
