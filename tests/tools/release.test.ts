import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MANIFEST, PARTS, PRIVACY_FILES, RELEASE_TS, highestTag, nextVersion, permissionSurface, privacyProblem, releaseNotes, routeNames, compatSource, compatProblems, checkCompat, versionOfImage, WIRE } from '../../tools/release.ts';

const ROOT = join(import.meta.dirname, '../..');
const manifestText = readFileSync(join(ROOT, MANIFEST), 'utf8');
const releaseText = readFileSync(join(ROOT, RELEASE_TS), 'utf8');

test('the next version follows the highest tag of its own prefix, compared as numbers', () => {
  const tags = ['server-v0.9.0', 'server-v0.10.0', 'ext-v3.0.0', 'server-vX', 'v9.9.9', 'server-v0.10.0-rc1'];
  assert.equal(highestTag(tags, 'server-v'), '0.10.0', '0.10.0 is above 0.9.0, and a tag that is not x.y.z is ignored');
  assert.deepEqual(nextVersion(tags, 'server-v', 'patch'), { version: '0.10.1', previousTag: 'server-v0.10.0' });
  assert.equal(nextVersion(tags, 'server-v', 'minor').version, '0.11.0');
  assert.equal(nextVersion(tags, 'server-v', 'major').version, '1.0.0');
  assert.deepEqual(nextVersion([], 'server-v', 'minor'), { version: '0.1.0', previousTag: null }, 'the first server release');
});

test('the extension starts above the version already in the store, which has no tag', () => {
  assert.deepEqual(nextVersion([], 'ext-v', 'patch', '0.2.0'), { version: '0.2.1', previousTag: null });
  assert.equal(nextVersion(['ext-v0.2.4'], 'ext-v', 'patch', '0.2.0').version, '0.2.5', 'a tag above the floor wins');
  assert.equal(nextVersion(['ext-v0.2.4'], 'ext-v', 'patch', '0.3.0').version, '0.3.1', 'a floor above the tags wins');
  assert.throws(() => nextVersion([], 'ext-v', 'patch', 'v0.2'), /not a version/);
});

test('an explicit version must be above every version released, so the store never sees a number twice', () => {
  assert.equal(nextVersion(['ext-v0.2.1'], 'ext-v', 'patch', '0.2.0', '0.3.0').version, '0.3.0');
  assert.throws(() => nextVersion(['ext-v0.2.1'], 'ext-v', 'patch', '0.2.0', '0.2.1'), /not above 0\.2\.1/);
  assert.throws(() => nextVersion([], 'ext-v', 'patch', '0.2.0', '0.1.9'), /not above 0\.2\.0/);
  assert.throws(() => nextVersion([], 'ext-v', 'patch', null, '1.0'), /not a version/);
  assert.equal(nextVersion([], 'server-v', 'patch', null, '0.0.0').version, '0.0.0', 'with nothing released, any version goes');
});

test('a permission change needs the privacy page and STORE.md in the same PR; other manifest edits do not', () => {
  const before = permissionSurface(manifestText, releaseText);
  const parsed = JSON.parse(manifestText) as Record<string, unknown> & { permissions: string[]; host_permissions: string[] };
  const withTabs = permissionSurface(JSON.stringify({ ...parsed, permissions: [...parsed.permissions, 'tabs'] }), releaseText);
  const withHost = permissionSurface(JSON.stringify({ ...parsed, host_permissions: [...parsed.host_permissions, 'https://example.com/*'] }), releaseText);
  const newBackend = permissionSurface(manifestText, releaseText.replace(/export const DEFAULT_BACKEND = '[^']*'/, "export const DEFAULT_BACKEND = 'https://other.example'"));
  const newVersion = permissionSurface(JSON.stringify({ ...parsed, version: '9.9.9', description: 'x' }), releaseText);

  assert.equal(privacyProblem(before, newVersion, [MANIFEST]), null, 'the version and description are not permissions');
  for (const after of [withTabs, withHost, newBackend]) {
    assert.match(privacyProblem(before, after, [MANIFEST]) ?? '', /privacy\.html and apps\/extension\/STORE\.md must change/);
    assert.match(privacyProblem(before, after, [MANIFEST, PRIVACY_FILES[0]]) ?? '', /^[^]*STORE\.md must change/);
    assert.equal(privacyProblem(before, after, [MANIFEST, ...PRIVACY_FILES]), null);
  }
  assert.notEqual(permissionSurface(null, releaseText), before, 'a manifest that did not exist before counts as a change');
});

test('release notes list only the changes to their own part, and say so when there is none', () => {
  assert.equal(releaseNotes('server', 'server-v0.1.0', ['Fix the quota (#12)'], 'docker.io/nghdong/meng-server:0.1.1@sha256:x'),
    'Image: `docker.io/nghdong/meng-server:0.1.1@sha256:x`\n\n## Changes since server-v0.1.0\n\n- Fix the quota (#12)\n');
  assert.equal(releaseNotes('extension', null, [], null), '## Changes\n\n- No change to the extension since the start.\n');
  assert.ok(!PARTS.server.some((path) => path.startsWith('apps/extension')) && PARTS.server.includes(':!packages/store-idb'));
  assert.ok(!PARTS.extension.some((path) => path.startsWith('apps/server')) && PARTS.extension.includes(':!packages/store-sqlite'));
});

const LIVE = `docker.io/nghdong/meng-server:0.1.0@sha256:${'a'.repeat(64)}`;

test('the live server version comes from the image the VM runs', () => {
  assert.equal(versionOfImage(LIVE), '0.1.0');
  assert.equal(versionOfImage('docker.io/nghdong/meng-server:9f1a6f7'), null, 'an image pushed by hand has no release');
  assert.equal(versionOfImage(`docker.io/other/meng-server:0.1.0@sha256:${'a'.repeat(64)}`), null);
  assert.deepEqual([...WIRE], ['packages/wire/src', 'packages/domain/src']);
});

test('compat checks every route a client calls, both ways, and names what broke', () => {
  const wire = readFileSync(join(ROOT, 'packages/wire/src/index.ts'), 'utf8');
  const routes = routeNames(wire);
  assert.ok(routes.includes('POST /v1/lookups') && routes.includes('POST /oauth/token'), 'the oauth routes are part of the contract');
  assert.ok(routes.every((route) => /^[A-Z]+ \//.test(route)));
  const source = compatSource('/s.ts', '/c.ts', ['POST /v1/a', 'GET /v1/b']);
  assert.match(source, /export const takes\d+: Server\["POST \/v1\/a" & keyof Server\]\['request'\] = null as unknown as Client\["POST \/v1\/a"\]\['request'\];/);
  assert.match(source, /export const answers\d+: Client\["GET \/v1\/b"\]\['response'\]/);
  const line = (prefix: string, route: string) => source.split('\n').findIndex((text) => text.startsWith(prefix) && text.includes(route)) + 1;
  const out = [
    `/tmp/x/compat.ts(${line('export const has', 'POST /v1/a')},20): error TS2322`,
    `/tmp/x/compat.ts(${line('export const takes', 'POST /v1/a')},20): error TS2322`,
    `/tmp/x/compat.ts(${line('export const answers', 'GET /v1/b')},20): error TS2322`,
  ].join('\n');
  assert.deepEqual(compatProblems(source, out), ['POST /v1/a: the server has no such route', 'GET /v1/b: this client cannot read what the server answers'],
    'a missing route is named once');
});

test('a server release names the contract files that changed, ahead of the changes', () => {
  const notes = releaseNotes('server', 'server-v0.1.0', ['Add a route'], null, ['packages/wire/src/index.ts']);
  assert.ok(notes.indexOf('wire contract changed since server-v0.1.0') < notes.indexOf('## Changes'));
  assert.match(notes, /never changed or removed/);
  assert.doesNotMatch(releaseNotes('server', 'server-v0.1.0', ['Fix'], null), /wire contract/, 'no section when the contract stayed');
  const live = releaseNotes('server', 'server-v0.3.0', ['Add a route'], null, ['packages/wire/src/index.ts'], 'server-v0.1.0');
  assert.match(live, /contract changed since server-v0\.1\.0/, 'the contract is compared with the server live on the VM');
  assert.match(live, /## Changes since server-v0\.3\.0/, 'the changes still list what is new since the last release');
});

test('compat runs tsc and catches each kind of break, and lets additions through', () => {
  const dir = mkdtempSync(join(tmpdir(), 'meng-compat-test-'));
  const wire = (name: string, routes: string) => {
    const file = join(dir, `${name}.ts`);
    writeFileSync(file, `type Open<T extends string> = T | (string & { readonly __open?: never });\nexport interface Routes {\n${routes}\n}\n`);
    return file;
  };
  try {
    const old = wire('old', [
      "  'POST /v1/a': { request: { ids: { id: string }[] }; response: { state: Open<'on' | 'off'> } };",
      "  'GET /v1/b': { request: null; response: { n: number } };",
    ].join('\n'));
    const grown = wire('grown', [
      "  'POST /v1/a': { request: { ids: { id: string; note?: string }[] }; response: { state: 'on' | 'off' | 'paused'; extra: string } };",
      "  'GET /v1/b': { request: null; response: { n: number } };",
      "  'GET /v1/c': { request: null; response: null };",
    ].join('\n'));
    const narrowed = wire('narrowed', [
      "  'POST /v1/a': { request: { ids: { id: string }[]; strict: boolean }; response: { state: Open<'on' | 'off'> } };",
      "  'GET /v1/b': { request: null; response: { n: string } };",
    ].join('\n'));
    const unions = wire('unions', [
      "  'POST /v1/a': { request: { ids: { id: string }[] }; response: { state: Open<'on' | 'off'> } };",
      "  'POST /v1/t': { request: { kind: 'a'; x: string } | { kind: 'b'; y: string }; response: null };",
      "  'POST /v1/m': { request: { meta?: { a: string }; at: { b: string } | null }; response: null };",
    ].join('\n'));
    const unionsGrown = wire('unionsGrown', [
      "  'POST /v1/t': { request: { kind: 'a'; x: string } | { kind: 'b'; y: string; z?: string }; response: null };",
      "  'POST /v1/m': { request: { meta?: { a: string; c?: string }; at: { b: string; d?: string } | null }; response: null };",
    ].join('\n'));
    assert.deepEqual(checkCompat(unions, unions), [], 'a union, an optional object and a nullable object agree with themselves');
    assert.deepEqual(checkCompat(unions, unionsGrown).sort(), [
      'POST /v1/m: this client sends a field the server does not know',
      'POST /v1/t: this client sends a field the server does not know',
    ], 'a new field inside one branch of a union, an optional object or a nullable object');
    assert.deepEqual(checkCompat(grown, old), [], 'a new route, a new answer field and a grown Open list do not break an old client');
    assert.deepEqual(checkCompat(narrowed, old).sort(), [
      'GET /v1/b: this client cannot read what the server answers',
      'POST /v1/a: the server refuses the request this client sends',
    ]);
    assert.deepEqual(checkCompat(old, grown).sort(), [
      'GET /v1/c: the server has no such route',
      'POST /v1/a: this client cannot read what the server answers',
      'POST /v1/a: this client sends a field the server does not know',
    ], 'a new client against an old server: a missing route, an answer field it expects, and an optional field deep in a list');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
