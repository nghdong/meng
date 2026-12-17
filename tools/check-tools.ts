import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ESLint } from 'eslint';
import config from '../eslint.config.ts';

const ROOT = resolve(import.meta.dirname, '..');
const failures: string[] = [];

type LintProbe = { file: string; code: string; edges: string[] };
const LINT_PROBES: LintProbe[] = [
  { file: 'packages/client/src/probe.ts', code: `import { createVault } from '@meng/core';`, edges: ['server-only-core'] },
  { file: 'packages/client/src/probe.ts', code: `import type { Store } from '@meng/core/billing';`, edges: ['server-only-core'] },
  { file: 'apps/web/src/probe.ts', code: `export { MIGRATIONS } from '@meng/store-sqlite';`, edges: ['server-only-core'] },
  { file: 'packages/core/src/probe.ts', code: `import type { Lookup } from '@meng/domain';`, edges: [] },
  { file: 'packages/ui/src/probe.ts', code: `import { BATCH } from '@meng/wire';`, edges: ['wire-only-in-client-and-server'] },
  { file: 'apps/server/src/probe.ts', code: `import { BATCH } from '@meng/wire';`, edges: [] },
  { file: 'apps/extension/src/content/probe.ts', code: `import { createMeng } from '@meng/client/extension';`, edges: ['no-client-values-in-content'] },
  { file: 'apps/extension/src/content/probe.ts', code: `import { type MarkView, exportFile } from '@meng/client';`, edges: ['no-client-values-in-content'] },
  { file: 'apps/extension/src/content/probe.ts', code: `import type { MarkView } from '@meng/client';\nimport { type PageMarks } from '@meng/client';`, edges: [] },
  { file: 'apps/extension/src/content/probe.ts', code: `import { createMeng } from '../background/reexport.ts';`, edges: ['content-imports-stay-in-content'] },
  { file: 'apps/extension/src/content/probe.ts', code: `import type { ContentRequest } from '../protocol.ts';\nimport type { Surface } from './surface.ts';`, edges: [] },
  { file: 'apps/server/src/probe.ts', code: `import { DatabaseSync } from 'node:sqlite';`, edges: ['no-sqlite-outside-store-sqlite'] },
  { file: 'apps/server/src/probe.ts', code: `export const load = () => import('node:sqlite');`, edges: ['no-sqlite-outside-store-sqlite'] },
  { file: 'apps/server/src/probe.ts', code: `export const sqlite = process.getBuiltinModule('node:sqlite');`, edges: ['module-names-are-literals'] },
  { file: 'apps/server/src/probe.ts', code: `import { Database } from 'bun:sqlite';`, edges: ['no-sqlite-outside-store-sqlite'] },
  { file: 'packages/store-sqlite/src/probe.ts', code: `import { Database } from 'bun:sqlite';`, edges: [] },
  { file: 'apps/web/src/probe.ts', code: `import { openIdbStore } from '@meng/store-idb';`, edges: ['web-has-no-device-store'] },
  { file: 'apps/web/src/probe.ts', code: `import { createWebMeng } from '@meng/client/web';`, edges: [] },
  { file: 'apps/extension/src/background/probe.ts', code: `import { createWebMeng } from '@meng/client/web';`, edges: ['extension-uses-the-extension-client'] },
  { file: 'packages/core/src/probe.ts', code: `import { nextReview } from '@meng/scheduler';`, edges: ['no-scheduler-in-core-or-server'] },
  { file: 'packages/client/src/probe.ts', code: `import { createVault } from '../../core/src/vault.ts';`, edges: ['imports-stay-in-their-package'] },
  { file: 'apps/web/src/probe.ts', code: `import { openIdbStore } from '../../../packages/store-idb/src/index.ts';`, edges: ['imports-stay-in-their-package'] },
  { file: 'packages/ui/src/probe.ts', code: `export { BATCH } from '../../wire/src/index.ts';`, edges: ['imports-stay-in-their-package'] },
  { file: 'packages/ui/src/probe.ts', code: `export type Batch = typeof import('../../wire/src/index.ts').BATCH;`, edges: ['imports-stay-in-their-package'] },
  { file: 'packages/client/src/deep/probe.ts', code: `import type { Meng } from '../index.ts';`, edges: [] },
  { file: 'packages/client/src/probe.ts', code: `const name = '@meng/' + 'core';\nexport const load = () => import(name);`, edges: ['module-names-are-literals'] },
  { file: 'packages/client/src/probe.ts', code: `import { createRequire } from 'node:module';\nexport const load = createRequire(import.meta.url);`, edges: ['module-names-are-literals'] },
  { file: 'packages/ui/src/probe.ts', code: `export const load = () => import('./index.ts');`, edges: [] },
  { file: 'apps/extension/src/content/probe.ts', code: `export const load = () => import(chrome.runtime.getURL('layers.js'));`, edges: [] },
  { file: 'apps/extension/src/content/probe.ts', code: `const name = 'layers.js';\nexport const load = () => import(chrome.runtime.getURL(name));`, edges: ['module-names-are-literals'] },
  { file: 'apps/extension/src/content/probe.ts', code: `export const load = () => import(chrome.runtime.getURL('../background.js'));`, edges: ['module-names-are-literals'] },
  { file: 'packages/client/src/probe.ts', code: `import core = require('@meng/core');\nexport const leak = core;`, edges: ['server-only-core'] },
  { file: 'packages/client/src/probe.mts', code: `import { createVault } from '@meng/core';\nexport const leak = createVault;`, edges: ['server-only-core'] },
  { file: 'apps/extension/src/protocol.ts', code: `export { exportFile } from '@meng/client';`, edges: ['protocol-carries-only-types'] },
  { file: 'apps/extension/src/protocol.ts', code: `import { exportFile } from '@meng/client';\nexport const leak = exportFile;`, edges: ['protocol-carries-only-types'] },
  { file: 'apps/extension/src/protocol.ts', code: `export const load = () => import('@meng/client');`, edges: ['protocol-carries-only-types'] },
  { file: 'apps/extension/src/protocol.ts', code: `import type { Meng } from '@meng/client';\nexport type { PageMarks } from '@meng/client';\nexport { type MarkView } from '@meng/client';\nexport type Call = keyof Meng;`, edges: [] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `export const ask = () => chrome.permissions.request({ origins: ['https://x/*'] });`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `export const ask = () => chrome["permissions"]["request"]({ origins: [] });`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: 'export const ask = () => chrome[`permissions`].request({ origins: [] });', edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `const { request } = chrome.permissions;\nexport const ask = () => request({ origins: [] });`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/background/probe.ts', code: `const { permissions } = chrome;\nexport const ask = () => permissions.request({ origins: [] });`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/content/probe.ts', code: `const api = globalThis.chrome;\nexport const ask = () => api?.permissions.contains({ origins: [] });`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/pages/options.tsx', code: `export const ask = () => chrome.permissions.request({ origins: ['https://x/*'] });`, edges: [] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `import { ask } from './options.tsx';\nexport const go = () => ask();`, edges: ['no-restricted-imports'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `export { ask } from './options';`, edges: ['no-restricted-imports'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `export const go = () => import('./options.tsx').then((m) => m.ask());`, edges: ['no-restricted-syntax'] },
  { file: 'apps/extension/src/pages/viewer.tsx', code: `import { call } from './call.ts';\nimport { useOptions } from './options-state.ts';\nexport const go = () => [call, useOptions];`, edges: [] },
  { file: 'apps/extension/test/probe.test.ts', code: `export const listed = (manifest: { permissions: string[] }) => manifest.permissions;`, edges: [] },
];

const eslint = new ESLint({ cwd: ROOT, overrideConfigFile: true, overrideConfig: config });
for (const probe of LINT_PROBES) {
  const [result] = await eslint.lintText(probe.code, { filePath: join(ROOT, probe.file) });
  const messages = result?.messages ?? [];
  const fatal = messages.filter((message) => message.fatal || !message.ruleId).map((message) => message.message);
  const fired = [...new Set(messages.flatMap((message) => (message.ruleId ? [message.ruleId.replace(/^boundaries\//, '')] : [])))].sort();
  if (fatal.length > 0 || fired.join() !== [...probe.edges].sort().join()) {
    failures.push(`lint  ${probe.file}  ${JSON.stringify(probe.code)}\n      expected [${probe.edges.join(', ')}], got [${fired.join(', ')}]${fatal.length > 0 ? `  (${fatal.join('; ')})` : ''}`);
  }
}

const DESIGN_MD = [
  '# Fixture',
  '',
  '## 1. Rules',
  '',
  'The gate is `reserve`, it returns a `Verdict`, and it reads `LIMIT_ROWS`. The store is `Store.write`. See section 1 and test 1.',
  'It also reads `chrome.storage.local` and [the tests](design/tests.md).',
  '',
  '| Signatures | File |',
  '|---|---|',
  '| `reserve`, `Verdict` | [`packages/a/src/index.ts`](../packages/a/src/index.ts) |',
  '',
  '| Package | Job | May import | Notes |',
  '|---|---|---|---|',
  '| `@meng/a` | everything | (nothing) | |',
  '| `@meng/b` | uses a | a | |',
  '',
].join('\n');
const FIXTURE: Record<string, string> = {
  'docs/design.md': DESIGN_MD,
  'docs/design/api.md': '# API\n',
  'docs/design/flows.md': '# Flows\n',
  'docs/design/decisions.md': '# Decisions\n',
  'docs/design/tests.md': '# Tests\n\n**Test 1.** The gate holds.\n',
  'CLAUDE.md': '# Fixture\n',
  'packages/a/package.json': '{ "name": "@meng/a" }',
  'packages/a/src/index.ts': `export type Verdict = 'ok';\nexport const LIMIT_ROWS = 1;\nexport interface Store { write(): void }\nexport function reserve(): Verdict { return 'ok'; }\n`,
  'packages/b/package.json': '{ "name": "@meng/b", "dependencies": { "@meng/a": "workspace:*" } }',
  'packages/b/src/index.ts': `export const b = 1;\n`,
  'tools/check-tools.ts': `export const onlyInFixtures = 1;\n`,
};
type DocProbe = { name: string; change: Record<string, (text: string) => string>; expect: string | null };
const DOC_PROBES: DocProbe[] = [
  { name: 'the clean fixture passes', change: {}, expect: null },
  { name: 'a PascalCase name that no file exports', change: { 'docs/design/api.md': (t) => `${t}Returns a \`Ghost\`.\n` }, expect: '"Ghost" is not in the code' },
  { name: 'a lowercase name that is nowhere in the code', change: { 'docs/design/flows.md': (t) => `${t}The server answers \`invalid_grant\`.\n` }, expect: '"invalid_grant" is not in the code' },
  { name: 'a member that is nowhere in the code', change: { 'docs/design/api.md': (t) => `${t}Call \`Store.erase\`.\n` }, expect: '"erase" (in `Store.erase`) is not in the code' },
  { name: 'a lowercase signature renamed in the code', change: { 'packages/a/src/index.ts': (t) => t.replace('function reserve(', 'function reserveRenamed(') }, expect: '"reserve" is not exported by packages/a/src/index.ts' },
  { name: 'a signature that is only a local, not an export', change: { 'packages/a/src/index.ts': (t) => t.replace('export function reserve(', 'function reserve(') }, expect: '"reserve" is not exported by packages/a/src/index.ts' },
  { name: 'a name that only a comment mentions', change: { 'packages/b/src/index.ts': (t) => `${t}// reserveLater was the old name\n`, 'docs/design/api.md': (t) => `${t}Call \`reserveLater\`.\n` }, expect: '"reserveLater" is not in the code' },
  { name: 'a name that only the checker fixtures mention', change: { 'docs/design/flows.md': (t) => `${t}Then \`onlyInFixtures\` runs.\n` }, expect: '"onlyInFixtures" is not in the code' },
  { name: 'a name that only a string literal mentions is in the code', change: { 'packages/b/src/index.ts': (t) => `${t}export const sql = 'SELECT * FROM daily_totals';\n`, 'docs/design/api.md': (t) => `${t}The table \`daily_totals\`.\n` }, expect: null },
  { name: 'a config file name is not a code name', change: { 'docs/design/api.md': (t) => `${t}Set it in \`bunfig.toml\`.\n` }, expect: null },
  { name: 'a link to a file that does not exist', change: { 'CLAUDE.md': (t) => `${t}[gone](docs/gone.md)\n` }, expect: 'link target "docs/gone.md" does not exist' },
  { name: 'a section that has no heading', change: { 'docs/design/flows.md': (t) => `${t}See section 9.\n` }, expect: '"section 9" has no heading' },
  { name: 'a test that the test list does not define', change: { 'docs/design/decisions.md': (t) => `${t}Covered by test 7.\n` }, expect: '"test 7" is not defined' },
  { name: 'a dependency the package table does not list', change: { 'packages/a/package.json': () => '{ "name": "@meng/a", "dependencies": { "@meng/b": "workspace:*" } }' }, expect: '@meng/a depends on b in package.json' },
  { name: 'a dependency only the package table lists', change: { 'packages/b/package.json': () => '{ "name": "@meng/b" }' }, expect: 'the table says @meng/b imports a' },
];

function runProbes(label: string, script: string, fixture: Record<string, string>, probes: DocProbe[]): void {
  const scratch = mkdtempSync(join(tmpdir(), `meng-check-tools-${label}-`));
  try {
    probes.forEach((probe, index) => {
      const dir = join(scratch, String(index));
      const write = (file: string, text: string): void => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), text);
      };
      for (const [file, text] of Object.entries(fixture)) write(file, text);
      for (const [file, change] of Object.entries(probe.change)) write(file, change(fixture[file] ?? ''));
      const run = spawnSync(process.execPath, [join(ROOT, script), dir], { encoding: 'utf8' });
      const output = `${run.stdout}${run.stderr}`;
      const ok = probe.expect === null ? run.status === 0 : run.status === 1 && output.includes(probe.expect);
      if (!ok) failures.push(`${label}  ${probe.name}\n      expected ${probe.expect === null ? 'exit 0' : `exit 1 with ${JSON.stringify(probe.expect)}`}, got exit ${run.status}:\n      ${output.trim().split('\n').join('\n      ')}`);
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
runProbes('docs', 'tools/check-docs.ts', FIXTURE, DOC_PROBES);

for (const failure of failures) console.error(failure);
console.log(failures.length === 0
  ? `check-tools: ${LINT_PROBES.length} import probes and ${DOC_PROBES.length} document probes behave as stated`
  : `check-tools: ${failures.length} probe(s) did not behave as stated`);
process.exit(failures.length === 0 ? 0 : 1);
