import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { anthropicAdapter } from '@meng/providers';
import { parseConfig, serve } from '@meng/server';
import { refuseOutsideDev } from '../dev/guard.ts';
import { fakeDictionaryServer } from '../fakes/dictionary.ts';
import { fakeGoogle } from '../fakes/google.ts';
import { fakeHeldProvider, fakeProvider } from '../fakes/provider.ts';
import { FAKE_KMS_KEY, fakeSealer } from '../fakes/sealer.ts';
import { worstDictionaryServer, worstProvider } from '../fakes/worst.ts';

/** Usage: `bun tests/server/serve.ts --port <port> [--delay-ms <ms>] [--dir <folder>] [--web <folder>] [--dictionary-port <port>] [--anthropic] [--worst]`.
 *  Listens on 127.0.0.1 with the fake provider and the fake Google. It refuses to start outside a loopback `MENG_PUBLIC_URL` or with `NODE_ENV=production`. Environment variables go through `parseConfig`.
 *  A required variable left unset takes the test value below. A variable set to the empty string is dropped, so the server refuses to start.
 *  `--delay-ms`: the pause between chunks of the fake provider.
 *  `--dir`: the folder of the SQLite file, a new temporary folder by default.
 *  `--web`: the webapp build folder, `apps/web/dist` by default, served at `MENG_PUBLIC_URL`.
 *  `--dictionary-port`: also serve the fake dictionary sources of `tests/fakes/dictionary.ts` on that port.
 *  `--anthropic`: answer lookups with the real Anthropic API instead of the fake provider. It needs a real `ANTHROPIC_API_KEY` and costs money.
 *  Keys held at Meng are sealed by the fake of `tests/fakes/sealer.ts`; a key ending in `nope`, `away`, `dead`, `poor` or `busy` fails as `tests/fakes/provider.ts` says.
 *  `--worst`: the fake AI and the fake dictionaries answer with the worst case of `tests/fakes/worst.ts`: long, with markdown and a word that cannot break. */
const { values } = parseArgs({
  options: { port: { type: 'string' }, 'delay-ms': { type: 'string', default: '0' }, dir: { type: 'string' }, 'dictionary-port': { type: 'string' }, anthropic: { type: 'boolean', default: false }, worst: { type: 'boolean', default: false }, web: { type: 'string', default: join(import.meta.dirname, '../../apps/web/dist') } },
});
if (values.port === undefined) {
  console.error('usage: bun tests/server/serve.ts --port <port> [--delay-ms <ms>] [--dir <data folder>] [--web <webapp build folder>] [--dictionary-port <port>] [--anthropic] [--worst]');
  process.exit(2);
}
const dir = values.dir ?? mkdtempSync(join(tmpdir(), 'meng-lane-'));
const defaults: Record<string, string> = {
  MENG_PUBLIC_URL: `http://localhost:${values.port}`, MENG_PORT: values.port, MENG_DB: join(dir, 'meng.sqlite'),
  MENG_SIGNING_KEY: 'lane-signing-key-not-a-secret-0123456789', GOOGLE_CLIENT_ID: 'fake', GOOGLE_CLIENT_SECRET: 'fake',
  MENG_TRUSTED_PROXY_HOPS: '0', MENG_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop',
  ANTHROPIC_API_KEY: 'fake-key', MENG_PROJECT_UNITS_PER_MONTH: '100000', MENG_ADMIN_EMAILS: 'tester@example.test',
  MENG_KMS_KEY: FAKE_KMS_KEY, MENG_BACKUP_DAYS: '14',
};
let config;
try {
  if (values.anthropic && (process.env.ANTHROPIC_API_KEY ?? '') === '') throw new Error('--anthropic needs ANTHROPIC_API_KEY set to a real key');
  config = parseConfig({ ...defaults, ...process.env });
  refuseOutsideDev(process.env, config.publicUrl);
} catch (thrown) {
  console.error(`meng: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
  process.exit(2);
}
console.log(`meng data ${config.dbFile}`);
const dictionary = values['dictionary-port'] === undefined ? null : values.worst ? worstDictionaryServer() : fakeDictionaryServer((line) => console.log(line));
if (dictionary !== null) {
  const port = Number(values['dictionary-port']);
  dictionary.listen(port, '127.0.0.1', () => console.log(`fake dictionary http://localhost:${port}`));
}
const fake = { delayMs: Number(values['delay-ms']), log: (line: string) => console.log(line) };
const anthropic = values.anthropic ? anthropicAdapter : values.worst ? worstProvider(fake) : fakeProvider(fake);
console.log(`meng AI provider ${values.anthropic ? 'anthropic (real, paid)' : values.worst ? 'fake, worst case' : 'fake'}`);
const held = { sealer: fakeSealer(), providers: { anthropic: values.anthropic ? anthropicAdapter : fakeHeldProvider(anthropic) } };
await serve(config, { providers: { anthropic }, idp: fakeGoogle(), host: '127.0.0.1', webDir: values.web, held });
dictionary?.closeAllConnections();
dictionary?.close();
