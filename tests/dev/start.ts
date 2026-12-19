import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { refuseOutsideDev } from './guard.ts';

/** Usage: `bun run dev [--port 8787] [--dir .dev] [--fresh] [--skip-build] [--anthropic] [--lookups 600] [--lemmas 120] [--worst]`.
 *  A local Meng with a dev user, for checking a change by hand or from an agent without a real Google account.
 *  It builds the webapp and the extension, seeds the vault of the fake Google's default identity `tester` and 24 reports once, and runs `tests/server/serve.ts` in the foreground.
 *  The data stays in `<dir>/data` between runs. `--fresh` deletes it first and seeds again.
 *  `--skip-build`: reuse the last builds in `<dir>`.
 *  `--anthropic`: real AI answers with `ANTHROPIC_API_KEY`, which cost money. The fake provider answers by default.
 *  `--worst`: the worst case a screen must hold: a vault near its limits and 600 long reports in `<dir>/data-worst`, the test page `/fixtures/worst.html`, and the answers of `tests/fakes/worst.ts`. */
const ROOT = resolve(import.meta.dirname, '../..');
const PINNED = join(ROOT, '.claude/skills/verify-meng-web');
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8787' }, dir: { type: 'string', default: join(ROOT, '.dev') }, fresh: { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false }, anthropic: { type: 'boolean', default: false },
    lookups: { type: 'string', default: '600' }, lemmas: { type: 'string', default: '120' }, worst: { type: 'boolean', default: false },
  },
});
const port = Number(values.port);
const base = `http://localhost:${port}`;
const dictionary = `http://localhost:${port + 1}`;
const dir = resolve(values.dir);
// The worst case keeps its own vault, so the everyday one is still there without `--worst`.
const data = join(dir, values.worst ? 'data-worst' : 'data');
const db = join(data, 'meng.sqlite');
const extId = readFileSync(join(PINNED, 'ext/id.txt'), 'utf8').trim();
const LANE_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const RELEASED_IDS = /MENG_EXTENSION_IDS:\s*(\S+)/.exec(readFileSync(join(ROOT, 'deploy/gcp/compose.yaml'), 'utf8'))?.[1] ?? '';
const extensionIds = [extId, LANE_EXTENSION_ID, ...RELEASED_IDS.split(',')].filter((id) => id !== '').join(',');

try {
  refuseOutsideDev(process.env, process.env.MENG_PUBLIC_URL ?? base);
} catch (thrown) {
  console.error(`meng dev: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
  process.exit(2);
}

function step(name: string, command: string[]): void {
  const log = join(dir, `${name}.log`);
  const [program = 'bun', ...args] = command;
  const done = spawnSync(program, args, { cwd: ROOT, encoding: 'utf8' });
  writeFileSync(log, `${done.stdout}${done.stderr}`);
  if (done.status !== 0) {
    console.error(`meng dev: ${name} failed. Its log, ${log}:\n${readFileSync(log, 'utf8')}`);
    process.exit(1);
  }
}

if (values.fresh) rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
if (!values['skip-build'] || !existsSync(join(dir, 'web/index.html'))) {
  console.log('meng dev: building the webapp and the extension');
  step('web-build', ['bun', 'run', '--filter', '@meng/web', 'build']);
  rmSync(join(dir, 'web'), { recursive: true, force: true });
  cpSync(join(ROOT, 'apps/web/dist'), join(dir, 'web'), { recursive: true });
  cpSync(join(PINNED, 'fixtures'), join(dir, 'web/fixtures'), { recursive: true });
  step('ext-build', ['bun', 'apps/extension/build.ts', '--backend', base, '--dictionary', dictionary, '--key', join(PINNED, 'ext/key.b64'), '--out', join(dir, 'ext')]);
}
if (!existsSync(db)) {
  // The worst case: a vault near its limits, one word looked up 50,000 times, 500 lookups on the worst test page, and 600 reports as long as they can be.
  const seed = values.worst
    ? ['--lookups', '52000', '--lemmas', '300', '--big', '50000', '--page', `${base}/fixtures/worst.html`, '--on-page', '500', '--reports', '600', '--long']
    : ['--lookups', values.lookups, '--lemmas', values.lemmas, '--reports', '24'];
  console.log(`meng dev: seeding tester@example.test with ${seed[1]} lookups of ${seed[3]} words`);
  step('seed', ['bun', 'tests/reads/seed.ts', '--db', db, ...seed]);
}

const server = spawn(
  'bun', ['tests/server/serve.ts', '--port', String(port), '--dir', data, '--web', join(dir, 'web'), '--dictionary-port', String(port + 1), ...(values.anthropic ? ['--anthropic'] : []), ...(values.worst ? ['--worst'] : [])],
  { cwd: ROOT, stdio: 'inherit', env: { ...process.env, MENG_EXTENSION_IDS: process.env.MENG_EXTENSION_IDS ?? extensionIds } },
);
const exited = once(server, 'exit') as Promise<[number | null]>;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.kill(signal));

for (let tries = 0; tries < 100 && server.exitCode === null && server.signalCode === null; tries++) {
  const ok = await fetch(`${base}/healthz`).then((answer) => answer.ok, () => false);
  if (ok) {
    console.log([
      '',
      `Meng dev is up at ${base}/`,
      `  Dev user    tester@example.test, with a seeded vault. Click "Sign in with Google": the fake Google asks nothing.`,
      `  Direct link ${base}/oauth/authorize?client=web&login_hint=tester  (login_hint=<name> signs in as <name>@example.test, an empty vault)`,
      `  Token       .claude/skills/verify-meng-server/bin/sign-in.sh ${port} tester  (prints access_token for curl)`,
      `  Extension   load unpacked ${join(dir, 'ext')} (id ${extId}), then Options, Sign in`,
      `              or, in the released extension, sign out, set Server to ${base} in Options, then sign in`,
      `  Test page   ${base}/fixtures/${values.worst ? 'worst' : 'story'}.html`,
      `  AI          ${values.anthropic ? 'real Anthropic API (paid)' : values.worst ? 'fake provider with worst-case answers, free' : 'fake provider, free'}; dictionaries from the fake on ${dictionary}`,
      `  Data        ${data} (--fresh to reseed)`,
      '',
    ].join('\n'));
    break;
  }
  await sleep(200);
}
const [code] = await exited;
process.exit(code ?? 1);
