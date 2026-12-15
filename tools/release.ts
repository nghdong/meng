import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

/** Helpers of the release workflows in `.github/workflows`.
 *
 *  `bun tools/release.ts next --prefix <p> --bump patch|minor|major [--floor <x.y.z>] [--version <x.y.z>]`
 *    prints the next version after the highest `<p>x.y.z` tag (and after `--floor`), or checks an explicit `--version`.
 *  `bun tools/release.ts notes --since <tag> --part server|extension [--image <ref>]`
 *    prints the release notes: the commits since `<tag>` that touch that part, newest first.
 *  `bun tools/release.ts privacy --base <commit>`
 *    fails when the extension's permissions changed since `<commit>` but `privacy.html` or `STORE.md` did not.
 *  `bun tools/release.ts wire --deployed <image>`
 *    fails when the wire contract changed since the server release that `<image>` (the image live on the VM) was built from. */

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
 *  The server must keep working with the extension already in the store, and an extension must not reach users before the server it calls. */
export const WIRE = ['packages/wire/src', 'packages/domain/src'] as const;

/** `wire` lists the contract files changed since `since`, so a server release says so where Đông reads before he approves the deploy. */
export function releaseNotes(part: Part, since: string | null, subjects: readonly string[], image: string | null, wire: readonly string[] = []): string {
  const lines = subjects.length > 0 ? subjects.map((subject) => `- ${subject}`) : [`- No change to the ${part} since ${since ?? 'the start'}.`];
  const changes = since === null ? '## Changes' : `## Changes since ${since}`;
  const contract = wire.length === 0 ? [] : [
    `## The wire contract changed since ${since ?? 'the start'}`, '',
    'The extension in the store must keep working with this server: a route or field may be added, never changed or removed. Check before you approve the deploy.', '',
    ...wire.map((file) => `- \`${file}\``), '',
  ];
  return [...(image === null ? [] : [`Image: \`${image}\``, '']), ...contract, changes, '', ...lines, ''].join('\n');
}

/** The version of a server image as the VM runs it, `docker.io/nghdong/meng-server:<x.y.z>@sha256:<digest>`, or null. */
export function versionOfImage(image: string): string | null {
  const match = /^docker\.io\/nghdong\/meng-server:([^@]+)@sha256:[0-9a-f]{64}$/.exec(image);
  return match === null || parseVersion(match[1] ?? '') === null ? null : match[1] ?? null;
}

/** The extension release's problem, or null. `deployed` is the image of the last deploy the VM reported live; `changed` the contract files changed since its release. */
export function wireProblem(deployed: string | null, changed: readonly string[]): string | null {
  if (deployed === null) return 'no server deploy has been reported live, so nothing says the server answers what this extension calls: run "Release server" first';
  const version = versionOfImage(deployed);
  if (version === null) return `the live server image ${deployed} is not a released version, so its contract is unknown: run "Release server" first`;
  if (changed.length === 0) return null;
  return `the wire contract changed since server-v${version}, the server live on the VM (${changed.join(', ')}), `
    + 'so this extension may call what that server does not answer: run "Release server" and let it deploy first';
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

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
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
      since: { type: 'string' }, part: { type: 'string' }, image: { type: 'string' }, deployed: { type: 'string' },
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
    const subjects = git('log', '--no-merges', '--format=%s', ...(since === null ? ['HEAD'] : [`${since}..HEAD`]), '--', ...PARTS[part])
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
  if (command === 'wire') {
    const deployed = values.deployed === undefined || values.deployed === '' ? null : values.deployed;
    const version = deployed === null ? null : versionOfImage(deployed);
    const changed = version === null ? [] : nonEmpty(git('diff', '--name-only', `server-v${version}..HEAD`, '--', ...WIRE));
    const problem = wireProblem(deployed, changed);
    console.log(problem ?? `wire: the contract is the same as in server-v${version}, the server live on the VM`);
    return problem === null ? 0 : 1;
  }
  console.error('usage: bun tools/release.ts next|notes|privacy|wire …');
  return 2;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
