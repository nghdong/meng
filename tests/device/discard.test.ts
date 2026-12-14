import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, DeviceSecrets, QueuedChange, StoredDraft } from '@meng/client/extension';
import type { Capture, Entity, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId, pageKeyOf } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, guestSecrets, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.now() as Timestamp;
let made = 0;
function capture(text: string, page: PageRef = PAGE): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type Dump = Awaited<ReturnType<typeof dumpIdbStore>>;
const rowsOf = (dump: Dump, name: string): unknown[] => (dump[name] ?? []).map(({ value }) => value);
const draftsOf = (dump: Dump): StoredDraft[] => rowsOf(dump, 'drafts') as StoredDraft[];
const erasesOf = (dump: Dump): LookupId[] =>
  (rowsOf(dump, 'changes') as QueuedChange[]).flatMap(({ change }) => (change.kind === 'lookup.erase' ? [change.lookupId] : []));
const replicaOf = (dump: Dump, id: LookupId): Entity | undefined =>
  ((dump.lookups ?? []).find(({ key }) => key === id)?.value as { entity: Entity } | undefined)?.entity;
const vaultOf = (server: TestServer, user: UserId, id: LookupId): Entity | undefined =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.find((entity) => (entity.type === 'lookup' || entity.type === 'lookup.erased') && entity.value.id === id);
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}

function signer(server: TestServer, options: {
  factory?: IDBFactory; held?: DeviceSecrets; prefs?: () => DevicePrefs; guest?: boolean;
  route?: (request: Request, pass: () => Promise<Response>) => Promise<Response>;
} = {}) {
  const factory = options.factory ?? newFactory();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const pass = (): Promise<Response> => server.fetch(request);
    return options.route === undefined ? pass() : options.route(request, pass);
  };
  const auth = options.guest === true ? guestSecrets() : fakeAuthDriver({ fetch, as: 'xavier', ...(options.held === undefined ? {} : { held: options.held }) });
  const one = device({
    factory, steps: freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin })), key: 'sk-ant-discard',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth };
}
async function signedIn(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const one = signer(server, options);
  assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = one.auth.held as DeviceSecrets;
  assert.ok(grant !== null);
  return { ...one, user: grant.user };
}
const path = (request: Request): string => `${request.method} ${new URL(request.url).pathname}`;

describe('Test 20: a discarded draft whose upload may have landed is never live on the server', () => {
  test('the draft lands but its answer is lost; the erase arrives after it and leaves a tombstone', HANG, async () => {
    const server = inProcessServer();
    let lose = true;
    const { meng, factory, user } = await signedIn(server, {
      route: async (request, pass) => {
        const response = await pass();
        if (lose && path(request) === 'POST /v1/drafts') {
          lose = false;
          throw new TypeError('fault: the answer was lost');
        }
        return response;
      },
    });
    const c = capture('ran');
    const settled = await lookUp(meng, c);
    assert.equal(settled.item.at, 'device', 'precondition: the device never heard the draft was saved');
    assert.equal(vaultOf(server, user, c.id)?.type, 'lookup', 'precondition: the draft landed');
    await meng.discard(c.id);
    const queued = await dumpIdbStore(factory);
    assert.deepEqual([draftsOf(queued).length, erasesOf(queued)], [0, [c.id]], 'the delete and the erase were not done together');
    await meng.sync();
    assert.equal(vaultOf(server, user, c.id)?.type, 'lookup.erased', 'the discarded lookup is live on the server');
    const after = await dumpIdbStore(factory);
    assert.deepEqual([replicaOf(after, c.id)?.type, erasesOf(after)], ['lookup.erased', []]);
    server.close();
  });

  test('the erase arrives before the draft: the server keeps a tombstone, and the late draft gets the tombstone verdict', HANG, async () => {
    const server = inProcessServer();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => {};
    const holding = new Promise<void>((resolve) => { reached = resolve; });
    let held = false;
    const first = await signedIn(server, {
      route: async (request, pass) => {
        if (!held && path(request) === 'POST /v1/drafts') {
          held = true;
          reached();
          await gate;
        }
        return pass();
      },
    });
    const c = capture('ran');
    const looking = lookUp(first.meng, c);
    await holding;
    await first.meng.discard(c.id);
    const other = signer(server, { factory: first.factory, held: first.auth.held as DeviceSecrets });
    await other.meng.sync();
    assert.equal(vaultOf(server, first.user, c.id)?.type, 'lookup.erased', 'the erase did not reach the server first');
    release();
    await looking;
    assert.equal(vaultOf(server, first.user, c.id)?.type, 'lookup.erased', 'the late draft brought the lookup back');
    await first.meng.sync();
    const after = await dumpIdbStore(first.factory);
    assert.deepEqual([draftsOf(after).length, replicaOf(after, c.id)?.type], [0, 'lookup.erased']);
    other.opened()?.close();
    server.close();
  });
});

describe('Test 20: erasing a saved lookup', () => {
  test('a second device of the account drops the content at its next pull and keeps a tombstone; its marks lose the lookup', HANG, async () => {
    const server = inProcessServer();
    const a = await signedIn(server);
    const c = capture('ran');
    await lookUp(a.meng, c);
    await a.meng.sync();
    const b = await signedIn(server);
    await b.meng.sync();
    assert.equal(replicaOf(await dumpIdbStore(b.factory), c.id)?.type, 'lookup', 'precondition: B holds the lookup');
    const made = await a.meng.change([{ kind: 'lookup.erase', lookupId: c.id }]);
    assert.equal(made.results[0]?.status, 'applied');
    await b.meng.sync();
    const row = (await dumpIdbStore(b.factory)).lookups?.find(({ key }) => key === c.id)?.value;
    assert.equal((row as { entity: Entity } | undefined)?.entity.type, 'lookup.erased');
    assert.ok(!JSON.stringify(row).includes('home.'), 'the tombstone on B still holds the content');
    assert.equal((await b.meng.pageMarks(PAGE)).marks.length, 0);
    server.close();
  });

  test('the ledger row of an erased quota lookup stays: it holds no content', HANG, async () => {
    const server = inProcessServer();
    const { meng, user } = await signedIn(server, { prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }) });
    const c = capture('ran');
    const settled = await lookUp(meng, c);
    assert.equal(settled.item.at, 'server');
    const before = server.store.write((tx) => tx.ledger.entry(c.id));
    assert.equal(before?.outcome, 'completed');
    assert.equal((await meng.change([{ kind: 'lookup.erase', lookupId: c.id }])).results[0]?.status, 'applied');
    assert.equal(vaultOf(server, user, c.id)?.type, 'lookup.erased');
    assert.deepEqual(server.store.write((tx) => tx.ledger.entry(c.id)), before, 'the erase changed the ledger row');
    server.close();
  });

  test('an erase made offline returns queued, and the next sync applies it', HANG, async () => {
    const server = inProcessServer();
    const net = { offline: false };
    const { meng, factory, user } = await signedIn(server, {
      route: async (request, pass) => {
        if (net.offline && new URL(request.url).pathname.startsWith('/v1/')) throw new TypeError('fault: fetch failed');
        return pass();
      },
    });
    const c = capture('ran');
    await lookUp(meng, c);
    await meng.sync();
    net.offline = true;
    const made = await meng.change([{ kind: 'lookup.erase', lookupId: c.id }]);
    assert.equal(made.results[0]?.status, 'queued');
    assert.equal(replicaOf(await dumpIdbStore(factory), c.id)?.type, 'lookup', 'the replica changed before the server accepted');
    net.offline = false;
    await meng.sync();
    assert.equal(vaultOf(server, user, c.id)?.type, 'lookup.erased');
    assert.equal(replicaOf(await dumpIdbStore(factory), c.id)?.type, 'lookup.erased');
    server.close();
  });

  test('three lookups of one page found through HistoryQuery.page each get one erase, and the page has no marks after the sync', HANG, async () => {
    const server = inProcessServer();
    const other: PageRef = { kind: 'web', url: 'https://example.com/other', title: 'Other' };
    const { meng, factory } = await signedIn(server);
    for (const text of ['ran', 'walked', 'slept']) await lookUp(meng, capture(text));
    const kept = capture('swam', other);
    await lookUp(meng, kept);
    await meng.sync();
    const page = await meng.history({ cursor: null, limit: 50, hidden: 'include', page: pageKeyOf(PAGE) });
    assert.equal(page.items.length, 3);
    const made = await meng.change(page.items.map((item) => ({ kind: 'lookup.erase' as const, lookupId: item.id })));
    assert.deepEqual(made.results.map((result) => result.status), ['applied', 'applied', 'applied']);
    await meng.sync();
    assert.equal((await meng.pageMarks(PAGE)).marks.length, 0);
    assert.equal((await meng.pageMarks(other)).marks.length, 1, 'an erase reached a lookup of another page');
    assert.deepEqual(erasesOf(await dumpIdbStore(factory)), []);
    server.close();
  });
});

describe('a guest discard', () => {
  test('deletes the draft and queues nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory } = signer(server, { guest: true });
    const c = capture('ran');
    await lookUp(meng, c);
    await meng.discard(c.id);
    const after = await dumpIdbStore(factory);
    assert.deepEqual([draftsOf(after).length, (after.changes ?? []).length], [0, 0]);
    server.close();
  });
});
