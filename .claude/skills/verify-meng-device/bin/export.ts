import 'fake-indexeddb/auto';
import { exportFile } from '@meng/client';
import type { Meng } from '@meng/client/extension';
import type { Capture, ImportEntity, LemmaKey, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { fakeAuthDriver } from '../../../../tests/fakes/auth-driver.ts';
import type { DevicePrefs } from '@meng/client/extension';
import { GUEST_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from '../../../../tests/device/steps.ts';

/** `Meng.exportPage` through `exportFile`, as the extension's Options page runs it, on a guest, on a signed-in device before and after its first pull,
 *  with a draft that never left, and with the network gone. Then the library reads (`words`, `word`, `lookups`, `ignoreRules`) and `config`. */
const server = inProcessServer({ limits: false });
const KEY = `sk-ant-export-${crypto.randomUUID()}`;
const prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: server.origin };
const net = { offline: false, sent: [] as string[] };
const fetchVia: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  net.sent.push(`${request.method} ${path}`);
  if (net.offline) throw new TypeError('offline: export.ts cut the network');
  return server.fetch(request);
};
let failed = 0;
const check = (ok: boolean, line: string): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok' : 'FAIL'} ${line}`);
};

let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  const at = (Date.now() + made++) as Timestamp;
  return { id: newLookupId(at), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: { kind: 'web', url: 'https://example.com/story', title: 'Story' }, anchor: null, capturedAt: at };
}
async function lookUp(meng: Meng, text: string): Promise<string> {
  const events = await collect(meng.lookup(capture(text)));
  const settled = events.find((event) => event.type === 'settled');
  if (settled?.type !== 'settled') return `no settled: ${JSON.stringify(events.at(-1))}`;
  const { item } = settled;
  return `${item.id} at=${item.at}${item.at === 'device' ? ` draft=${item.draft}` : ''} answer=${item.answer === null ? 'none' : 'yes'}`;
}
async function exported(meng: Meng, label: string): Promise<{ complete: boolean; entities: ImportEntity[]; requests: number }> {
  const before = net.sent.length;
  const [header, ...lines] = (await (await exportFile(meng)).text()).split('\n').filter((line) => line !== '');
  const { complete } = JSON.parse(header as string) as { complete: boolean };
  const entities = lines.map((line) => JSON.parse(line) as ImportEntity);
  const types = Object.entries(Object.groupBy(entities, (entity) => entity.type)).map(([type, rows]) => `${type} ${rows?.length ?? 0}`).join(', ');
  const requests = net.sent.length - before;
  console.log(`export ${label}: complete=${complete}, ${entities.length} lines (${types || 'none'}), requests to meng during it ${requests}`);
  return { complete, entities, requests };
}
const lookupIds = (entities: ImportEntity[]): string[] => entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const once = (ids: string[]): boolean => new Set(ids).size === ids.length;
const vaultIds = (user: string): string[] => server.store.read.changedSince(user as never, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));

const guest = device({ factory: newFactory(), steps: freeRun(), prefs: () => prefs, key: KEY, adapter: inProcessAdapter(), dictionary: fakeDictionary(), fetch: fetchVia });
console.log(`guest lookup: ${await lookUp(guest.meng, 'ran')}`);
const g = await exported(guest.meng, 'guest');
check(g.complete && lookupIds(g.entities).length === 1 && g.requests === 0, `a guest export holds its one draft, says complete=true and sends nothing (complete=${g.complete}, lookups ${lookupIds(g.entities).length}, requests ${g.requests})`);

const auth = fakeAuthDriver({ fetch: fetchVia, as: 'alice' });
const signed = device({ factory: newFactory(), steps: freeRun(), prefs: () => prefs, key: KEY, adapter: inProcessAdapter(), dictionary: fakeDictionary(), fetch: fetchVia, auth });
console.log(`lookup before sign-in: ${await lookUp(signed.meng, 'walked')}`);
server.front('/v1/sync', 'html-502');
console.log(`signIn while GET /v1/sync answers an HTML 502: ${(await signed.meng.account.signIn()).status}`);
const user = auth.held.grant?.user ?? 'none';
const early = await exported(signed.meng, 'signed in, before the first pull reached the end');
check(!early.complete, `an export before the first pull says complete=false (complete=${early.complete})`);
server.front('/v1/sync', 'live');
console.log(`lookup signed in: ${await lookUp(signed.meng, 'ran')}`);
const synced = await signed.meng.sync();
console.log(`sync: pulled=${synced.pulled} pushed=${synced.pushed} reachable=${synced.reachable}`);
net.offline = true;
console.log(`lookup with the network gone: ${await lookUp(signed.meng, 'jumped')}`);
const full = await exported(signed.meng, 'signed in, after a pull, with one unsent draft, network gone');
const vault = vaultIds(user);
const ids = lookupIds(full.entities);
check(full.complete, `an export after a pull reached the end says complete=true (complete=${full.complete})`);
check(once(ids) && vault.every((id) => ids.includes(id)) && ids.length === vault.length + 1,
  `one line per lookup: the vault's ${vault.length} saved plus the unsent draft (file ${ids.length}, distinct ${new Set(ids).size})`);
check(full.requests === 0, `the export reads only the device, with the network gone: requests to meng during it ${full.requests}`);
net.offline = false;

const words = await signed.meng.words({ cursor: null, limit: 10_000, sort: 'recent' });
const first = words.items[0]?.word.lemma ?? null;
const detail = first === null ? null : await signed.meng.word(first as LemmaKey);
const lookups = await signed.meng.lookups({ cursor: null, limit: 10_000, hidden: 'include' });
const rules = await signed.meng.ignoreRules({ cursor: null, limit: 10 });
console.log(`library reads: words ${words.items.length} [${words.items.map((item) => `${item.word.lemma}:${item.lookups}`).join(' ')}], word(${first}) lookups ${detail?.summary.lookups ?? 'null'}, lookups ${lookups.items.length} next=${lookups.next}, ignoreRules ${rules.items.length}`);
check(lookups.items.length === vault.length && lookups.next === null, `lookups() reads the replica only, not the draft: ${lookups.items.length} of the vault's ${vault.length}`);
const config = await signed.meng.config();
console.log(`config(): ${Object.keys(config).sort().join(',')}`);
console.log(`requests to meng: ${net.sent.length}; [${[...new Set(net.sent)].join(' | ')}]`);
signed.opened()?.close();
guest.opened()?.close();
server.close();
process.exit(failed === 0 ? 0 : 1);
