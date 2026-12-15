import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 *  `bun tools/release.ts compat --server <ref> --client <ref>|recent` (a ref is a commit or tag; `.` is the working tree)
 *    fails when a client built from one ref cannot talk to a server built from the other; `recent` checks the last extension releases.
 *  `bun tools/release.ts compat --live <image> --client .`
 *    the same, against the server release live on the VM. */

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

/** `wire` lists the contract files changed since `contractSince`, the server live on the VM, so a server release says so where Đông reads before he approves the deploy. */
export function releaseNotes(
  part: Part, since: string | null, subjects: readonly string[], image: string | null, wire: readonly string[] = [], contractSince: string | null = since,
): string {
  const lines = subjects.length > 0 ? subjects.map((subject) => `- ${subject}`) : [`- No change to the ${part} since ${since ?? 'the start'}.`];
  const changes = since === null ? '## Changes' : `## Changes since ${since}`;
  const contract = wire.length === 0 ? [] : [
    `## The wire contract changed since ${contractSince ?? 'the start'}`, '',
    'The extension in the store must keep working with this server: a route or field may be added, never changed or removed. CI checked the routes against the last extension releases (`compat`); behaviour behind a route is for you to check before you approve the deploy.', '',
    ...wire.map((file) => `- \`${file}\``), '',
  ];
  return [...(image === null ? [] : [`Image: \`${image}\``, '']), ...contract, changes, '', ...lines, ''].join('\n');
}

/** The version of a server image as the VM runs it, `docker.io/nghdong/meng-server:<x.y.z>@sha256:<digest>`, or null. */
export function versionOfImage(image: string): string | null {
  const match = /^docker\.io\/nghdong\/meng-server:([^@]+)@sha256:[0-9a-f]{64}$/.exec(image);
  return match === null || parseVersion(match[1] ?? '') === null ? null : match[1] ?? null;
}

/** The route names of a `Routes` interface, read from the source of `@meng/wire`. */
export function routeNames(wireSource: string): string[] {
  const body = /export interface Routes \{([\s\S]*?)\n\}/.exec(wireSource)?.[1] ?? '';
  return [...body.matchAll(/^\s+'([A-Z]+ [^']+)':/gm)].map((match) => match[1] ?? '');
}

/** A file that type-checks only if a client can talk to a server: the server has every route the client calls,
 *  takes the client's request, and answers what the client reads. `Open` lists stay open, so a new value is not a break. */
export function compatSource(server: string, client: string, routes: readonly string[]): string {
  const lines = [
    `import type { Routes as Server } from '${server}';`, `import type { Routes as Client } from '${client}';`,
    // The server refuses a field it does not know, so every field the client may send, at any depth, must be one the server reads.
    // Each branch of a union the client may send must be known to some branch the server reads; null and undefined carry no field.
    'type Known<S, C> = [Each<NonNullable<S>, NonNullable<C>>] extends [true] ? true : false;',
    'type Each<S, C> = C extends unknown ? (true extends (S extends unknown ? One<S, C> : never) ? true : false) : never;',
    'type One<S, C> = [C] extends [readonly (infer CI)[]] ? ([S] extends [readonly (infer SI)[]] ? Known<SI, CI> : false)',
    '  : [C] extends [object] ? ([S] extends [object] ? ([Exclude<keyof C, keyof S>] extends [never] ? All<{ [K in keyof C & keyof S]-?: Known<S[K], C[K]> }> : false) : true) : true;',
    'type All<T> = [T[keyof T]] extends [true] ? true : false;',
  ];
  for (const route of routes) {
    const name = JSON.stringify(route);
    lines.push(
      `export const has${lines.length}: keyof Server = ${name};`,
      `export const takes${lines.length}: Server[${name} & keyof Server]['request'] = null as unknown as Client[${name}]['request'];`,
      `export const answers${lines.length}: Client[${name}]['response'] = null as unknown as Server[${name} & keyof Server]['response'];`,
      `export const knows${lines.length}: Known<Server[${name} & keyof Server]['request'], Client[${name}]['request']> = true;`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** What each failing line of `compatSource` means, from tsc's `file(line,col): error` output. */
export function compatProblems(source: string, tscOutput: string): string[] {
  const lines = source.split('\n');
  const problems = new Set<string>();
  for (const match of tscOutput.matchAll(/compat\.ts\((\d+),\d+\): error/g)) {
    const line = lines[Number(match[1]) - 1] ?? '';
    const route = /"([^"]+)"/.exec(line)?.[1] ?? '?';
    const kind = line.startsWith('export const has') ? 'the server has no such route'
      : line.startsWith('export const takes') ? 'the server refuses the request this client sends'
      : line.startsWith('export const knows') ? 'this client sends a field the server does not know'
      : 'this client cannot read what the server answers';
    problems.add(`${route}: ${kind}`);
  }
  const missing = [...problems].filter((problem) => problem.endsWith('no such route')).map((problem) => problem.split(': ')[0]);
  return [...problems].filter((problem) => problem.endsWith('no such route') || !missing.includes(problem.split(': ')[0]));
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

const ROOT = join(import.meta.dirname, '..');
const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' });
const nonEmpty = (text: string): string[] => text.split('\n').filter((line) => line !== '');

/** Copies `@meng/wire` and `@meng/domain` of `ref` (`.` is the working tree) into `dir`, and returns the path of its wire. */
function snapshot(ref: string, dir: string): string {
  mkdirSync(dir, { recursive: true });
  if (ref === '.') {
    for (const path of ['packages/wire/src', 'packages/domain/src']) cpSync(path, join(dir, path), { recursive: true });
  } else {
    try {
      git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
    } catch {
      throw new Error(`${ref} is not a commit or tag here: fetch the tags (fetch-depth 0), or check that release exists`);
    }
    execFileSync('sh', ['-c', 'git archive "$1" packages/wire/src packages/domain/src | tar -x -C "$2"', 'sh', ref, dir]);
  }
  const wire = join(dir, 'packages/wire/src/index.ts');
  writeFileSync(wire, readFileSync(wire, 'utf8').replaceAll("from '@meng/domain'", "from '../../domain/src/index.ts'"));
  return wire;
}

/** The problems of a client whose `Routes` live in the file `client` talking to a server whose `Routes` live in `server`; empty when they agree. */
export function checkCompat(server: string, client: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'meng-compat-check-'));
  try {
    const source = compatSource(server, client, routeNames(readFileSync(client, 'utf8')));
    writeFileSync(join(dir, 'compat.ts'), source);
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: join(ROOT, 'tsconfig.base.json'), files: ['compat.ts'] }));
    try {
      execFileSync(join(ROOT, 'node_modules/.bin/tsc'), ['-p', dir], { encoding: 'utf8' });
      return [];
    } catch (error) {
      const out = String((error as { stdout?: unknown }).stdout ?? '');
      const problems = compatProblems(source, out);
      return problems.length > 0 ? problems : [`tsc failed: ${out.slice(0, 2000)}`];
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compat(serverRef: string, clientRef: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'meng-compat-'));
  try {
    return checkCompat(snapshot(serverRef, join(dir, 'server')), snapshot(clientRef, join(dir, 'client')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The commit of extension 0.2.0, the build in the Chrome Web Store before the first `ext-v` tag. */
export const STORE_BUILD = 'ba07174f5b3409d60a7a337e299b4576e8f358dc';

/** The extension builds users may still run: the last three `ext-v` tags, and `STORE_BUILD` until three tags exist. */
function recentClients(): string[] {
  const tags = nonEmpty(git('tag', '--list', 'ext-v*', '--sort=-version:refname')).slice(0, 3);
  return tags.length >= 3 ? tags : [...tags, STORE_BUILD];
}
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
      since: { type: 'string' }, part: { type: 'string' }, image: { type: 'string' }, live: { type: 'string' }, server: { type: 'string' }, client: { type: 'string' },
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
    const liveVersion = values.live === undefined || values.live === '' ? null : versionOfImage(values.live);
    const contractSince = liveVersion === null ? since : `server-v${liveVersion}`;
    const wire = part === 'server' && contractSince !== null ? nonEmpty(git('diff', '--name-only', `${contractSince}..HEAD`, '--', ...WIRE)) : [];
    process.stdout.write(releaseNotes(part, since, subjects, values.image ?? null, wire, contractSince));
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
  if (command === 'compat') {
    let server = values.server ?? '.';
    if (values.live !== undefined) {
      const version = values.live === '' ? null : versionOfImage(values.live);
      if (version === null) {
        console.log(values.live === '' ? 'compat: no server deploy has been reported live: run "Release server" first'
          : `compat: the live server image ${values.live} is not a released version: run "Release server" first`);
        return 1;
      }
      server = `server-v${version}`;
    }
    const clients = values.client === 'recent' ? recentClients() : [values.client ?? '.'];
    let failed = false;
    for (const client of clients) {
      const problems = compat(server, client);
      const who = `client ${client === '.' ? 'this commit' : client} with server ${server === '.' ? 'this commit' : server}`;
      console.log(problems.length === 0 ? `compat: ${who} agree` : `compat: ${who} do not agree:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
      failed ||= problems.length > 0;
    }
    return failed ? 1 : 0;
  }
  console.error('usage: bun tools/release.ts next|notes|privacy|compat …');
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
