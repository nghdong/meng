import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, QueuedChange, StoredDraft } from '@meng/client/extension';
import { createVault } from '@meng/core';
import type { Capture, ClientId, LookupDraft, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory, replicaFingerprint } from './steps.ts';

const HANG = { timeout: 15_000 };
/** Equals `BATCH.page` of `@meng/wire`, which tests/ does not import. */
const PAGE_ROWS = 500;
const KEY = 'sk-ant-quota-signed-in-not-used';
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const OTHER_PAGE: PageRef = { kind: 'web', url: 'https://example.com/other', title: 'Other' };
const T0 = Date.now() as Timestamp;
let made = 0;
let accounts = 0;
function capture(text: string, page: PageRef = PAGE): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type Event = ClientLookupEvent | { type: 'thrown'; error: string };
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
const settledOf = (events: Event[]): Settled => {
  const last = events.at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
};
const draftsOf = async (factory: IDBFactory): Promise<StoredDraft[]> => ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => value as StoredDraft);
const queuedOf = async (factory: IDBFactory): Promise<QueuedChange[]> => ((await dumpIdbStore(factory)).changes ?? []).map(({ value }) => value as QueuedChange);
const replicaIds = async (factory: IDBFactory): Promise<string[]> => ((await dumpIdbStore(factory)).lookups ?? []).map(({ key }) => String(key));
const vaultLookups = (server: TestServer, user: UserId) => server.store.read.changedSince(user, 0 as never, 1000).entities
  .flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));

type Front = 'live' | 'offline' | { status: number };
function signer(server: TestServer, options: { front?: (path: string) => Front | undefined; factory?: IDBFactory; steps?: Steps; prefs?: () => DevicePrefs; auth?: ReturnType<typeof fakeAuthDriver>; route?: (origin: string) => TestServer } = {}) {
  const factory = options.factory ?? newFactory();
  const seen: string[] = [];
  const leaks: string[] = [];
  const fronts = new Map<string, Front>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    seen.push(`${origin} ${request.method} ${pathname}`);
    const parts = [request.url, await request.clone().text(), ...[...request.headers].map(([name, value]) => `${name}: ${value}`)];
    if (parts.some((part) => part.includes(KEY))) leaks.push(pathname);
    const front = options.front?.(pathname) ?? fronts.get(pathname) ?? 'live';
    if (front === 'offline') throw new TypeError('fault: fetch failed');
    if (front !== 'live') return new Response('<html><body>no</body></html>', { status: front.status, headers: { 'content-type': 'text/html' } });
    return (options.route?.(origin) ?? server).fetch(request);
  };
  const auth = options.auth ?? fakeAuthDriver({ fetch, as: `quota-${++accounts}` });
  const made = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...QUOTA_PREFS, backendUrl: server.origin })), key: KEY,
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => T0,
  });
  const paths = () => seen.map((line) => line.split(' ').slice(1).join(' '));
  return { ...made, factory, auth, seen, paths, leaks, fronts };
}
async function signedIn(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const made = signer(server, options);
  assert.deepEqual(await made.meng.account.signIn(), { status: 'signed_in' });
  const user = made.auth.held.grant?.user;
  assert.ok(user !== undefined, 'no grant after sign-in');
  made.seen.length = 0;
  return { ...made, user };
}
const lookUp = async (meng: Meng, c: Capture): Promise<Settled> => settledOf(await collect(meng.lookup(c)));

describe('Test 13, flow A: a signed-in quota lookup', () => {
  test('answered: the server saves it, the device settles on the replica copy with no draft left, the receipt is the personal quota, and Constraint 9 and 4 hold', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user, paths, leaks } = await signedIn(server);
    const c = capture('ran');
    const events = await collect(meng.lookup(c));
    const settled = settledOf(events);
    assert.ok(events.some((event) => event.type === 'section'), 'no section reached the device');
    assert.deepEqual([settled.item.id, settled.item.at, settled.error, settled.recalled], [c.id, 'server', null, null]);
    assert.ok(settled.item.answer !== null);
    assert.deepEqual(await draftsOf(factory), []);
    assert.deepEqual(vaultLookups(server, user).map((lookup) => [lookup.id, lookup.receipt?.payer]), [[c.id, 'personal_quota']]);
    assert.deepEqual(await replicaIds(factory), [c.id]);
    const print = replicaFingerprint(await dumpIdbStore(factory));
    assert.deepEqual(print.stored?.digests, print.recomputed.digests);
    assert.deepEqual(paths(), ['POST /v1/lookups']);
    assert.ok(!paths().includes('POST /v1/usage'), 'Constraint 9: a signed-in quota lookup sent a usage report');
    assert.equal((await dumpIdbStore(factory)).usage?.length, 0, 'Constraint 9: a signed-in quota lookup queued a usage report');
    assert.deepEqual(leaks, [], 'Constraint 4: a request carried the provider key');
    const marks = await meng.pageMarks(PAGE);
    assert.deepEqual(marks.marks.map((mark) => [mark.lookupId, mark.pending]), [[c.id, false]]);
    server.close();
  });

  test('replayed: a word another device already answered at this place costs no AI call, leaves no draft and no empty record, and settles on the old lookup', HANG, async () => {
    const server = inProcessServer();
    const mine = await signedIn(server);
    const other = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }), auth: fakeAuthDriver({ fetch: server.fetch, as: mine.auth.as }) });
    const first = capture('ran');
    await lookUp(other.meng, first);
    assert.deepEqual(await replicaIds(mine.factory), [], 'the replica of this device is not old');
    const calls = server.providerCalls();
    const c = capture('ran');
    const settled = await lookUp(mine.meng, c);
    assert.deepEqual([settled.item.id, settled.recalled, settled.error], [first.id, 'replay', null]);
    assert.equal(server.providerCalls(), calls, 'the replayed lookup called the provider');
    assert.deepEqual(mine.paths(), ['POST /v1/lookups']);
    assert.deepEqual(await draftsOf(mine.factory), []);
    assert.deepEqual(vaultLookups(server, mine.user).map((lookup) => lookup.id), [first.id]);
    server.close();
  });

  test('reused: the same word in the same sentence on another page copies the old answer under the new id, with no AI call and no draft left', HANG, async () => {
    const server = inProcessServer();
    const mine = await signedIn(server);
    const other = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }), auth: fakeAuthDriver({ fetch: server.fetch, as: mine.auth.as }) });
    const first = capture('ran');
    await lookUp(other.meng, first);
    const calls = server.providerCalls();
    const c = capture('ran', OTHER_PAGE);
    const settled = await lookUp(mine.meng, c);
    assert.deepEqual([settled.item.id, settled.item.at, settled.recalled, settled.error], [c.id, 'server', 'reuse', null]);
    assert.ok(settled.item.answer !== null);
    assert.equal(server.providerCalls(), calls);
    assert.deepEqual(await draftsOf(mine.factory), []);
    assert.deepEqual(vaultLookups(server, mine.user).map((lookup) => [lookup.id, lookup.reusedFrom]), [[first.id, null], [c.id, first.id]]);
    server.close();
  });

  test('unanswered: personal quota exhausted saves the lookup with no answer, and settled carries quota_exhausted', HANG, async () => {
    const server = inProcessServer({ env: { MENG_PERSONAL_UNITS_PER_DAY: '1' } });
    const { meng, factory, user } = await signedIn(server);
    await lookUp(meng, capture('ran'));
    const c = capture('walked');
    const settled = await lookUp(meng, c);
    assert.deepEqual([settled.item.at, settled.item.answer, settled.error?.code], ['server', null, 'quota_exhausted']);
    assert.deepEqual(await draftsOf(factory), []);
    assert.ok(vaultLookups(server, user).some((lookup) => lookup.id === c.id && lookup.answer === null));
    server.close();
  });

  test('a crash between drafts.finish and replica.adopt leaves the full answer in the draft, and the next sync removes the draft', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    const steps = freeRun({ crashAfter: 'drafts.finish' });
    const crashing = signer(server, { factory: first.factory, auth: first.auth, steps });
    const c = capture('ran');
    void collect(crashing.meng.lookup(c));
    await steps.crashed;
    crashing.opened()?.close();
    const [held] = await draftsOf(first.factory);
    assert.equal(held?.status, 'ready');
    assert.ok(held?.draft.result.kind === 'explained', 'the draft lost the answer');
    assert.deepEqual(await replicaIds(first.factory), []);
    const reopened = signer(server, { factory: first.factory, auth: first.auth });
    await reopened.meng.sync();
    assert.deepEqual(await draftsOf(first.factory), []);
    assert.deepEqual(await replicaIds(first.factory), [c.id]);
    server.close();
  });

  test('sign-out begun between the two transactions: adopt writes nothing and the draft keeps the full answer', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    first.opened()?.close();
    let made: ReturnType<typeof signer> | null = null;
    const steps = freeRun({ before: async (label) => { if (label.endsWith(':replica.adopt')) await made?.opened()?.session.beginSignOut(); } });
    made = signer(server, { factory: first.factory, auth: first.auth, steps });
    const c = capture('ran');
    await lookUp(made.meng, c);
    const [held] = await draftsOf(first.factory);
    assert.ok(held?.draft.result.kind === 'explained', 'the draft lost the answer');
    assert.deepEqual(await replicaIds(first.factory), []);
    assert.ok(vaultLookups(server, first.user).some((lookup) => lookup.id === c.id), 'the server did not save the lookup');
    server.close();
  });

  test('a discard while the server streams settles not_found, leaves no draft, and queues the erase', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    first.opened()?.close();
    const c = capture('ran');
    let made: ReturnType<typeof signer> | null = null;
    const steps = freeRun({ before: async (label) => { if (label.endsWith(':fetch.read')) await made?.meng.discard(c.id); } });
    made = signer(server, { factory: first.factory, auth: first.auth, steps });
    const settled = await lookUp(made.meng, c);
    assert.equal(settled.error?.code, 'not_found');
    assert.deepEqual(await draftsOf(first.factory), []);
    assert.deepEqual((await queuedOf(first.factory)).map(({ change }) => change.kind === 'lookup.erase' && change.lookupId), [c.id]);
    assert.equal(await made.meng.history({ cursor: null, limit: 10, hidden: 'include' }).then((page) => page.items.length), 0);
    server.close();
  });

  test('a discard that lands after the copy of flow A queues one erase, a second discard keeps it at one, and the sync sends it and the lookup leaves history and pageMarks', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    first.opened()?.close();
    const c = capture('ran');
    let made: ReturnType<typeof signer> | null = null;
    let late: Promise<void> | null = null;
    const steps = freeRun({ after: (label) => { if (label === 'main:replica.adopt' && late === null) late = made!.meng.discard(c.id); } });
    made = signer(server, { factory: first.factory, auth: first.auth, steps });
    const settled = await lookUp(made.meng, c);
    await late;
    assert.notEqual(late, null, 'the lookup never reached replica.adopt');
    assert.equal(settled.error?.code, 'not_found');
    const erases = async () => (await queuedOf(first.factory)).flatMap(({ change }) => (change.kind === 'lookup.erase' ? [change.lookupId] : []));
    assert.deepEqual(await erases(), [c.id]);
    assert.ok((await made.meng.pageMarks(c.page)).marks.some((mark) => mark.lookupId === c.id), 'the lookup left pageMarks before its erase reached the server');
    await made.meng.discard(c.id);
    assert.deepEqual(await erases(), [c.id], 'a second discard queued a second erase');
    await made.meng.sync();
    assert.deepEqual(await erases(), [], 'the erase stayed in the queue after the sync sent it');
    assert.ok(!vaultLookups(server, first.user).some((lookup) => lookup.id === c.id), 'the discarded lookup is live on the server');
    assert.equal((await made.meng.history({ cursor: null, limit: 10, hidden: 'include' })).items.length, 0, 'the discarded lookup is still in history');
    assert.ok(!(await made.meng.pageMarks(c.page)).marks.some((mark) => mark.lookupId === c.id), 'the discarded lookup is still in pageMarks');
    server.close();
  });

  test('the device side of the stream closes mid-way: the server still saves it, the draft stays open, and the next sync brings it to the replica', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user } = await signedIn(server);
    server.front('/v1/lookups', 'cut');
    const c = capture('ran');
    const settled = await lookUp(meng, c);
    assert.deepEqual([settled.item.at, settled.item.at === 'device' && settled.item.draft, settled.error?.code], ['device', 'open', 'offline']);
    for (let i = 0; i < 50 && !vaultLookups(server, user).some((lookup) => lookup.id === c.id); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    await meng.sync();
    assert.deepEqual(await draftsOf(factory), []);
    assert.deepEqual(await replicaIds(factory), [c.id]);
    server.close();
  });

  test('a guest lookup whose drafts.open runs after sign-in settles under the account on flow A', HANG, async () => {
    const server = inProcessServer();
    let made: ReturnType<typeof signer> | null = null;
    let signing: Promise<unknown> | null = null;
    const steps = freeRun({ before: async (label) => { if (label === 'main:drafts.open' && signing === null) signing = made?.meng.account.signIn().then(() => {}) ?? null; if (label === 'main:drafts.open') await signing; } });
    made = signer(server, { steps });
    const c = capture('ran');
    const settled = await lookUp(made.meng, c);
    const user = made.auth.held.grant?.user;
    assert.ok(user !== undefined);
    assert.deepEqual([settled.item.at, settled.error], ['server', null]);
    assert.ok(vaultLookups(server, user).some((lookup) => lookup.id === c.id && lookup.receipt?.payer === 'personal_quota'));
    assert.deepEqual(await draftsOf(made.factory), []);
    server.close();
  });
});

describe('Flow A: the access token and the origin of the grant', () => {
  test('a 401 exchanges the secret once and resends the lookup once, and the lookup settles', HANG, async () => {
    const server = inProcessServer();
    const { meng, paths } = await signedIn(server);
    server.rotateKey();
    const settled = await lookUp(meng, capture('ran'));
    assert.deepEqual([settled.item.at, settled.error], ['server', null]);
    assert.deepEqual(paths(), ['POST /v1/lookups', 'POST /oauth/token', 'POST /v1/lookups']);
    server.close();
  });

  test('session_expired on the exchange marks the session expired, clears the grant, sends no lookup, and the next lookup does not call the server', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    first.opened()?.close();
    const grant = first.auth.held.grant;
    assert.ok(grant !== null);
    server.store.write((tx) => tx.accounts.revokeGrant(grant.id, Date.now() as Timestamp));
    const fresh = signer(server, { factory: first.factory, auth: first.auth });
    const settled = await lookUp(fresh.meng, capture('ran'));
    assert.deepEqual([settled.item.at, settled.error?.code], ['device', 'session_expired']);
    assert.equal(first.auth.held.grant, null, 'the grant secret stayed');
    assert.equal(((await dumpIdbStore(first.factory)).session?.[0]?.value as { expired: boolean }).expired, true);
    const again = await lookUp(fresh.meng, capture('walked'));
    assert.equal(again.error?.code, 'session_expired');
    assert.deepEqual(fresh.paths(), ['POST /oauth/token']);
    assert.equal((await draftsOf(first.factory)).length, 2, 'Law 3: an expired session deleted a draft');
    server.close();
  });

  test('Constraint 15: a new Meng after backendUrl changes sends the exchange, the lookup, the re-exchange after a 401, and every pull to the grant origin only', HANG, async () => {
    const server = inProcessServer();
    const other = inProcessServer({ port: 8788 });
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: server.origin };
    const route = (origin: string): TestServer => (origin === other.origin ? other : server);
    const first = await signedIn(server, { prefs: () => prefs, route });
    first.opened()?.close();
    prefs = { ...prefs, backendUrl: other.origin };
    const fresh = signer(server, { factory: first.factory, auth: first.auth, prefs: () => prefs, route });
    await lookUp(fresh.meng, capture('ran'));
    await fresh.meng.sync();
    server.rotateKey();
    await lookUp(fresh.meng, capture('walked'));
    server.rotateKey();
    await fresh.meng.sync();
    const lines = fresh.seen.map((line) => line.replace(server.origin, 'grant'));
    assert.deepEqual(lines, [
      'grant POST /oauth/token', 'grant POST /v1/lookups', 'grant GET /v1/sync', 'grant POST /v1/vault/import',
      'grant POST /v1/lookups', 'grant POST /oauth/token', 'grant POST /v1/lookups',
      'grant GET /v1/sync', 'grant POST /oauth/token', 'grant GET /v1/sync', 'grant POST /v1/vault/import',
    ]);
    assert.deepEqual(other.requests, [], 'the changed backendUrl received a request');
    server.close();
    other.close();
  });
});

describe('Sync step 1 and the strike gate', () => {
  async function readyDraft(server: TestServer) {
    const made = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }) });
    made.fronts.set('/v1/drafts', { status: 500 });
    const c = capture('ran');
    await lookUp(made.meng, c);
    const attempts = async (): Promise<number> => (await draftsOf(made.factory)).find((row) => row.draft.capture.id === c.id)?.attempts ?? -1;
    assert.equal(await attempts(), 0, 'the send right after the lookup counted a strike: it runs with no pull');
    return { ...made, attempts };
  }

  test('a failed one-draft send counts when the pull of the same round reached its last page', HANG, async () => {
    const server = inProcessServer();
    const { meng, attempts } = await readyDraft(server);
    await meng.sync();
    assert.equal(await attempts(), 1);
    server.close();
  });

  for (const [name, front] of [['offline', 'offline'], ['500', { status: 500 }], ['429', { status: 429 }]] as const) {
    test(`a failed one-draft send does not count when the pull of the same round was ${name}`, HANG, async () => {
      const server = inProcessServer();
      const { meng, attempts, fronts } = await readyDraft(server);
      fronts.set('/v1/sync', front);
      await meng.sync();
      assert.equal(await attempts(), 0);
      server.close();
    });
  }

  test('a pull longer than one page brings every row and moves the cursor past the first page', HANG, async () => {
    const server = inProcessServer({ limits: false });
    const writer = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }) });
    const vault = createVault(server.store, { owner: writer.user, actor: { kind: 'user', client: 'test-seed' as ClientId } }, { now: () => Date.now() as Timestamp },
      { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() });
    const seeds: LookupDraft[] = Array.from({ length: PAGE_ROWS + 1 }, (_, n) => ({ capture: capture(`seed${n}`), result: { kind: 'none', aiError: null } }));
    for (let at = 0; at < seeds.length; at += 50) vault.commitDrafts(seeds.slice(at, at + 50));
    let pulls = 0;
    const front = (path: string): Front | undefined => (path === '/v1/sync' && ++pulls > 10 ? 'offline' : undefined);
    const reader = await signedIn(server, { auth: fakeAuthDriver({ fetch: server.fetch, as: writer.auth.as }), front });
    await reader.meng.sync();
    assert.deepEqual((await replicaIds(reader.factory)).sort(), seeds.map((seed) => seed.capture.id).sort());
    assert.ok(pulls >= 2 && pulls <= 10, `the pull asked for ${pulls} pages`);
    const state = ((await dumpIdbStore(reader.factory)).meta ?? []).find(({ key }) => key === 'replica')?.value as { cursor: unknown } | undefined;
    assert.notEqual(state?.cursor ?? null, null, 'the cursor stayed at the start');
    const print = replicaFingerprint(await dumpIdbStore(reader.factory));
    assert.deepEqual(print.stored?.digests, print.recomputed.digests);
    server.close();
  });

  test('a pull adopts every page, keeps the cursor, and its fingerprint equals the one recomputed from the rows', HANG, async () => {
    const server = inProcessServer();
    const writer = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }) });
    for (const word of ['ran', 'walked', 'slept']) await lookUp(writer.meng, capture(word));
    const reader = await signedIn(server, { auth: fakeAuthDriver({ fetch: server.fetch, as: writer.auth.as }) });
    const result = await reader.meng.sync();
    assert.deepEqual([result.reachable, (await replicaIds(reader.factory)).length], [true, 3]);
    const print = replicaFingerprint(await dumpIdbStore(reader.factory));
    assert.deepEqual(print.stored?.digests, print.recomputed.digests);
    assert.equal((await reader.meng.sync()).pulled, 0, 'the second pull did not start from the stored cursor');
    server.close();
  });
});

