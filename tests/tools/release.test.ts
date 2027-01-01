import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MANIFEST, PARTS, PRIVACY_FILES, RELEASE_TS, describeStore, highestTag, nextVersion, permissionSurface, privacyProblem, releaseNotes, storeEdits, WIRE, withStoreLine } from '../../tools/release.ts';
import type { StoreRelease, StoreStatus } from '../../tools/release.ts';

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

test('STORE.md holds a box for the description, for each permission and for the hosts, and none is over the limit of the dashboard', () => {
  const store = readFileSync(join(ROOT, PRIVACY_FILES[1]), 'utf8');
  const box = (title: string): string => store.split(`\n### ${title}\n`)[1]?.split('\n### ')[0]?.match(/```text\n([^]*?)\n```/)?.[1] ?? '';
  const { permissions, optional_permissions } = JSON.parse(manifestText) as { permissions: string[]; optional_permissions: string[] };
  const limits: [string, number][] = [
    ['Description, Vietnamese', 16_000], ['Description, English', 16_000], ['Single purpose description', 1000],
    ...[...permissions, ...optional_permissions, 'Host permission'].map((name): [string, number] => [`${name} justification`, 1000]),
  ];
  for (const [title, limit] of limits) {
    assert.ok(box(title).length > 0, `STORE.md has no box "${title}"`);
    assert.ok(box(title).length <= limit, `"${title}" is over ${limit} characters`);
  }
});

test('release notes list only the changes to their own part, and say so when there is none', () => {
  assert.equal(releaseNotes('server', 'server-v0.1.0', ['Fix the quota (#12)'], 'docker.io/nghdong/meng-server:0.1.1@sha256:x'),
    'Image: `docker.io/nghdong/meng-server:0.1.1@sha256:x`\n\n## Changes since server-v0.1.0\n\n- Fix the quota (#12)\n');
  assert.equal(releaseNotes('extension', null, [], null), '## Changes\n\n- No change to the extension since the start.\n');
  assert.ok(!PARTS.server.some((path) => path.startsWith('apps/extension')) && PARTS.server.includes(':!packages/store-idb'));
  assert.ok(!PARTS.extension.some((path) => path.startsWith('apps/server')) && PARTS.extension.includes(':!packages/store-sqlite'));
});

test('a server release names the contract files that changed, ahead of the changes', () => {
  const notes = releaseNotes('server', 'server-v0.1.0', ['Add a route'], null, ['packages/wire/src/index.ts']);
  assert.ok(notes.indexOf('wire contract changed since server-v0.1.0') < notes.indexOf('## Changes'));
  assert.match(notes, /never changed or removed/);
  assert.match(notes, /MENG_MIN_EXTENSION/);
  assert.deepEqual([...WIRE], ['packages/wire/src', 'packages/domain/src']);
  assert.doesNotMatch(releaseNotes('server', 'server-v0.1.0', ['Fix'], null), /wire contract/, 'no section when the contract stayed');
});

const DRAFT = 'Chrome Web Store: uploaded as a draft, waiting for review and submit in the dashboard.';
const NOON = new Date('2026-12-20T12:00:00Z');
const LATER = new Date('2026-12-21T08:30:00Z');
const live = (version: string, deployPercentage?: number) => ({ state: 'PUBLISHED', distributionChannels: [{ crxVersion: version, deployPercentage }] });
const applied = (releases: StoreRelease[], status: StoreStatus, now: Date): StoreRelease[] => {
  const edits = storeEdits(status, releases, now);
  return releases.map((release) => ({ tag: release.tag, line: edits.find((edit) => edit.tag === release.tag)?.line ?? release.line }));
};

test('the store watch follows a version from review to live, and the one it replaces', () => {
  let releases: StoreRelease[] = [{ tag: 'ext-v0.3.0', line: DRAFT }, { tag: 'ext-v0.4.0', line: DRAFT }];
  const inReview: StoreStatus = { publishedItemRevisionStatus: live('0.3.0', 100), submittedItemRevisionStatus: { state: 'PENDING_REVIEW', distributionChannels: [{ crxVersion: '0.4.0' }] } };

  assert.deepEqual(storeEdits(inReview, releases, NOON), [
    { tag: 'ext-v0.3.0', line: 'Chrome Web Store: live since 2026-12-20 12:00 UTC, for 100% of users.', latest: false, tell: false },
    { tag: 'ext-v0.4.0', line: 'Chrome Web Store: in review since 2026-12-20 12:00 UTC.', latest: false, tell: false },
  ], 'an older version that is live is not marked latest, and a review is nothing to tell');
  releases = applied(releases, inReview, NOON);
  assert.deepEqual(storeEdits(inReview, releases, LATER), [], 'the same answer later changes nothing, so the time stays');

  const approved: StoreStatus = { publishedItemRevisionStatus: live('0.4.0', 100) };
  assert.deepEqual(storeEdits(approved, releases, LATER), [
    { tag: 'ext-v0.3.0', line: 'Chrome Web Store: replaced by 0.4.0 on 2026-12-21 08:30 UTC.', latest: false, tell: false },
    { tag: 'ext-v0.4.0', line: 'Chrome Web Store: live since 2026-12-21 08:30 UTC, for 100% of users.', latest: true, tell: true },
  ]);
  releases = applied(releases, approved, LATER);
  assert.deepEqual(storeEdits(approved, releases, new Date('2026-12-22T00:00:00Z')), []);
});

test('a staged rollout keeps the time it went live, and a first run marks what is live today', () => {
  const releases = [{ tag: 'ext-v0.4.0', line: 'Chrome Web Store: live since 2026-12-20 12:00 UTC, for 10% of users.' }];
  assert.deepEqual(storeEdits({ publishedItemRevisionStatus: live('0.4.0', 50) }, releases, LATER),
    [{ tag: 'ext-v0.4.0', line: 'Chrome Web Store: live since 2026-12-20 12:00 UTC, for 50% of users.', latest: false, tell: false }],
    'already live: not marked latest again, and nothing to tell');
  assert.deepEqual(storeEdits({ publishedItemRevisionStatus: live('0.4.0') }, [{ tag: 'ext-v0.4.0', line: DRAFT }, { tag: 'ext-v0.2.1', line: DRAFT }], NOON).map((edit) => edit.line), [
    'Chrome Web Store: live since 2026-12-20 12:00 UTC.',
    'Chrome Web Store: replaced by 0.4.0 on 2026-12-20 12:00 UTC.',
  ], 'a percentage the store leaves out is not invented');
});

test('a rejection or a cancelled submission settles the line, and a submission without a version is the newest release', () => {
  const releases = [{ tag: 'ext-v0.4.0', line: 'Chrome Web Store: live since 2026-12-20 12:00 UTC, for 100% of users.' }, { tag: 'ext-v0.5.0', line: DRAFT }];
  const rejected: StoreStatus = { publishedItemRevisionStatus: live('0.4.0', 100), submittedItemRevisionStatus: { state: 'REJECTED' } };
  assert.deepEqual(storeEdits(rejected, releases, LATER), [
    { tag: 'ext-v0.5.0', line: 'Chrome Web Store: rejected on 2026-12-21 08:30 UTC: the reason is in the email from the store and in the dashboard.', latest: false, tell: true },
  ]);
  const settled = applied(releases, rejected, LATER);
  const next: StoreRelease[] = [...settled, { tag: 'ext-v0.5.1', line: DRAFT }];
  assert.deepEqual(storeEdits({ publishedItemRevisionStatus: live('0.5.1', 100) }, next, LATER).map((edit) => edit.tag), ['ext-v0.4.0', 'ext-v0.5.1'],
    'the rejected 0.5.0 keeps its line when 0.5.1 replaces 0.4.0');
  assert.deepEqual(storeEdits({ publishedItemRevisionStatus: live('0.4.0', 100), submittedItemRevisionStatus: { state: 'PUBLISHED' } }, releases, LATER), [],
    'a submitted revision that reads published, with no version, does not make the newest draft live or latest');
  assert.deepEqual(storeEdits({ submittedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: '0.5.0' }] } }, releases, LATER), [],
    'only the published revision says what is live');
  assert.equal(storeEdits({ submittedItemRevisionStatus: { state: 'STAGED', distributionChannels: [{ crxVersion: '0.5.0' }] } }, releases, LATER)[0]?.line,
    'Chrome Web Store: approved and staged since 2026-12-21 08:30 UTC: publish it in the dashboard.');
});

test('the store watch shows a state it does not know as the store spells it, and a takedown on the live version', () => {
  const releases = [{ tag: 'ext-v0.4.0', line: DRAFT }, { tag: 'ext-v0.5.0', line: DRAFT }, { tag: 'server-v0.3.1', line: 'Image: x' }];
  assert.deepEqual(storeEdits({ publishedItemRevisionStatus: live('0.4.0', 100), takenDown: true, submittedItemRevisionStatus: { state: 'IN_SECOND_LOOK', distributionChannels: [{ crxVersion: '0.5.0' }] } }, releases, NOON).map((edit) => edit.line), [
    'Chrome Web Store: taken down for a policy violation on 2026-12-20 12:00 UTC: read the dashboard.',
    'Chrome Web Store: IN_SECOND_LOOK since 2026-12-20 12:00 UTC.',
  ]);
  assert.deepEqual(storeEdits({}, releases, NOON), [], 'nothing published and nothing submitted: no line is touched');
  assert.deepEqual(describeStore({ publishedItemRevisionStatus: live('0.4.0', 100), warned: true }), [
    '- published: PUBLISHED 0.4.0 (100%)', '- submitted: none', '- warned for a policy violation: read the dashboard before it is taken down',
  ]);
});

test('the store line replaces the one the release workflow wrote, and goes on top of other notes', () => {
  assert.equal(withStoreLine(`${DRAFT}\r\n\r\n## Changes`, 'Chrome Web Store: live.'), 'Chrome Web Store: live.\n\n## Changes');
  assert.equal(withStoreLine('## Changes\n- x', 'Chrome Web Store: live.'), 'Chrome Web Store: live.\n\n## Changes\n- x');
});
