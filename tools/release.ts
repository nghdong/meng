import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

/** Helpers of the release workflows in `.github/workflows`.
 *
 *  `bun tools/release.ts next --prefix <p> --bump patch|minor|major [--floor <x.y.z>] [--version <x.y.z>]`
 *    prints the next version after the highest `<p>x.y.z` tag (and after `--floor`), or checks an explicit `--version`.
 *  `bun tools/release.ts notes --since <tag> --part server|extension [--image <ref>]`
 *    prints the release notes: the commits since `<tag>` that touch that part, newest first.
 *  `bun tools/release.ts privacy --base <commit>`
 *    fails when the extension's permissions changed since `<commit>` but `privacy.html` or `STORE.md` did not.
 *  `bun tools/release.ts store --status <file> [--dry-run]`
 *    reads the Chrome Web Store status (`deploy/chrome-web-store/status.sh`), rewrites the first line of each `ext-v*` release
 *    whose store state changed, and comments on the open PRs labelled `wait-for-store` when the newest one changes. */

export type Bump = 'patch' | 'minor' | 'major';
export const BUMPS: readonly Bump[] = ['patch', 'minor', 'major'];
type Triple = readonly [number, number, number];

const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
export function parseVersion(text: string): Triple | null {
  const match = SEMVER.exec(text);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}
const compare = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const show = (version: Triple): string => version.join('.');

/** The highest version among `tags` that read `<prefix>x.y.z`. Other tags are ignored. */
export function highestTag(tags: readonly string[], prefix: string): string | null {
  let best: Triple | null = null;
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue;
    const version = parseVersion(tag.slice(prefix.length));
    if (version !== null && (best === null || compare(version, best) > 0)) best = version;
  }
  return best === null ? null : show(best);
}

export interface NextVersion { version: string; previousTag: string | null }

/** The version a release gets. `floor` is a version already shipped without a tag (the extension's `manifest.json`).
 *  An explicit `version` must be above both the last tag and the floor, so a release never reuses or goes below a number the store has seen. */
export function nextVersion(tags: readonly string[], prefix: string, bump: Bump, floor: string | null = null, explicit: string | null = null): NextVersion {
  const last = highestTag(tags, prefix);
  const floorVersion = floor === null ? null : parseVersion(floor);
  if (floor !== null && floorVersion === null) throw new Error(`the floor ${floor} is not a version such as 0.2.0`);
  const candidates = [last === null ? null : parseVersion(last), floorVersion].filter((version) => version !== null);
  const base = candidates.reduce<Triple>((high, version) => (compare(version, high) > 0 ? version : high), [0, 0, 0]);
  const previousTag = last === null ? null : `${prefix}${last}`;
  if (explicit !== null) {
    const wanted = parseVersion(explicit);
    if (wanted === null) throw new Error(`${explicit} is not a version such as 0.2.1`);
    if (candidates.length > 0 && compare(wanted, base) <= 0) throw new Error(`${explicit} is not above ${show(base)}, the last version released`);
    return { version: explicit, previousTag };
  }
  const [major, minor, patch] = base;
  const version: Triple = bump === 'major' ? [major + 1, 0, 0] : bump === 'minor' ? [major, minor + 1, 0] : [major, minor, patch + 1];
  return { version: show(version), previousTag };
}

/** What each release ships, as git pathspecs: the server image holds the webapp, the extension zip none of the server. */
export const PARTS = {
  server: ['apps/server', 'apps/web', 'packages', ':!packages/store-idb', 'Dockerfile', 'bun.lock'],
  extension: ['apps/extension', 'packages', ':!packages/store-sqlite', 'assets/brand', 'bun.lock'],
} as const;
export type Part = keyof typeof PARTS;

/** The contract between the extension and the server: the JSON on the wire and the types it carries.
 *  The server only adds to it, because the extensions installed keep calling what they shipped with (decisions.md). */
export const WIRE = ['packages/wire/src', 'packages/domain/src'] as const;

/** `wire` lists the contract files changed since `since`, so a server release says so where Đông reads before he approves the deploy. */
export function releaseNotes(part: Part, since: string | null, subjects: readonly string[], image: string | null, wire: readonly string[] = []): string {
  const lines = subjects.length > 0 ? subjects.map((subject) => `- ${subject}`) : [`- No change to the ${part} since ${since ?? 'the start'}.`];
  const changes = since === null ? '## Changes' : `## Changes since ${since}`;
  const contract = wire.length === 0 ? [] : [
    `## The wire contract changed since ${since ?? 'the start'}`, '',
    'The extensions installed keep calling this server: a route or field may be added, never changed or removed. If this release breaks what an older extension calls, wait until the new extension is in the store, then raise `MENG_MIN_EXTENSION` in `deploy/gcp/compose.yaml` and copy it to the VM, so the older ones ask their user to update.', '',
    ...wire.map((file) => `- \`${file}\``), '',
  ];
  return [...(image === null ? [] : [`Image: \`${image}\``, '']), ...contract, changes, '', ...lines, ''].join('\n');
}

export const MANIFEST = 'apps/extension/manifest.json';
export const RELEASE_TS = 'apps/extension/release.ts';
export const PRIVACY_FILES = ['apps/web/public/privacy.html', 'apps/extension/STORE.md'] as const;
const PERMISSION_FIELDS = ['permissions', 'optional_permissions', 'host_permissions', 'optional_host_permissions', 'content_scripts', 'externally_connectable', 'web_accessible_resources'];

/** What the extension may reach: the permission fields of the manifest, and `DEFAULT_BACKEND`, whose origin the build adds to the host permissions. */
export function permissionSurface(manifest: string | null, releaseTs: string | null): string {
  const fields = manifest === null ? {} : JSON.parse(manifest) as Record<string, unknown>;
  const backend = releaseTs === null ? null : /export const DEFAULT_BACKEND = '([^']*)'/.exec(releaseTs)?.[1] ?? null;
  return JSON.stringify({ ...Object.fromEntries(PERMISSION_FIELDS.map((field) => [field, fields[field] ?? null])), backend });
}

/** The PR's problem, or null. The store asks for a justification of every permission, and the privacy page must name every host. */
export function privacyProblem(before: string, after: string, changed: readonly string[]): string | null {
  if (before === after) return null;
  const missing = PRIVACY_FILES.filter((file) => !changed.includes(file));
  if (missing.length === 0) return null;
  return `the extension's permissions or default backend changed, so ${missing.join(' and ')} must change in the same PR: `
    + 'the privacy page names every host the extension talks to, and STORE.md holds the justification the Chrome Web Store asks for each permission';
}

/** The answer of the Chrome Web Store's fetchStatus (API v2), as far as the store watch reads it.
 *  Each state is an open list: a state this code does not know is shown as the store spells it. */
export interface StoreStatus {
  publishedItemRevisionStatus?: StoreRevision;
  submittedItemRevisionStatus?: StoreRevision;
  takenDown?: boolean;
  warned?: boolean;
}
export interface StoreRevision {
  state?: string;
  distributionChannels?: readonly { crxVersion?: string; deployPercentage?: number }[];
}
/** An `ext-v*` release that is neither a draft nor a pre-release, with the first line of its notes. */
export interface StoreRelease { tag: string; line: string }
/** `latest`: mark the release latest, because it is the newest extension and has just gone live.
 *  `tell`: the newest extension changed state, which the PRs labelled `wait-for-store` hear about. */
export interface StoreEdit { tag: string; line: string; latest: boolean; tell: boolean }

export const STORE_LINE = 'Chrome Web Store: ';
export const STORE_LABEL = 'wait-for-store';
const EXT_PREFIX = 'ext-v';
const STAMPED = /^Chrome Web Store: (.*?) (\d{4}-\d\d-\d\d \d\d:\d\d UTC)/;
const LIVE = 'live since';
const IN_REVIEW = 'in review since';
/** A line that says how a version's story ended. A later state of the store does not rewrite it. */
const LIVE_STATES = new Set(['PUBLISHED', 'PUBLISHED_TO_TESTERS']);
const SETTLED = /^(?:rejected on|submission cancelled on|replaced by \S+ on)$/;

export const storeStamp = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

interface Wording { phrase: string; tail: string }

function wordingOf(state: string, percentage: number | undefined, takenDown: boolean): Wording {
  if (takenDown && LIVE_STATES.has(state)) {
    return { phrase: 'taken down for a policy violation on', tail: ': read the dashboard.' };
  }
  switch (state) {
    case 'PENDING_REVIEW': return { phrase: IN_REVIEW, tail: '.' };
    case 'STAGED': return { phrase: 'approved and staged since', tail: ': publish it in the dashboard.' };
    case 'PUBLISHED': return { phrase: LIVE, tail: percentage === undefined ? '.' : `, for ${percentage}% of users.` };
    case 'PUBLISHED_TO_TESTERS': return { phrase: 'live for trusted testers since', tail: '.' };
    case 'REJECTED': return { phrase: 'rejected on', tail: ': the reason is in the email from the store and in the dashboard.' };
    case 'CANCELLED': return { phrase: 'submission cancelled on', tail: '.' };
    default: return { phrase: `${state} since`, tail: '.' };
  }
}

const versionOf = (tag: string): Triple | null => (tag.startsWith(EXT_PREFIX) ? parseVersion(tag.slice(EXT_PREFIX.length)) : null);

/** The new first line of each release whose store state changed, given the store's answer at `now`.
 *  A line keeps its time while its state stays the same, so the same answer twice changes nothing.
 *  A submitted revision that names no version is the newest release that is not live: the store takes uploads only from releases.
 *  Only the published revision can make a release live, so a draft is never marked live or latest. */
export function storeEdits(status: StoreStatus, releases: readonly StoreRelease[], now: Date): StoreEdit[] {
  const known = releases.flatMap((release) => {
    const version = versionOf(release.tag);
    return version === null ? [] : [{ ...release, version }];
  });
  if (known.length === 0) return [];
  const newest = known.reduce((high, release) => (compare(release.version, high.version) > 0 ? release : high));
  const wanted = new Map<string, Wording>();
  const takenDown = status.takenDown === true;

  // Only the published revision says what is live: a submitted revision that reads published is not trusted for it.
  const submitted = status.submittedItemRevisionStatus;
  if (submitted?.state !== undefined && !LIVE_STATES.has(submitted.state)) {
    const named = (submitted.distributionChannels ?? []).flatMap((channel) => (channel.crxVersion === undefined ? [] : [{ version: channel.crxVersion, percentage: channel.deployPercentage }]));
    const live = new Set((status.publishedItemRevisionStatus?.distributionChannels ?? []).map((channel) => channel.crxVersion));
    const channels = named.length > 0 ? named : live.has(show(newest.version)) ? [] : [{ version: show(newest.version), percentage: undefined }];
    for (const channel of channels) wanted.set(channel.version, wordingOf(submitted.state, channel.percentage, takenDown));
  }
  const published = status.publishedItemRevisionStatus;
  let highestLive: Triple | null = null;
  if (published?.state !== undefined) {
    for (const channel of published.distributionChannels ?? []) {
      if (channel.crxVersion === undefined) continue;
      wanted.set(channel.crxVersion, wordingOf(published.state, channel.deployPercentage, takenDown));
      const version = parseVersion(channel.crxVersion);
      if (version !== null && (highestLive === null || compare(version, highestLive) > 0)) highestLive = version;
    }
  }

  const edits: StoreEdit[] = [];
  for (const release of known) {
    const old = STAMPED.exec(release.line);
    let wording = wanted.get(show(release.version));
    if (wording === undefined) {
      if (highestLive === null || compare(release.version, highestLive) >= 0 || (old !== null && SETTLED.test(old[1]))) continue;
      wording = { phrase: `replaced by ${show(highestLive)} on`, tail: '.' };
    }
    const stamp = old !== null && old[1] === wording.phrase ? old[2] : storeStamp(now);
    const line = `${STORE_LINE}${wording.phrase} ${stamp}${wording.tail}`;
    if (line === release.line) continue;
    const isNewest = release.tag === newest.tag;
    edits.push({
      tag: release.tag,
      line,
      latest: isNewest && wording.phrase === LIVE && old?.[1] !== LIVE,
      tell: isNewest && wording.phrase !== IN_REVIEW && old?.[1] !== wording.phrase,
    });
  }
  return edits;
}

/** The notes with their first line set to `line`: the line the release workflow wrote is replaced, other notes get it on top. */
export function withStoreLine(body: string, line: string): string {
  const lines = body.split(/\r?\n/);
  if (lines[0]?.startsWith(STORE_LINE)) return [line, ...lines.slice(1)].join('\n');
  return [line, '', ...lines].join('\n');
}

/** One line per revision, for the job summary. */
export function describeStore(status: StoreStatus): string[] {
  const revision = (name: string, value: StoreRevision | undefined): string => {
    if (value === undefined) return `- ${name}: none`;
    const channels = (value.distributionChannels ?? []).map((channel) => `${channel.crxVersion ?? '?'}${channel.deployPercentage === undefined ? '' : ` (${channel.deployPercentage}%)`}`);
    return `- ${name}: ${value.state ?? '?'} ${channels.join(', ')}`.trimEnd();
  };
  return [
    revision('published', status.publishedItemRevisionStatus),
    revision('submitted', status.submittedItemRevisionStatus),
    ...(status.takenDown === true ? ['- taken down for a policy violation: read the dashboard'] : []),
    ...(status.warned === true ? ['- warned for a policy violation: read the dashboard before it is taken down'] : []),
  ];
}

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
const gh = (...args: string[]): string => execFileSync('gh', args, { encoding: 'utf8' });
const nonEmpty = (text: string): string[] => text.split('\n').filter((line) => line !== '');
const at = (commit: string, path: string): string | null => {
  try {
    return git('show', `${commit}:${path}`);
  } catch {
    return null;
  }
};

function output(name: string, value: string): void {
  console.log(`${name}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      prefix: { type: 'string' }, bump: { type: 'string', default: 'patch' }, floor: { type: 'string' }, version: { type: 'string' }, base: { type: 'string' },
      since: { type: 'string' }, part: { type: 'string' }, image: { type: 'string' }, status: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
    },
  });
  if (command === 'next') {
    if (values.prefix === undefined) throw new Error('next needs --prefix, such as server-v or ext-v');
    const bump = values.bump as Bump;
    if (!BUMPS.includes(bump)) throw new Error(`--bump must be one of ${BUMPS.join(', ')}`);
    const tags = git('tag', '--list', `${values.prefix}*`).split('\n').filter((tag) => tag !== '');
    const explicit = values.version === undefined || values.version === '' ? null : values.version;
    const { version, previousTag } = nextVersion(tags, values.prefix, bump, values.floor ?? null, explicit);
    output('version', version);
    output('tag', `${values.prefix}${version}`);
    output('previous_tag', previousTag ?? '');
    return 0;
  }
  if (command === 'notes') {
    const part = values.part as Part;
    if (!(part in PARTS)) throw new Error(`--part must be one of ${Object.keys(PARTS).join(', ')}`);
    const since = values.since === undefined || values.since === '' ? null : values.since;
    const subjects = git('log', '--no-merges', '--min-parents=1', '--format=%s', ...(since === null ? ['HEAD'] : [`${since}..HEAD`]), '--', ...PARTS[part])
      .split('\n').filter((line) => line !== '');
    const wire = part === 'server' && since !== null ? nonEmpty(git('diff', '--name-only', `${since}..HEAD`, '--', ...WIRE)) : [];
    process.stdout.write(releaseNotes(part, since, subjects, values.image ?? null, wire));
    return 0;
  }
  if (command === 'privacy') {
    if (values.base === undefined) throw new Error('privacy needs --base <commit>');
    const changed = git('diff', '--name-only', `${values.base}...HEAD`).split('\n').filter((path) => path !== '');
    const before = permissionSurface(at(values.base, MANIFEST), at(values.base, RELEASE_TS));
    const after = permissionSurface(readFileSync(MANIFEST, 'utf8'), readFileSync(RELEASE_TS, 'utf8'));
    const problem = privacyProblem(before, after, changed);
    console.log(problem ?? (before === after ? 'privacy: the permissions did not change' : 'privacy: the permissions changed, and so did the privacy page and STORE.md'));
    return problem === null ? 0 : 1;
  }
  if (command === 'store') {
    if (values.status === undefined) throw new Error('store needs --status <file>, the answer of deploy/chrome-web-store/status.sh');
    const repo = process.env.GITHUB_REPOSITORY;
    if (repo === undefined) throw new Error('store needs GITHUB_REPOSITORY, such as nghdong/meng');
    const status = JSON.parse(readFileSync(values.status, 'utf8')) as StoreStatus;
    type Release = { tag_name: string; body: string | null; draft: boolean; prerelease: boolean; html_url: string };
    const all = (JSON.parse(gh('api', `repos/${repo}/releases?per_page=100`)) as Release[])
      .filter((release) => release.tag_name.startsWith(EXT_PREFIX) && !release.draft && !release.prerelease);
    const edits = storeEdits(status, all.map((release) => ({ tag: release.tag_name, line: (release.body ?? '').split(/\r?\n/)[0] ?? '' })), new Date());
    const dry = values['dry-run'] === true;
    const report = [...describeStore(status), ...(edits.length === 0 ? ['', 'No release changed.'] : ['', ...edits.map((edit) => `- ${edit.tag}: ${edit.line}${edit.latest ? ' (now latest)' : ''}`)])];
    if (status.warned === true || status.takenDown === true) console.log('::warning::the Chrome Web Store flagged Meng for a policy violation: read the dashboard');
    console.log(report.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Chrome Web Store${dry ? ' (dry run)' : ''}\n\n${report.join('\n')}\n`);
    if (dry) return 0;
    const told: StoreEdit[] = [];
    for (const edit of edits) {
      const release = all.find((candidate) => candidate.tag_name === edit.tag);
      if (release === undefined) continue;
      const notes = join(tmpdir(), `store-${edit.tag}.md`);
      writeFileSync(notes, withStoreLine(release.body ?? '', edit.line));
      gh('release', 'edit', edit.tag, '--repo', repo, '--notes-file', notes, ...(edit.latest ? ['--latest'] : []));
      if (edit.tell) told.push(edit);
    }
    if (told.length === 0) return 0;
    type Issue = { number: number; pull_request?: unknown };
    const waiting = (JSON.parse(gh('api', `repos/${repo}/issues?labels=${STORE_LABEL}&state=open&per_page=100`)) as Issue[]).filter((issue) => issue.pull_request !== undefined);
    for (const edit of told) {
      const url = all.find((release) => release.tag_name === edit.tag)?.html_url ?? '';
      for (const pr of waiting) {
        gh('api', '-X', 'POST', `repos/${repo}/issues/${pr.number}/comments`, '-f', `body=Store watch: extension ${edit.tag.slice(EXT_PREFIX.length)} changed state.\n\n${edit.line}\n\n${url}`);
      }
    }
    return 0;
  }
  console.error('usage: bun tools/release.ts next|notes|privacy|store …');
  return 2;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
