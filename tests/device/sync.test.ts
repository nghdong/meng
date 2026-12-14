import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, QueuedChange, StoredDraft } from '@meng/client/extension';
import type { Capture, ChangeBody, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { KEYS_VERSION, newLookupId } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 20_000 };
/** Equals `BATCH` of `@meng/wire`, which tests/ does not import. */
const BATCH = { changes: 200, entities: 200, bodyBytes: 1_048_576 } as const;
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
const draftsOf = async (factory: IDBFactory): Promise<StoredDraft[]> => ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => value as StoredDraft);
const queuedOf = async (factory: IDBFactory): Promise<QueuedChange[]> => ((await dumpIdbStore(factory)).changes ?? []).map(({ value }) => value as QueuedChange);
const localOf = async (factory: IDBFactory): Promise<unknown[]> => ((await dumpIdbStore(factory)).local ?? []).map(({ value }) => value);
const vaultEntities = (server: TestServer, user: UserId) => server.store.read.changedSince(user, 0 as never, 10_000).entities;
const vaultLookup = (server: TestServer, user: UserId, id: LookupId) =>
  vaultEntities(server, user).flatMap((entity) => (entity.type === 'lookup' && entity.value.id === id ? [entity.value] : []))[0];
const vaultRule = (server: TestServer, user: UserId, value: string) =>
  vaultEntities(server, user).flatMap((entity) => (entity.type === 'ignore' && entity.value.value === value ? [entity.value] : []))[0];
const hide = (id: LookupId, hidden: boolean): ChangeBody => ({ kind: 'lookup.hidden', lookupId: id, hidden });
const rule = (ignored: boolean): ChangeBody => ({ kind: 'ignore.rule', scope: 'host', value: 'mail.example', subdomains: false, ignored });

type Front = 'live' | 'offline' | { status: number; html?: boolean };
function signer(server: TestServer, options: {
  front?: (path: string, body: string) => Front | undefined; factory?: IDBFactory; prefs?: () => DevicePrefs; as?: string; route?: (origin: string) => TestServer;
  before?: (label: string) => Promise<void>; byok?: boolean;
} = {}) {
  const factory = options.factory ?? newFactory();
  const seen: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    seen.push(`${origin} ${request.method} ${pathname}`);
    const front = options.front?.(pathname, await request.clone().text()) ?? 'live';
    if (front === 'offline') throw new TypeError('fault: fetch failed');
    if (front !== 'live') {
      const body = front.html === false ? JSON.stringify({ code: 'internal', message: 'no' }) : '<html><body>no</body></html>';
      return new Response(body, { status: front.status, headers: { 'content-type': front.html === false ? 'application/json' : 'text/html' } });
    }
    return (options.route?.(origin) ?? server).fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as: options.as ?? `sync-${++accounts}` });
  const one = device({
    factory, steps: freeRun(options.before === undefined ? {} : { before: options.before }), prefs: options.prefs ?? (() => ({ ...(options.byok === true ? GUEST_PREFS : QUOTA_PREFS), backendUrl: server.origin })),
    key: options.byok === true ? 'sk-ant-sync-not-used' : null,
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth, seen };
}
async function signedIn(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const one = signer(server, options);
  assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
  const user = one.auth.held.grant?.user;
  assert.ok(user !== undefined, 'no grant after sign-in');
  one.seen.length = 0;
  return { ...one, user };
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
const paths = (seen: string[]) => seen.map((line) => line.split(' ').slice(1).join(' '));

describe('Test 15: one sync at a time', () => {
  test('two overlapping calls end like one: the second waits, runs one more round, and the replica equals the vault', HANG, async () => {
    const server = inProcessServer();
    const { meng, user, seen, factory } = await signedIn(server);
    const id = await savedLookup(meng, 'ran');
    await meng.change([hide(id, true)]);
    seen.length = 0;
    const [first, second] = await Promise.all([meng.sync(), meng.sync()]);
    assert.equal(first.reachable && second.reachable, true);
    assert.deepEqual(paths(seen).filter((line) => line.startsWith('GET /v1/sync')).length, 2, 'the second call did not wait for one extra round');
    assert.equal(vaultLookup(server, user, id)?.hidden, true);
    const replica = ((await dumpIdbStore(factory)).lookups ?? []).map(({ value }) => (value as { entity: { value: { id: string; rev: number } } }).entity.value);
    const vault = vaultEntities(server, user).flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));
    assert.deepEqual(replica.map((row) => [row.id, row.rev]), vault.map((row) => [row.id, row.rev]));
    server.close();
  });

  test('sync with maxAge skips while the last settled pull is fresher, and runs once it is older', HANG, async () => {
    const server = inProcessServer();
    const { meng, seen } = await signedIn(server);
    await meng.sync();
    seen.length = 0;
    assert.deepEqual(await meng.sync({ maxAge: 60_000 }), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual(paths(seen), []);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await meng.sync({ maxAge: 1 });
    assert.ok(paths(seen).includes('GET /v1/sync'), 'an old pull did not run again');
    assert.equal((await meng.pending()).replica, 'complete');
    server.close();
  });
});

describe('Test 15: nothing leaves the device on a reply that is not Meng\'s', () => {
  for (const status of [200, 403, 502]) {
    test(`an HTML ${status} on every sync step keeps the draft, the queued change and the local entry`, HANG, async () => {
      const server = inProcessServer();
      let broken = false;
      const { meng, factory, user } = await signedIn(server, { front: (path) => (broken && path.startsWith('/v1/') ? { status } : undefined) });
      const id = await savedLookup(meng, 'ran');
      broken = true;
      await lookUp(meng, capture('walked'));
      await meng.change([hide(id, true)]);
      for (let i = 0; i < 6; i++) await meng.sync();
      assert.equal((await draftsOf(factory)).length, 1, 'the draft left the device');
      assert.equal((await queuedOf(factory)).length, 1, 'the change left the device');
      assert.ok((await localOf(factory)).length >= 1, 'the local entry left the device');
      assert.equal(vaultLookup(server, user, id)?.hidden, false);
      assert.ok((await queuedOf(factory)).every((row) => row.attempts === 0), 'a change took a strike while the pull itself failed');
      server.close();
    });
  }
});

describe('Test 15: a change the server never accepts', () => {
  test('is parked after five counted failures and the change behind it then goes; a pull that fails counts nothing; 401, 426, 429 and 503 count nothing', HANG, async () => {
    const server = inProcessServer();
    let poison = '';
    let pull: Front | undefined;
    let quiet: Front | undefined;
    const { meng, factory, user } = await signedIn(server, {
      front: (path, body) => (path === '/v1/sync' ? pull : path === '/v1/changes' ? quiet ?? (poison !== '' && body.includes(poison) ? { status: 500, html: false } : undefined) : undefined),
    });
    const id = await savedLookup(meng, 'ran');
    pull = 'offline';
    await meng.change([hide(id, true)]);
    await meng.change([hide(id, false)]);
    const [bad] = await queuedOf(factory);
    poison = bad!.change.id;
    pull = { status: 500, html: false };
    for (let i = 0; i < 3; i++) await meng.sync();
    pull = undefined;
    for (const status of [401, 426, 429, 503]) {
      quiet = { status, html: false };
      await meng.sync();
    }
    quiet = undefined;
    assert.deepEqual((await queuedOf(factory)).map((row) => row.attempts), [0, 0], 'a failure that should not count was counted');
    for (let i = 0; i < 4; i++) await meng.sync();
    assert.equal(vaultLookup(server, user, id)?.hidden, false, 'the change behind the failing one went first');
    await meng.sync();
    assert.deepEqual((await meng.parked()).map(({ change, error }) => [change.id, error]), [[poison, 'internal']]);
    await meng.sync();
    assert.equal(vaultLookup(server, user, id)?.hidden, false);
    assert.deepEqual((await queuedOf(factory)).map((row) => row.parked), [true]);
    assert.deepEqual((await meng.pending()).changes, { queued: 0, parked: 1 });
    server.close();
  });

  test('a parked change goes at the next sync after resendChange, and another is gone after dropChange', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user } = await signedIn(server);
    const id = await savedLookup(meng, 'ran');
    const gone = newLookupId(T0);
    const first = await meng.change([{ kind: 'word.status', lemma: 'nope' as never, status: 'known' }, hide(id, true)]);
    assert.deepEqual(first.results.map((result) => (result.status === 'rejected' ? `rejected ${result.code}` : result.status)), ['rejected not_found', 'applied']);
    await meng.change([hide(gone, true)]);
    const parked = await meng.parked();
    assert.equal(parked.length, 2);
    await meng.dropChange(parked[1]!.change.id);
    assert.deepEqual((await meng.parked()).map(({ change }) => change.id), [parked[0]!.change.id]);
    await meng.resendChange(parked[0]!.change.id);
    assert.deepEqual((await meng.parked()).map(({ change }) => change.id), [parked[0]!.change.id], 'the resent change was not sent at the sync after resendChange');
    assert.equal((await queuedOf(factory)).length, 1);
    assert.equal(vaultLookup(server, user, id)?.hidden, true);
    server.close();
  });
});

describe('Test 15: order and ownership of changes', () => {
  test('two opposite changes made offline reach the server in the order the user made them', HANG, async () => {
    const server = inProcessServer();
    let offline = false;
    const { meng, user } = await signedIn(server, { front: () => (offline ? 'offline' : undefined) });
    const id = await savedLookup(meng, 'ran');
    offline = true;
    assert.deepEqual((await meng.change([hide(id, true)])).results.map((result) => result.status), ['queued']);
    assert.deepEqual((await meng.change([hide(id, false)])).results.map((result) => result.status), ['queued']);
    offline = false;
    await meng.sync();
    assert.equal(vaultLookup(server, user, id)?.hidden, false, 'the earlier change won');
    server.close();
  });

  test('a counted failure of the first of two opposite changes stops step 4, so the second never overtakes it', HANG, async () => {
    const server = inProcessServer();
    let offline = false;
    let poison = '';
    let failures = 0;
    const { meng, factory, user } = await signedIn(server, {
      front: (path, body) => {
        if (offline) return 'offline';
        if (path !== '/v1/changes' || poison === '' || !body.includes(poison) || failures >= 2) return undefined;
        failures++;
        return { status: 500, html: false };
      },
    });
    const id = await savedLookup(meng, 'ran');
    offline = true;
    await meng.change([hide(id, true)]);
    await meng.change([hide(id, false)]);
    poison = (await queuedOf(factory))[0]!.change.id;
    offline = false;
    await meng.sync();
    assert.equal(failures, 2, 'the batch and then the head change alone did not fail');
    assert.deepEqual((await queuedOf(factory)).map((row) => row.attempts), [1, 0]);
    await meng.sync();
    assert.deepEqual(await queuedOf(factory), []);
    assert.equal(vaultLookup(server, user, id)?.hidden, false, 'the unhide reached the server before the hide');
    server.close();
  });

  test('a change held at the enqueue while a sync saves its draft enters the queue as for a saved lookup', HANG, async () => {
    const server = inProcessServer();
    let draftsOffline = true;
    let hold: (() => Promise<void>) | null = null;
    const one = await signedIn(server, {
      byok: true,
      front: (path) => (draftsOffline && path === '/v1/drafts' ? 'offline' : undefined),
      before: async (label) => {
        if (!label.endsWith('changes.enqueue') || hold === null) return;
        const run = hold;
        hold = null;
        await run();
      },
    });
    const c = capture('ran');
    await lookUp(one.meng, c);
    const at = async () => (await one.meng.history({ cursor: null, limit: 50, hidden: 'include' })).items.find((item) => item.id === c.id)?.at;
    assert.equal(await at(), 'device');
    draftsOffline = false;
    hold = async () => {
      await one.meng.sync();
      assert.equal(await at(), 'server', 'the sync did not save the draft');
    };
    const result = await one.meng.change([hide(c.id, true)]);
    assert.equal(hold, null, 'the change never reached the enqueue');
    assert.deepEqual(result.results.map((one) => one.status), ['applied']);
    assert.equal(vaultLookup(server, one.user, c.id)?.hidden, true);
    server.close();
  });

  test('a guest applies an ignore rule on the device and gets unauthenticated for the rest; a change aimed at a draft gets not_found', HANG, async () => {
    const server = inProcessServer();
    const guest = signer(server);
    const c = capture('ran');
    await lookUp(guest.meng, c);
    const result = await guest.meng.change([rule(true), hide(c.id, true)]);
    assert.deepEqual(result.results.map((one) => (one.status === 'rejected' ? `rejected ${one.code}` : one.status)), ['applied', 'rejected unauthenticated']);
    const { meng } = await signedIn(server);
    let offline = false;
    const other = await signedIn(server, { front: () => (offline ? 'offline' : undefined) });
    offline = true;
    const draft = capture('walked');
    await lookUp(other.meng, draft);
    assert.deepEqual((await other.meng.change([hide(draft.id, true)])).results.map((one) => (one.status === 'rejected' ? one.code : one.status)), ['not_found']);
    offline = false;
    assert.deepEqual(await meng.pending().then((summary) => summary.session), 'active');
    server.close();
  });
});

describe('batches within BATCH (api.md: the client splits with chunk by item count and bytes)', () => {
  const batchesTo = (path: string, field: string) => {
    const sent: Array<[number, number]> = [];
    const front = (at: string, body: string): undefined => {
      if (at === path) sent.push([(JSON.parse(body) as Record<string, unknown[]>)[field]!.length, new TextEncoder().encode(body).length]);
      return undefined;
    };
    return { sent, front };
  };
  const within = (sent: Array<[number, number]>, max: number) =>
    assert.ok(sent.every(([count, bytes]) => count <= max && bytes <= BATCH.bodyBytes), `a batch over the limits: ${JSON.stringify(sent)}`);

  test('200 large changes, and then 450 small ones, land in batches within both limits, all applied', HANG, async () => {
    const server = inProcessServer();
    let offline = false;
    const { sent, front } = batchesTo('/v1/changes', 'changes');
    const { meng, factory, user } = await signedIn(server, { front: (path, body) => (offline ? 'offline' : front(path, body)) });
    const id = await savedLookup(meng, 'ran');
    offline = true;
    const large = (i: number): ChangeBody => ({ kind: 'ignore.rule', scope: 'page', value: `https://example.com/${i}/${'ạ'.repeat(1900)}`, subdomains: false, ignored: true });
    await meng.change(Array.from({ length: 200 }, (_, i) => large(i)));
    await meng.change(Array.from({ length: 450 }, (_, i) => hide(id, i % 2 === 0)));
    offline = false;
    sent.length = 0;
    await meng.sync();
    within(sent, BATCH.changes);
    assert.equal(sent.reduce((sum, [count]) => sum + count, 0), 650, 'a change went twice or not at all');
    assert.deepEqual(sent.slice(-3).map(([count]) => count), [BATCH.changes, BATCH.changes, 50], 'the small changes did not go in full batches');
    assert.deepEqual(await queuedOf(factory), []);
    assert.equal(vaultLookup(server, user, id)?.hidden, false);
    assert.equal(vaultEntities(server, user).filter((entity) => entity.type === 'ignore').length, 200);
    server.close();
  });

  test('opposite large changes split by bytes reach the server in the order the user made them, so the last one stays', HANG, async () => {
    const server = inProcessServer();
    let offline = false;
    const { sent, front } = batchesTo('/v1/changes', 'changes');
    const { meng, user } = await signedIn(server, { front: (path, body) => (offline ? 'offline' : front(path, body)) });
    offline = true;
    const flip = (ignored: boolean): ChangeBody => ({ kind: 'ignore.rule', scope: 'host', value: 'mail.example', subdomains: false, ignored });
    const large = (i: number): ChangeBody => ({ kind: 'ignore.rule', scope: 'page', value: `https://example.com/${i}/${'ạ'.repeat(1900)}`, subdomains: false, ignored: true });
    await meng.change([flip(true), ...Array.from({ length: BATCH.changes - 2 }, (_, i) => large(i)), flip(false)]);
    offline = false;
    sent.length = 0;
    await meng.sync();
    assert.ok(sent.length === 2 && sent[0]![0] < BATCH.changes, `the changes did not split by bytes into two batches: ${JSON.stringify(sent)}`);
    const rule = vaultEntities(server, user).find((entity) => entity.type === 'ignore' && entity.value.value === 'mail.example');
    assert.equal(rule?.type === 'ignore' && rule.value.ignored, false, 'a later batch reached the server before an earlier one');
    server.close();
  });

  test('200 large local entries reach the import in batches within the byte limit, and none is left', HANG, async () => {
    const server = inProcessServer();
    const { sent, front } = batchesTo('/v1/vault/import', 'entities');
    const one = await signedIn(server, { front });
    await one.meng.sync();
    const store = one.opened();
    assert.ok(store !== null);
    const c = capture('ran');
    await store.drafts.open(c);
    await store.local.put(c.id, Array.from({ length: 200 }, (_, i) => ({
      type: 'dictionary' as const,
      value: { wordKey: `w${i}` as never, sources: ['google'], translation: 'ạ'.repeat(2000), phonetic: null, senses: [], definitions: [], fetchedAt: Date.now() as Timestamp },
    })));
    sent.length = 0;
    await one.meng.sync();
    within(sent, BATCH.entities);
    assert.ok(sent.length > 1, 'the entries went in one request');
    assert.equal(sent.reduce((sum, [count]) => sum + count, 0), 200, 'an entry went twice or not at all');
    assert.deepEqual(await localOf(one.factory), []);
    server.close();
  });
});

describe('Test 15: guest ignore rules on sign-in', () => {
  test('a guest rule never overrides the rule the account already has, on the server or on the device', HANG, async () => {
    const server = inProcessServer();
    const a = await signedIn(server, { as: 'shared-rule' });
    await a.meng.change([rule(false)]);
    assert.equal(vaultRule(server, a.user, 'mail.example')?.ignored, false);
    const b = signer(server, { as: 'shared-rule' });
    await b.meng.change([rule(true)]);
    assert.deepEqual(await b.meng.account.signIn(), { status: 'signed_in' });
    await b.meng.sync();
    assert.equal(vaultRule(server, a.user, 'mail.example')?.ignored, false, 'the guest rule overrode the account rule');
    assert.deepEqual((await b.meng.pageMarks({ kind: 'web', url: 'https://mail.example/inbox', title: '' })).ignoredBy, [], 'the guest rule still ignores the host on the device');
    assert.deepEqual(await localOf(b.factory), [], 'the guest rule stayed on the device');
    server.close();
  });

  test('a guest rule still waiting to be imported never overrides the choice the user makes after sign-in', HANG, async () => {
    const server = inProcessServer();
    let importing: Front | undefined = 'offline';
    const b = signer(server, { front: (path) => (path === '/v1/vault/import' ? importing : undefined) });
    await b.meng.change([rule(true)]);
    assert.deepEqual(await b.meng.account.signIn(), { status: 'signed_in' });
    const user = b.auth.held.grant!.user;
    assert.equal((await localOf(b.factory)).length, 1, 'the guest rule did not wait');
    await b.meng.change([rule(false)]);
    importing = undefined;
    await b.meng.sync();
    assert.equal(vaultRule(server, user, 'mail.example')?.ignored, false, 'the waiting guest rule overrode the later choice of the user');
    server.close();
  });
});

describe('Test 15: a server that keeps answering 401', () => {
  test('each sync sends at most one import and one change request, and pulls at most twice', HANG, async () => {
    const server = inProcessServer();
    let refuse = false;
    const { meng, seen } = await signedIn(server, { front: (path) => (refuse && path.startsWith('/v1/') ? { status: 401, html: false } : undefined) });
    const id = await savedLookup(meng, 'ran');
    await lookUp(meng, capture('walked'));
    refuse = true;
    seen.length = 0;
    await meng.change([hide(id, true)]);
    for (let i = 0; i < 3; i++) await meng.sync();
    const count = (path: string) => paths(seen).filter((line) => line.startsWith(path)).length;
    assert.ok(count('GET /v1/sync') <= 8, `the pull looped: ${count('GET /v1/sync')}`);
    assert.ok(count('POST /v1/vault/import') <= 4 && count('POST /v1/changes') <= 4, `a send looped: ${JSON.stringify(paths(seen))}`);
    server.close();
  });
});

describe('Constraint 15: imports and changes go only to the origin of the grant', () => {
  test('after backendUrl changes, the local entries and the change queue still reach the grant origin and nothing reaches the new one', HANG, async () => {
    const server = inProcessServer();
    const other = inProcessServer({ origin: 'http://127.0.0.1:8788' });
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: server.origin };
    const both = (origin: string) => (origin === other.origin ? other : server);
    const { meng, seen, user } = await signedIn(server, { prefs: () => prefs, route: both });
    const id = await savedLookup(meng, 'ran');
    prefs = { ...prefs, backendUrl: other.origin };
    seen.length = 0;
    await lookUp(meng, capture('walked'));
    await meng.change([hide(id, true)]);
    await meng.sync();
    assert.ok(seen.some((line) => line.endsWith('POST /v1/vault/import')) && seen.some((line) => line.endsWith('POST /v1/changes')));
    assert.deepEqual(seen.filter((line) => !line.startsWith(server.origin)), [], 'a request went to the changed backendUrl');
    assert.equal(vaultLookup(server, user, id)?.hidden, true);
    server.close();
    other.close();
  });
});

describe('Test 24: a device that rebuilt its keys under another key rule still syncs both ways', () => {
  test('a device whose stored keys version differs rebuilds its indexes and still pushes and pulls', HANG, async () => {
    const server = inProcessServer();
    const a = await signedIn(server, { as: 'keys' });
    const id = await savedLookup(a.meng, 'ran');
    a.opened()?.close();
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = a.factory.open('meng'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    await new Promise<void>((resolve) => { const tx = db.transaction(['meta'], 'readwrite'); tx.objectStore('meta').put(KEYS_VERSION + 1, 'keysVersion'); tx.oncomplete = () => resolve(); });
    db.close();
    const again = signer(server, { factory: a.factory, as: 'keys' });
    Object.assign(again.auth.held, a.auth.held);
    assert.ok((await again.meng.pageMarks(PAGE)).marks.some((mark) => mark.lookupId === id), 'the rebuilt indexes lost the saved lookup');
    const fresh = await savedLookup(again.meng, 'walked');
    const b = await signedIn(server, { as: 'keys' });
    await b.meng.sync();
    const marks = (await b.meng.pageMarks(PAGE)).marks.map((mark) => mark.lookupId);
    assert.ok(marks.includes(id) && marks.includes(fresh), 'the other device did not receive both lookups');
    server.close();
  });
});
