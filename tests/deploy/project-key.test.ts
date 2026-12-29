import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const DEPLOY = join(import.meta.dirname, '../../deploy/gcp');
const IMAGE = `docker.io/nghdong/meng-server:0.2.0@sha256:${'b'.repeat(64)}`;
const WITH_KEY = '{"payers":{"project":true}}';
const NO_KEY = '{"payers":{"project":false}}';

/** Runs a script of deploy/gcp with `shims` in place of the commands it calls. Each shim finds its files in `$FAKE`. */
function run(script: string, args: string[], shims: Record<string, string>, env: Record<string, string> = {}): { code: number | null; out: string; file: (name: string) => string | null } {
  const fake = mkdtempSync(join(tmpdir(), 'meng-key-'));
  try {
    for (const [name, text] of Object.entries(shims)) {
      writeFileSync(join(fake, name), `#!/bin/sh\n${text}\n`);
      chmodSync(join(fake, name), 0o755);
    }
    writeFileSync(join(fake, 'image'), `${IMAGE}\n`);
    const ran = spawnSync('sh', [join(DEPLOY, script), ...args], {
      encoding: 'utf8',
      env: { PATH: `${fake}:${process.env.PATH ?? ''}`, FAKE: fake, MENG_STATE: fake, MENG_RUN: join(fake, 'run'), MENG_KEY_WAIT: '0', MENG_KEY_TRIES: '3', MENG_KEY_INTERVAL: '0', ...env },
    });
    const files = new Map(['run/server.env', 'started', 'asked', 'statuses'].map((name) => [name, existsSync(join(fake, name)) ? readFileSync(join(fake, name), 'utf8') : null]));
    return { code: ran.status, out: ran.stdout + ran.stderr, file: (name) => files.get(name) ?? null };
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

/** start.sh, where reading the Anthropic key runs `key` and every other secret but `lost` reads as "value-of-<name>". */
const start = (key: string, lost = ''): ReturnType<typeof run> => run('start.sh', [], {
  gcloud: String.raw`
case "$*" in
  *"--secret meng-anthropic-api-key"*) echo asked >> "$FAKE/asked"; ${key} ;;
  *"--secret ${lost === '' ? 'none' : lost} "*) exit 1 ;;
  *"--secret "*) printf 'value-of-%s' "$6" ;;
esac`,
  docker: 'case "$*" in *" up "*) echo up > "$FAKE/started" ;; esac',
});
const DELETED = "echo 'NOT_FOUND: Secret not found or has no versions' >&2; exit 1";

test('start.sh passes the Anthropic key on, and says nothing about it', () => {
  const { code, out, file } = start("printf 'sk-real'");
  assert.equal(code, 0);
  assert.match(file('run/server.env') ?? '', /^ANTHROPIC_API_KEY=sk-real$/m);
  assert.equal(file('started'), 'up\n');
  assert.equal(out, '');
});

test('a read that fails once is tried again, and the server gets the key', () => {
  const { file } = start('[ "$(wc -l < "$FAKE/asked")" -gt 1 ] || exit 1; printf sk-real');
  assert.match(file('run/server.env') ?? '', /^ANTHROPIC_API_KEY=sk-real$/m);
});

test('with the key gone, the server still starts and the log says why', () => {
  for (const key of [DELETED, 'exit 0']) {
    const { code, out, file } = start(key);
    assert.equal(code, 0);
    assert.equal(file('started'), 'up\n');
    assert.match(file('run/server.env') ?? '', /^ANTHROPIC_API_KEY=$/m);
    assert.equal(file('asked'), 'asked\n'.repeat(3));
    assert.match(out, /no free lookups/);
    if (key === DELETED) assert.match(out, /NOT_FOUND/);
  }
});

test('any other secret that cannot be read still stops the start', () => {
  const { code, file } = start("printf 'sk-real'", 'meng-signing-key');
  assert.notEqual(code, 0);
  assert.equal(file('started'), null);
});

const answer = (body: string | null): Record<string, string> => ({ curl: body === null ? 'echo asked >> "$FAKE/asked"; printf "\\n403"' : `printf '%s\\n200' '${body}'` });

test('project-key.sh tells a key from no key, and from no answer', () => {
  assert.equal(run('project-key.sh', [], answer(WITH_KEY)).code, 0);
  const missing = run('project-key.sh', [], answer(NO_KEY));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /no free lookups/);
  const silent = run('project-key.sh', [], answer(null));
  assert.equal(silent.code, 2);
  assert.match(silent.out, /HTTP 403/);
  assert.equal(silent.file('asked'), 'asked\n'.repeat(3));
  for (const odd of ['<html>Bad gateway</html>', '{}']) assert.equal(run('project-key.sh', [], answer(odd)).code, 2);
});

test('project-key.sh passes when Meng runs without the key on purpose, and an unset variable is not a purpose', () => {
  assert.equal(run('project-key.sh', [], answer(NO_KEY), { MENG_PROJECT_KEY: 'none' }).code, 0);
  assert.equal(run('project-key.sh', [], answer(NO_KEY), { MENG_PROJECT_KEY: '' }).code, 1);
});

test('a deploy that comes up without the key is recorded live and fails the job; no answer does not fail it', () => {
  const deploy = (body: string | null, env: Record<string, string> = {}): ReturnType<typeof run> => run('deploy.sh', [IMAGE], {
    ...answer(body),
    gh: 'case "$*" in *statuses*) echo "$*" >> "$FAKE/statuses" ;; *) cat > /dev/null; echo 42 ;; esac',
    gcloud: `case "$*" in *get-guest-attributes*) echo 'ok 42 ${IMAGE} /backup/x tunnel-ok' ;; esac`,
  }, { GITHUB_RUN_ID: '7', GITHUB_SHA: 'c0ffee', GITHUB_RUN_ATTEMPT: '1', ...env });
  assert.equal(deploy(WITH_KEY).code, 0);
  const missing = deploy(NO_KEY);
  assert.equal(missing.code, 1);
  assert.match(missing.file('statuses') ?? '', /state=success/);
  assert.match(missing.out, /no free lookups/);
  assert.equal(deploy(NO_KEY, { MENG_PROJECT_KEY: 'none' }).code, 0);
  assert.equal(deploy(null).code, 0);
});
