import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { QueuedChange } from '@meng/client/extension';
import type { Capture, ChangeBody, Entity, LemmaKey, LookupId, PageRef, Rev, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory, replicaFingerprint } from './steps.ts';

const HANG = { timeout: 30_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.now() as Timestamp;
let made = 0;
let accounts = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type LookupEntity = Extract<Entity, { type: 'lookup' | 'lookup.erased' }>;
interface Row { entity: Entity; gen: number; parked?: boolean; strikes?: number }
const rowsOf = async (factory: IDBFactory, store = 'lookups'): Promise<Row[]> => ((await dumpIdbStore(factory))[store] ?? []).map(({ value }) => value as Row);
const queuedOf = async (factory: IDBFactory): Promise<QueuedChange[]> => ((await dumpIdbStore(factory)).changes ?? []).map(({ value }) => value as QueuedChange);
const vaultEntities = (server: TestServer, user: UserId): Entity[] => server.store.read.changedSince(user, 0 as Rev, 10_000).entities;
const vaultLookup = (server: TestServer, user: UserId, id: LookupId): LookupEntity | undefined =>
  vaultEntities(server, user).find((entity): entity is LookupEntity => (entity.type === 'lookup' || entity.type === 'lookup.erased') && entity.value.id === id);
const hide = (id: LookupId, hidden: boolean): ChangeBody => ({ kind: 'lookup.hidden', lookupId: id, hidden });
const erase = (id: LookupId): ChangeBody => ({ kind: 'lookup.erase', lookupId: id });

async function signedIn(server: TestServer, options: {
  front?: (path: string, body: string) => 'offline' | number | undefined; factory?: IDBFactory; as?: string; version?: string; backendUrl?: () => string; quota?: () => boolean;
} = {}) {
  const factory = options.factory ?? newFactory();
  const seen: string[] = [];
  const origins: string[] = [];
  const bodies: Array<{ path: string; body: string }> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname, origin } = new URL(request.url);
    const body = await request.clone().text();
    seen.push(`${request.method} ${pathname}`);
    origins.push(origin);
    bodies.push({ path: pathname, body });
    const front = options.front?.(pathname, body);
    if (front === 'offline') throw new TypeError('fault: fetch failed');
    if (front !== undefined) return new Response('<html><body>no</body></html>', { status: front, headers: { 'content-type': 'text/html' } });
    return server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as: options.as ?? `restore-${++accounts}` });
  const one = device({
    factory, steps: freeRun(), prefs: () => ({ ...(options.quota?.() ? QUOTA_PREFS : GUEST_PREFS), backendUrl: options.backendUrl?.() ?? server.origin }), key: 'sk-ant-restore-not-used',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp, ...(options.version === undefined ? {} : { version: options.version }),
  });
  const signed = await one.meng.account.signIn();
  assert.deepEqual(signed, { status: 'signed_in' });
  const user = auth.held.grant?.user;
  assert.ok(user !== undefined, 'no grant after sign-in');
  seen.length = 0;
  origins.length = 0;
  return { ...one, factory, auth, seen, origins, bodies, user };
}
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}
async function savedLookup(meng: Meng, text: string): Promise<LookupId> {
  const c = capture(text);
  await lookUp(meng, c);
  await meng.sync();
  assert.equal((await meng.history({ cursor: null, limit: 50, hidden: 'include' })).items.find((item) => item.id === c.id)?.at, 'server', 'the lookup did not reach the server');
  return c.id;
}
async function assertEqualToVault(server: TestServer, user: UserId, factory: IDBFactory, skip: ReadonlySet<string> = new Set()): Promise<void> {
  const dump = await dumpIdbStore(factory);
  const mine: string[] = [];
  for (const name of ['lookups', 'words', 'dictionary', 'ignore']) {
    for (const { value } of dump[name] ?? []) {
      const { entity } = value as Row;
      const key = keyOf(entity);
      if (!skip.has(key)) mine.push(`${key} ${entity.value.rev} ${summary(entity)}`);
    }
  }
  const theirs = vaultEntities(server, user).map((entity) => `${keyOf(entity)} ${entity.value.rev} ${summary(entity)}`);
  assert.deepEqual(mine.sort(), theirs.sort());
  const { stored, recomputed } = replicaFingerprint(dump);
  assert.deepEqual(stored?.digests, recomputed.digests, 'the stored fingerprint is not the one recomputed from the rows of the current generation');
}
function keyOf(entity: Entity): string {
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': return `lookup ${entity.value.id}`;
    case 'word': return `word ${entity.value.lemma}`;
    case 'dictionary': return `dictionary ${entity.value.wordKey}`;
    case 'ignore': return `ignore ${entity.value.scope} ${entity.value.value}`;
  }
}
const summary = (entity: Entity): string => (entity.type === 'lookup' ? `live hidden=${entity.value.hidden}` : entity.type === 'lookup.erased' ? 'erased' : entity.type === 'ignore' ? `ignored=${entity.value.ignored}` : entity.type === 'word' ? entity.value.status : '');

describe('the restore chain of flows.md', () => {
  test('a hide, an erase and two lookups made after the backup: the lookups and the erase come back, the hide is lost, and the second sync matches', HANG, async () => {
    const server = inProcessServer();
    const { meng, user, factory, seen } = await signedIn(server);
    const l1 = await savedLookup(meng, 'ran');
    const gone = await savedLookup(meng, 'walked');
    const backup = server.snapshot();
    await meng.change([hide(l1, true)]);
    await meng.change([erase(gone)]);
    const l2 = await savedLookup(meng, 'slept');
    const l3 = await savedLookup(meng, 'jumped');
    server.restore(backup);
    seen.length = 0;
    await meng.sync();
    assert.equal(vaultLookup(server, user, l2)?.type, 'lookup', 'L2 did not come back');
    assert.equal(vaultLookup(server, user, l3)?.type, 'lookup', 'L3 did not come back');
    assert.equal(vaultLookup(server, user, gone)?.type, 'lookup.erased', 'the erase did not come back');
    const first = vaultLookup(server, user, l1);
    assert.equal(first?.type === 'lookup' && first.value.hidden, false, 'the device sent a change that undid the restore');
    assert.ok(!seen.slice(seen.indexOf('POST /v1/vault/import')).includes('POST /v1/changes') || (await queuedOf(factory)).length === 0);
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    assert.equal((await meng.pending()).replica, 'complete');
    server.close();
  });
});

const genOf = async (factory: IDBFactory): Promise<number | undefined> =>
  ((await dumpIdbStore(factory)).meta?.find(({ key }) => key === 'replica')?.value as { gen?: number } | undefined)?.gen;

describe('Test 16: drift and return', () => {
  test('a server behind what the device saw: compare opens one generation, the lost rows return, and the waiting draft and change land', HANG, async () => {
    const server = inProcessServer();
    let offline = false;
    const { meng, user, factory } = await signedIn(server, { front: (path) => (offline && path.startsWith('/v1/') ? 'offline' : undefined) });
    const l1 = await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(meng, 'slept');
    const l3 = await savedLookup(meng, 'jumped');
    server.restore(backup);
    offline = true;
    await meng.change([hide(l1, true)]);
    const l4 = capture('swam');
    await lookUp(meng, l4);
    offline = false;
    await meng.sync();
    for (const id of [l2, l3, l4.id]) assert.equal(vaultLookup(server, user, id)?.type, 'lookup', `${id} is not in the vault`);
    const first = vaultLookup(server, user, l1);
    assert.equal(first?.type === 'lookup' && first.value.hidden, true, 'the change the user queued was lost');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    assert.equal(await genOf(factory), 1, 'one restore cost more than one pull generation');
    server.close();
  });

  test('a server that moved past the device after the restore: the fingerprint mismatch opens a generation and the lost rows return', HANG, async () => {
    const server = inProcessServer();
    const one = await signedIn(server, { as: 'moved-past' });
    await savedLookup(one.meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(one.meng, 'slept');
    server.restore(backup);
    await savedLookup((await signedIn(server, { as: 'moved-past' })).meng, 'walked');
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2)?.type, 'lookup');
    await one.meng.sync();
    await assertEqualToVault(server, one.user, one.factory);
    server.close();
  });

  test('two restores seen through the fingerprint path, the second right after the recovery sync, both return their lost rows, and the device keeps comparing', HANG, async () => {
    const server = inProcessServer();
    const one = await signedIn(server, { as: 'two-restores' });
    await savedLookup(one.meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(one.meng, 'slept');
    server.restore(backup);
    await savedLookup((await signedIn(server, { as: 'two-restores' })).meng, 'walked');
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2)?.type, 'lookup', 'L2 did not come back after the first restore');
    server.restore(backup);
    await savedLookup((await signedIn(server, { as: 'two-restores' })).meng, 'jumped');
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2)?.type, 'lookup', 'L2, lost by the second restore, did not come back');
    assert.notEqual((await one.meng.pending()).replica, 'diverged');
    await one.meng.sync();
    await assertEqualToVault(server, one.user, one.factory);
    server.close();
  });

  test('two restores seen through the fingerprint path, the first recovered over two syncs (the return went offline), the second right after it, both return their lost rows', HANG, async () => {
    const server = inProcessServer();
    let importOffline = false;
    const one = await signedIn(server, { as: 'two-restores-offer', front: (path) => (importOffline && path === '/v1/vault/import' ? 'offline' : undefined) });
    await savedLookup(one.meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(one.meng, 'slept');
    server.restore(backup);
    await savedLookup((await signedIn(server, { as: 'two-restores-offer' })).meng, 'walked');
    importOffline = true;
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2), undefined, 'the return was meant to go offline');
    importOffline = false;
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2)?.type, 'lookup', 'L2 did not come back after the first restore');
    server.restore(backup);
    await savedLookup((await signedIn(server, { as: 'two-restores-offer' })).meng, 'jumped');
    await one.meng.sync();
    assert.equal(vaultLookup(server, one.user, l2)?.type, 'lookup', 'L2, lost by the second restore, did not come back');
    assert.notEqual((await one.meng.pending()).replica, 'diverged');
    await one.meng.sync();
    await assertEqualToVault(server, one.user, one.factory);
    server.close();
  });

  test('a word status the server lost comes back as the user set it, even when its lookup returns in an earlier page', HANG, async () => {
    const server = inProcessServer({ limits: false });
    const { meng, user, factory } = await signedIn(server);
    await savedLookup(meng, 'hello');
    const backup = server.snapshot();
    const letter = (n: number): string => String.fromCharCode(97 + n);
    const texts = ['aaed', ...Array.from({ length: 204 }, (_, i) => `b${letter(Math.floor(i / 26))}${letter(i % 26)}ed`)];
    for (const text of texts) await lookUp(meng, capture(text));
    for (let i = 0; i < 4; i++) await meng.sync();
    const word = vaultEntities(server, user).find((entity) => entity.type === 'word' && entity.value.lemma.startsWith('aa'));
    assert.ok(word?.type === 'word', 'no word for the first lookup');
    await meng.change([{ kind: 'word.status', lemma: word.value.lemma, status: 'known' }]);
    server.restore(backup);
    for (let i = 0; i < 3; i++) await meng.sync();
    const after = vaultEntities(server, user).find((entity) => entity.type === 'word' && entity.value.lemma === word.value.lemma);
    assert.equal(after?.type === 'word' ? after.value.status : 'missing', 'known');
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a lookup erased after the backup stays erased: lookup.erase is the only change the device sends', HANG, async () => {
    const server = inProcessServer();
    const { meng, user, factory, bodies } = await signedIn(server);
    const l1 = await savedLookup(meng, 'ran');
    await savedLookup(meng, 'slept');
    const backup = server.snapshot();
    await meng.change([erase(l1)]);
    server.restore(backup);
    bodies.length = 0;
    await meng.sync();
    const sent = bodies.filter(({ path }) => path === '/v1/changes').map(({ body }) => body);
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.includes('lookup.erase') && !sent[0]!.includes('lookup.hidden'), sent[0]);
    assert.equal(vaultLookup(server, user, l1)?.type, 'lookup.erased');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a hide made after the backup is lost: the device takes the server row and sends no change for it', HANG, async () => {
    const server = inProcessServer();
    const { meng, user, factory, bodies } = await signedIn(server);
    const l1 = await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    await meng.change([hide(l1, true)]);
    server.restore(backup);
    bodies.length = 0;
    await meng.sync();
    await meng.sync();
    assert.deepEqual(bodies.filter(({ path }) => path === '/v1/changes' || path === '/v1/vault/import').map(({ path }) => path), []);
    const back = vaultLookup(server, user, l1);
    assert.equal(back?.type === 'lookup' && back.value.hidden, false);
    assert.equal(hiddenOf(await meng.history({ cursor: null, limit: 10, hidden: 'include' }), l1), false, 'the device kept its own hide');
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a queued change for a lookup the restore lost reaches the server only after the lookup is offered back', HANG, async () => {
    const server = inProcessServer();
    let importing = true;
    const { meng, user, factory, seen } = await signedIn(server, { front: (path) => (!importing && path === '/v1/vault/import' ? 'offline' : undefined) });
    await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(meng, 'slept');
    server.restore(backup);
    importing = false;
    seen.length = 0;
    await meng.change([hide(l2, true)]);
    assert.equal(vaultLookup(server, user, l2), undefined);
    assert.ok(!seen.includes('POST /v1/changes'), 'the change left before the lookup was offered back');
    importing = true;
    seen.length = 0;
    await meng.sync();
    assert.ok(seen.indexOf('POST /v1/vault/import') >= 0 && seen.indexOf('POST /v1/vault/import') < seen.indexOf('POST /v1/changes'), seen.join(', '));
    const back = vaultLookup(server, user, l2);
    assert.equal(back?.type === 'lookup' && back.value.hidden, true);
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a returned row the server refuses every time is parked after five tries, stays in the replica, does not block the queue, and retryReturns offers it again', HANG, async () => {
    const server = inProcessServer();
    let poison: string | null = null;
    const { meng, user, factory } = await signedIn(server, { front: (path, body) => (path === '/v1/vault/import' && poison !== null && body.includes(poison) ? 500 : undefined) });
    const l1 = await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(meng, 'slept');
    poison = l2;
    server.restore(backup);
    await meng.change([hide(l1, true)]);
    for (let i = 0; i < 5; i++) await meng.sync();
    const row = (await rowsOf(factory)).find((one) => keyOf(one.entity) === `lookup ${l2}`);
    assert.deepEqual([row?.parked, row?.strikes], [true, 5]);
    assert.ok((await meng.history({ cursor: null, limit: 50, hidden: 'include' })).items.some((item) => item.id === l2), 'the parked row left what the user sees');
    const first = vaultLookup(server, user, l1);
    assert.equal(first?.type === 'lookup' && first.value.hidden, true, 'the queue stayed blocked behind the parked row');
    assert.equal((await meng.pending()).unreturned, 1);
    await meng.sync();
    await assertEqualToVault(server, user, factory, new Set([`lookup ${l2}`]));
    poison = null;
    await meng.retryReturns();
    assert.equal(vaultLookup(server, user, l2)?.type, 'lookup', 'retryReturns did not offer the parked row again');
    assert.equal((await meng.pending()).unreturned, 0);
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('backendUrl moves to another server after sign-in: the lost lookup and the erase go back to the server that granted the session, and the other gets nothing', HANG, async () => {
    const server = inProcessServer();
    const B = 'http://other.invalid';
    let backend = server.origin;
    const { meng, user, factory, seen, origins } = await signedIn(server, { backendUrl: () => backend });
    const l1 = await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(meng, 'slept');
    await meng.change([erase(l1)]);
    server.restore(backup);
    backend = B;
    seen.length = 0;
    origins.length = 0;
    await meng.sync();
    assert.ok(seen.includes('POST /v1/vault/import') && seen.includes('POST /v1/changes'), `setup: ${seen.join(', ')}`);
    assert.deepEqual(origins.filter((origin) => origin !== server.origin), [], `requests left for ${B}`);
    assert.equal(vaultLookup(server, user, l2)?.type, 'lookup');
    assert.equal(vaultLookup(server, user, l1)?.type, 'lookup.erased');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('an ignore rule made after the backup is lost by the restore and comes back', HANG, async () => {
    const server = inProcessServer();
    const { meng, user, factory } = await signedIn(server);
    await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    await meng.change([{ kind: 'ignore.rule', scope: 'host', value: 'example.com', subdomains: false, ignored: true }]);
    server.restore(backup);
    await meng.sync();
    const rule = vaultEntities(server, user).find((entity) => entity.type === 'ignore' && entity.value.value === 'example.com');
    assert.equal(rule?.type === 'ignore' && rule.value.ignored, true, 'the lost rule did not come back');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('the import answers 503 for two syncs: the change aimed at the lost lookup waits on the offer path too, and lands once the lookup is offered back', HANG, async () => {
    const server = inProcessServer();
    let importDown = false;
    const { meng, user, factory, bodies } = await signedIn(server, { front: (path) => (importDown && path === '/v1/vault/import' ? 503 : undefined) });
    await savedLookup(meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(meng, 'slept');
    server.restore(backup);
    importDown = true;
    await meng.change([hide(l2, true)]);
    await meng.sync();
    await meng.sync();
    const imports = bodies.filter(({ path }) => path === '/v1/vault/import').length;
    assert.ok(imports >= 2, `setup: ${imports} import requests in two syncs`);
    assert.deepEqual(bodies.filter(({ path, body }) => path === '/v1/changes' && body.includes(l2)).map(({ body }) => body), [], 'the change left while its lookup was still owed');
    assert.equal(vaultLookup(server, user, l2), undefined);
    importDown = false;
    await meng.sync();
    const back = vaultLookup(server, user, l2);
    assert.equal(back?.type === 'lookup' && back.value.hidden, true);
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('Test 32: a row returned into a full vault is parked at once, not deleted', HANG, async () => {
    const server = inProcessServer({ env: { MENG_VAULT_BYTES: '24000' } });
    const one = await signedIn(server, { as: 'full' });
    await savedLookup(one.meng, 'ran');
    const backup = server.snapshot();
    const l2 = await savedLookup(one.meng, 'slept');
    server.restore(backup);
    const other = await signedIn(server, { as: 'full' });
    for (let i = 0; i < 60; i++) {
      const c = capture(`filler${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
      await lookUp(other.meng, c);
      await other.meng.sync();
      if (vaultLookup(server, other.user, c.id) === undefined) break;
    }
    await one.meng.sync();
    const row = (await rowsOf(one.factory)).find((held) => keyOf(held.entity) === `lookup ${l2}`);
    assert.equal(vaultLookup(server, one.user, l2), undefined, 'the filler did not fill the vault');
    assert.equal(row?.parked, true, 'the row refused with vault_full was not parked');
    assert.ok((await one.meng.pending()).unreturned >= 1, 'pending().unreturned does not count the parked row');
    server.close();
  });
});

describe('a row the restore lost returns before anything that could replace it', () => {
  const wordIn = (server: TestServer, user: UserId, lemma: string): string =>
    vaultEntities(server, user).flatMap((entity) => (entity.type === 'word' && entity.value.lemma === lemma ? [entity.value.status] : []))[0] ?? 'missing';
  const replicaWord = async (factory: IDBFactory, lemma: string): Promise<[string, number] | null> => {
    const row = (await rowsOf(factory, 'words')).find(({ entity }) => entity.type === 'word' && entity.value.lemma === lemma);
    return row?.entity.type === 'word' ? [row.entity.value.status, row.gen] : null;
  };
  const lemmaOf = async (factory: IDBFactory, id: LookupId): Promise<LemmaKey> => {
    const lemma = (await rowsOf(factory)).flatMap(({ entity }) => (entity.type === 'lookup' && entity.value.id === id && entity.value.lemma !== null ? [entity.value.lemma] : []))[0];
    assert.ok(lemma !== undefined, 'setup: no lemma');
    return lemma;
  };
  const imported = (bodies: Array<{ path: string; body: string }>): string[] => bodies.filter(({ path }) => path === '/v1/vault/import').map(({ body }) => body);
  const elsewhere = (capture: Capture): Capture => ({
    ...capture, context: { sentence: `A cat ${capture.text} away.`, paragraph: `A cat ${capture.text} away.`, before: 'A cat ', after: ' away.' },
    anchor: { exact: capture.text, prefix: 'A cat ', suffix: ' away.' }, page: { kind: 'web', url: 'https://example.com/other', title: 'Other' },
  });
  async function knownLost(front: (path: string, body: string) => 'offline' | number | undefined, quota?: () => boolean, as?: string) {
    const server = inProcessServer();
    const one = await signedIn(server, { front, ...(quota === undefined ? {} : { quota }), ...(as === undefined ? {} : { as }) });
    const backup = server.snapshot();
    const lemma = await lemmaOf(one.factory, await savedLookup(one.meng, 'slept'));
    await one.meng.change([{ kind: 'word.status', lemma, status: 'known' }]);
    assert.equal(wordIn(server, one.user, lemma), 'known', 'setup');
    server.restore(backup);
    return { server, lemma, ...one };
  }

  test('the owed known word goes out alone before any lookup, so an import batch that goes offline after it cannot let a lookup replace it', HANG, async () => {
    const server = inProcessServer({ limits: false });
    let imports = 0;
    let failSecond = false;
    const { meng, user, factory, bodies } = await signedIn(server, {
      front: (path) => (path === '/v1/vault/import' && ++imports === 2 && failSecond ? 'offline' : undefined),
    });
    const backup = server.snapshot();
    const letter = (n: number): string => String.fromCharCode(97 + n);
    for (let i = 0; i < 205; i++) await lookUp(meng, capture(`zq${letter(Math.floor(i / 26))}${letter(i % 26)}`));
    for (let i = 0; i < 4; i++) await meng.sync();
    const first = (await rowsOf(factory)).map(({ entity }) => entity).filter((entity) => entity.type === 'lookup').sort((a, b) => (a.value.id < b.value.id ? -1 : 1))[0];
    assert.ok(first?.type === 'lookup' && first.value.lemma !== null && (await rowsOf(factory)).length === 205, 'setup: the replica does not hold the 205 lookups');
    const lemma = first.value.lemma;
    await meng.change([{ kind: 'word.status', lemma, status: 'known' }]);
    assert.equal(wordIn(server, user, lemma), 'known', 'setup');
    server.restore(backup);
    imports = 0;
    failSecond = true;
    bodies.length = 0;
    await meng.sync();
    assert.equal(imports, 2, 'setup: the second import batch did not go out');
    const [alone] = imported(bodies);
    assert.ok(alone !== undefined && alone.includes('"type":"word"') && !alone.includes('"type":"lookup"'), 'the first import batch is not the owed word alone');
    assert.equal(wordIn(server, user, lemma), 'known', 'the word did not reach the server before the lookups');
    failSecond = false;
    await meng.sync();
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 1]);
    assert.equal(wordIn(server, user, lemma), 'known');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a ready draft for the lemma of an owed word stays on the device until the word is returned, then lands without replacing it', HANG, async () => {
    let offline: 'all' | 'import' | null = null;
    const { server, meng, user, factory, seen, lemma } = await knownLost((path) =>
      (offline === 'all' && path.startsWith('/v1/')) || (offline === 'import' && path === '/v1/vault/import') ? 'offline' : undefined);
    offline = 'all';
    const again = elsewhere(capture('slept'));
    assert.equal((await lookUp(meng, again)).item.at, 'device', 'setup: the second lookup did not stay a draft');
    offline = 'import';
    seen.length = 0;
    await meng.sync();
    assert.ok(seen.includes('POST /v1/vault/import') && !seen.includes('POST /v1/drafts'), `the draft went out while the word was owed: ${seen.join(', ')}`);
    assert.equal(wordIn(server, user, lemma), 'missing');
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 0]);
    offline = null;
    await meng.sync();
    await meng.sync();
    const landed = vaultLookup(server, user, again.id);
    assert.equal(landed?.type === 'lookup' && landed.value.lemma, lemma, 'the draft did not land on the lemma of the owed word');
    assert.equal(wordIn(server, user, lemma), 'known');
    await meng.sync();
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('while the owed word fails on its own, its lookup is not offered, and the word lands known once the server takes it', HANG, async () => {
    let failWord = false;
    const { server, meng, user, factory, bodies, lemma } = await knownLost((path, body) =>
      (failWord && path === '/v1/vault/import' && body.includes('"type":"word"') ? 500 : undefined));
    failWord = true;
    bodies.length = 0;
    await meng.sync();
    assert.ok(imported(bodies).length >= 2, 'setup: the word was not sent on its own');
    assert.deepEqual(imported(bodies).filter((body) => body.includes('"type":"lookup"')), [], 'a lookup was offered while its word was owed');
    assert.equal(wordIn(server, user, lemma), 'missing');
    failWord = false;
    await meng.sync();
    await meng.sync();
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 1]);
    assert.equal(wordIn(server, user, lemma), 'known');
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a lookup on the project quota for the lemma of an owed word, after the device opened its generation, leaves the word known', HANG, async () => {
    let importOffline = false;
    let quota = true;
    const { server, meng, user, factory, seen, lemma } = await knownLost((path) => (importOffline && path === '/v1/vault/import' ? 'offline' : undefined), () => quota);
    quota = false;
    importOffline = true;
    await meng.sync();
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 0], 'setup: the word is not owed');
    quota = true;
    seen.length = 0;
    assert.equal((await lookUp(meng, elsewhere(capture('slept')))).item.at, 'server');
    assert.ok(seen.includes('POST /v1/lookups'), `setup: the lookup did not use the quota: ${seen.join(', ')}`);
    assert.equal(wordIn(server, user, lemma), 'learning', 'setup: the lookup did not make the learning word');
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 0], 'the lookup response replaced the owed word');
    importOffline = false;
    quota = false;
    await meng.sync();
    await meng.sync();
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 1]);
    assert.equal(wordIn(server, user, lemma), 'known');
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  test('a lookup with the device\'s own key for the lemma of an owed word, after the device opened its generation, waits as a draft and leaves the word known', HANG, async () => {
    let importOffline = false;
    const { server, meng, user, factory, seen, lemma } = await knownLost((path) => (importOffline && path === '/v1/vault/import' ? 'offline' : undefined));
    importOffline = true;
    await meng.sync();
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 0], 'setup: the word is not owed');
    seen.length = 0;
    const again = elsewhere(capture('slept'));
    assert.equal((await lookUp(meng, again)).item.at, 'device', 'the lookup left the device while the word was owed');
    assert.ok(!seen.includes('POST /v1/drafts') && !seen.includes('POST /v1/lookups'), `the lookup reached the server: ${seen.join(', ')}`);
    assert.equal(wordIn(server, user, lemma), 'missing');
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 0]);
    importOffline = false;
    await meng.sync();
    await meng.sync();
    assert.equal(vaultLookup(server, user, again.id)?.type, 'lookup', 'the draft did not land');
    assert.deepEqual(await replicaWord(factory, lemma), ['known', 1]);
    assert.equal(wordIn(server, user, lemma), 'known');
    await assertEqualToVault(server, user, factory);
    server.close();
  });

  for (const status of ['learning', 'skipped'] as const) {
    test(`the race after a quota lookup: the owed word passed over by the lookup reply, then set ${status} by B, takes B's value on the next pull`, HANG, async () => {
      let importOffline = false;
      let quota = true;
      const as = `passed-${status}`;
      const { server, meng, user, factory, lemma } = await knownLost((path) => (importOffline && path === '/v1/vault/import' ? 'offline' : undefined), () => quota, as);
      const b = await signedIn(server, { as });
      quota = false;
      importOffline = true;
      await meng.sync();
      quota = true;
      assert.equal((await lookUp(meng, elsewhere(capture('slept')))).item.at, 'server', 'setup: the lookup did not use the quota');
      assert.deepEqual(await replicaWord(factory, lemma), ['known', 0], 'setup: the lookup reply replaced the owed word');
      await b.meng.sync();
      if (status === 'learning') await b.meng.change([{ kind: 'word.status', lemma, status: 'skipped' }]);
      await b.meng.change([{ kind: 'word.status', lemma, status }]);
      importOffline = false;
      quota = false;
      await meng.sync();
      await meng.sync();
      assert.equal(wordIn(server, user, lemma), status, 'the owed word of A overwrote the status B set after the lookup');
      assert.deepEqual(await replicaWord(factory, lemma), [status, 1]);
      await b.meng.sync();
      await assertEqualToVault(server, user, factory);
      await assertEqualToVault(server, user, b.factory);
      server.close();
    });
  }

  async function twoDevices(setup: (a: Awaited<ReturnType<typeof signedIn>>) => Promise<void>, mine: (a: Awaited<ReturnType<typeof signedIn>>) => Promise<void>,
    theirs: (b: Awaited<ReturnType<typeof signedIn>>) => Promise<void>) {
    const server = inProcessServer();
    let gets = 0;
    let pause = false;
    const a = await signedIn(server, { as: 'two', front: (path) => (pause && path === '/v1/sync' && ++gets === 2 ? 'offline' : undefined) });
    const b = await signedIn(server, { as: 'two' });
    assert.equal(a.user, b.user, 'setup: two devices of one account');
    await setup(a);
    await b.meng.sync();
    const backup = server.snapshot();
    await mine(a);
    server.restore(backup);
    pause = true;
    await a.meng.sync();
    pause = false;
    assert.equal(gets, 2, 'setup: the first sync of A did not open a generation');
    await b.meng.sync();
    await theirs(b);
    await b.meng.sync();
    a.bodies.length = 0;
    for (let i = 0; i < 3; i++) await a.meng.sync();
    await b.meng.sync();
    await b.meng.sync();
    await assertEqualToVault(server, a.user, a.factory);
    await assertEqualToVault(server, a.user, b.factory);
    return { server, a, b, sent: imported(a.bodies) };
  }

  test('a word the backup kept, set by A after the backup and rewritten by B after the restore: the pull takes B\'s value and A imports nothing for it', HANG, async () => {
    let lemma = '' as LemmaKey;
    const { server, a, sent } = await twoDevices(
      async (one) => { lemma = await lemmaOf(one.factory, await savedLookup(one.meng, 'slept')); },
      async (one) => { await one.meng.change([{ kind: 'word.status', lemma, status: 'known' }]); },
      async (two) => {
        await two.meng.change([{ kind: 'word.status', lemma, status: 'skipped' }]);
        await two.meng.change([{ kind: 'word.status', lemma, status: 'learning' }]);
      },
    );
    assert.equal(wordIn(server, a.user, lemma), 'learning', 'the import of A overwrote the status B set after the restore');
    assert.deepEqual(sent.filter((body) => body.includes('"type":"word"')), []);
    server.close();
  });

  test('an ignore rule the backup kept, changed by A after the backup and rewritten by B after the restore: the pull takes B\'s rule and A imports nothing for it', HANG, async () => {
    const rule = (subdomains: boolean, ignored: boolean): ChangeBody => ({ kind: 'ignore.rule', scope: 'host', value: 'example.com', subdomains, ignored });
    const { server, a, sent } = await twoDevices(
      async (one) => { await one.meng.change([rule(false, true)]); },
      async (one) => { await one.meng.change([rule(false, false)]); },
      async (two) => { await two.meng.change([rule(true, true)]); },
    );
    const held = vaultEntities(server, a.user).find((entity) => entity.type === 'ignore' && entity.value.value === 'example.com');
    assert.deepEqual(held?.type === 'ignore' && [held.value.subdomains, held.value.ignored], [true, true], 'the import of A overwrote the rule B set after the restore');
    assert.deepEqual(sent.filter((body) => body.includes('"type":"ignore"')), []);
    server.close();
  });

  for (const status of ['learning', 'skipped'] as const) {
    test(`the race: a word the restore lost and A still owes is written on the restored server before A returns it (B leaves it ${status}): the server's value wins on both devices`, HANG, async () => {
      let lemma = '' as LemmaKey;
      const { server, a } = await twoDevices(
        async (one) => { await savedLookup(one.meng, 'ran'); },
        async (one) => {
          lemma = await lemmaOf(one.factory, await savedLookup(one.meng, 'slept'));
          await one.meng.change([{ kind: 'word.status', lemma, status: 'known' }]);
        },
        async (two) => {
          await lookUp(two.meng, elsewhere(capture('slept')));
          await two.meng.sync();
          if (status === 'skipped') await two.meng.change([{ kind: 'word.status', lemma, status }]);
        },
      );
      assert.equal(wordIn(server, a.user, lemma), status);
      assert.deepEqual(await replicaWord(a.factory, lemma), [status, 1]);
      server.close();
    });
  }
});

const hiddenOf =(page: { items: Array<{ id: string; at: string; hidden?: boolean }> }, id: LookupId): boolean | null =>
  page.items.find((item) => item.id === id)?.hidden ?? null;
