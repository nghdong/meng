import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, DeviceSecrets, DeviceSession, DictionaryPort, QueuedChange, StoredDraft } from '@meng/client/extension';
import type { Capture, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.now() as Timestamp;
const REPLICA = ['lookups', 'words', 'dictionary', 'ignore'] as const;
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type Dump = Awaited<ReturnType<typeof dumpIdbStore>>;
const rowsOf = (dump: Dump, name: string): unknown[] => (dump[name] ?? []).map(({ value }) => value);
const draftsOf = (dump: Dump): StoredDraft[] => rowsOf(dump, 'drafts') as StoredDraft[];
const queuedOf = (dump: Dump): QueuedChange[] => rowsOf(dump, 'changes') as QueuedChange[];
const sessionOf = (dump: Dump): DeviceSession | null => (rowsOf(dump, 'session')[0] as DeviceSession | undefined) ?? null;
const replicaIds = (dump: Dump): string[] => (dump.lookups ?? []).map(({ key }) => String(key));
const replicaRows = (dump: Dump): number => REPLICA.reduce((sum, name) => sum + (dump[name]?.length ?? 0), 0);
const vaultIds = (server: TestServer, user: UserId): LookupId[] =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const vaultHidden = (server: TestServer, user: UserId, id: LookupId): boolean | undefined =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' && entity.value.id === id ? [entity.value.hidden] : []))[0];
const grantLive = (server: TestServer, user: UserId, grant: string): boolean => server.store.read.grants(user).find((row) => row.id === grant)?.revokedAt === null;
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}

function signer(server: TestServer, options: {
  factory?: IDBFactory; steps?: Steps; held?: DeviceSecrets; prefs?: () => DevicePrefs; adapter?: ProviderAdapter;
  route?: (request: Request, pass: () => Promise<Response>) => Promise<Response>; dictionary?: DictionaryPort;
} = {}) {
  const factory = options.factory ?? newFactory();
  const log: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    log.push(`fetch ${origin === server.origin ? '' : `${origin} `}${request.method} ${pathname}`);
    const pass = (): Promise<Response> => server.fetch(request);
    return options.route === undefined ? pass() : options.route(request, pass);
  };
  const auth = fakeAuthDriver({ fetch, as: 'xavier', ...(options.held === undefined ? {} : { held: options.held }) });
  const { clearGrant, write } = auth.secrets;
  auth.secrets.clearGrant = async (grant) => {
    log.push('clearGrant');
    await clearGrant(grant);
  };
  auth.secrets.write = async (patch) => {
    log.push(`write ${Object.keys(patch).sort().join(',')}`);
    await write(patch);
  };
  const one = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin })), key: 'sk-ant-sign-out',
    adapter: options.adapter ?? inProcessAdapter(), dictionary: options.dictionary ?? fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth, log };
}
async function signedIn(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const one = signer(server, options);
  assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = one.auth.held;
  assert.ok(grant !== null, 'no grant after sign-in');
  return { ...one, user: grant.user, grant: grant.id };
}
function cuttable() {
  const net = { offline: false };
  const route = async (request: Request, pass: () => Promise<Response>): Promise<Response> => {
    if (net.offline && new URL(request.url).pathname.startsWith('/v1/')) throw new TypeError('fault: fetch failed');
    return pass();
  };
  return { net, route };
}
async function pendingDevice(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const { net, route } = cuttable();
  const one = await signedIn(server, { ...options, route });
  const saved = capture('ran');
  await lookUp(one.meng, saved);
  await one.meng.sync();
  net.offline = true;
  const draft = capture('walked');
  await lookUp(one.meng, draft);
  await one.meng.change([{ kind: 'lookup.hidden', lookupId: saved.id, hidden: true }]);
  const before = await dumpIdbStore(one.factory);
  assert.deepEqual(replicaIds(before), [saved.id], 'precondition: the saved lookup is in the replica');
  assert.ok((before.meta ?? []).some(({ key }) => key !== 'keysVersion'), 'precondition: the replica has its cursor in meta');
  assert.deepEqual(draftsOf(before).map((row) => [row.draft.capture.id, row.status, row.owner]), [[draft.id, 'ready', one.user]], 'precondition: one ready draft of the account');
  assert.equal(queuedOf(before).length, 1, 'precondition: one queued change');
  assert.ok((before.local?.length ?? 0) > 0, 'precondition: a local-only dictionary entry');
  return { ...one, net, saved, draft, before };
}
function heldAdapter(): ProviderAdapter & { release: () => void; streaming: Promise<void> } {
  const inner = inProcessAdapter();
  let release = (): void => {};
  let started = (): void => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const streaming = new Promise<void>((resolve) => { started = resolve; });
  return {
    ...inner, release, streaming,
    async *stream(request, credentials, signal): AsyncIterable<ProviderEvent> {
      const events = inner.stream(request, credentials, signal)[Symbol.asyncIterator]();
      const first = await events.next();
      if (first.done !== true) yield first.value;
      started();
      await gate;
      for (let next = await events.next(); next.done !== true; next = await events.next()) yield next.value;
    },
  };
}
function beforeEnd(between: () => Promise<void>): Steps {
  let done = false;
  return freeRun({
    before: async (label) => {
      if (done || !label.endsWith('session.endSignOut')) return;
      done = true;
      await between();
    },
  });
}

describe('Test 17: a sign-out with anything pending and no choice stops, deletes nothing, and stays signed in', () => {
  test('a ready draft and a queued change the final push cannot send: leftovers with both counts, and the device is byte for byte as before', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth, net, before, draft, saved, user } = await pendingDevice(server);
    const held = structuredClone(auth.held);
    assert.deepEqual(await meng.account.signOut(), { status: 'leftovers', drafts: 1, changes: 1 });
    assert.deepEqual(await dumpIdbStore(factory), before, 'the stopped sign-out changed the device');
    assert.deepEqual(auth.held, held, 'the stopped sign-out touched the secrets');
    net.offline = false;
    await meng.sync();
    assert.deepEqual(vaultIds(server, user).sort(), [saved.id, draft.id].sort(), 'the device did not stay signed in: the draft did not go');
    assert.equal(vaultHidden(server, user, saved.id), true, 'the device did not stay signed in: the change did not go');
    server.close();
  });

  test('an open draft alone stops it, and the lookup then finishes and goes under the account', HANG, async () => {
    const server = inProcessServer();
    const adapter = heldAdapter();
    const { meng, factory, user } = await signedIn(server, { adapter });
    const c = capture('ran');
    const running = collect(meng.lookup(c));
    await adapter.streaming;
    assert.deepEqual(draftsOf(await dumpIdbStore(factory)).map((row) => [row.status, row.owner]), [['open', user]]);
    assert.deepEqual(await meng.account.signOut(), { status: 'leftovers', drafts: 1, changes: 0 });
    assert.deepEqual(sessionOf(await dumpIdbStore(factory))?.leaving, false);
    adapter.release();
    assert.equal((await running).at(-1)?.type, 'settled');
    assert.deepEqual(vaultIds(server, user), [c.id]);
    server.close();
  });

  test('a rejected draft alone stops it', HANG, async () => {
    const server = inProcessServer({ env: { MENG_VAULT_BYTES: '1' } });
    const { meng, factory } = await signedIn(server);
    await lookUp(meng, capture('ran'));
    const before = await dumpIdbStore(factory);
    assert.deepEqual(draftsOf(before).map((row) => row.status), ['rejected'], 'precondition: the full vault rejected the draft');
    assert.deepEqual(await meng.account.signOut(), { status: 'leftovers', drafts: 1, changes: 0 });
    assert.deepEqual(await dumpIdbStore(factory), before);
    server.close();
  });
});

describe('Test 17: keep and discard do what they say', () => {
  test('keep: the account draft becomes a guest draft, local entries stay, and the change queue, the replica, its meta and the session go', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth, before, draft } = await pendingDevice(server);
    assert.deepEqual(await meng.account.signOut({ leftover: 'keep' }), { status: 'signed_out' });
    const after = await dumpIdbStore(factory);
    assert.equal(sessionOf(after), null);
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.status, row.owner]), [[draft.id, 'ready', 'guest']]);
    assert.deepEqual(after.local, before.local, 'keep lost a local-only entry');
    assert.deepEqual([replicaRows(after), after.changes?.length], [0, 0]);
    assert.deepEqual((after.meta ?? []).map(({ key }) => key), ['keysVersion']);
    assert.equal(auth.held.grant, null);
    assert.deepEqual((await meng.history({ cursor: null, limit: 10, hidden: 'include' })).items.map((item) => [item.id, item.at]), [[draft.id, 'device']]);
    server.close();
  });

  test('discard: the account draft and the local entries are deleted with the replica, the queue and the session', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth } = await pendingDevice(server);
    assert.deepEqual(await meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    const after = await dumpIdbStore(factory);
    assert.equal(sessionOf(after), null);
    assert.deepEqual([after.drafts?.length, after.local?.length, after.changes?.length, replicaRows(after)], [0, 0, 0, 0]);
    assert.deepEqual((after.meta ?? []).map(({ key }) => key), ['keysVersion']);
    assert.equal(auth.held.grant, null);
    assert.deepEqual((await meng.history({ cursor: null, limit: 10, hidden: 'include' })).items, []);
    server.close();
  });

  test('with nothing pending and no choice the local-only entries go with the replica, and the final push sends none of them', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, log } = await signedIn(server);
    const c = capture('ran');
    await lookUp(meng, c);
    const before = await dumpIdbStore(factory);
    assert.deepEqual([draftsOf(before).length, before.changes?.length, replicaIds(before)], [0, 0, [c.id]], 'precondition: nothing pending, the lookup is saved');
    assert.ok((before.local?.length ?? 0) > 0, 'precondition: a local-only dictionary entry');
    log.length = 0;
    assert.deepEqual(await meng.account.signOut(), { status: 'signed_out' });
    const after = await dumpIdbStore(factory);
    assert.deepEqual([sessionOf(after), after.local?.length, replicaRows(after)], [null, 0, 0]);
    assert.ok(!log.includes('fetch POST /v1/vault/import'), `the sign-out sent the local entries: ${log.join(', ')}`);
    server.close();
  });
});

describe('Test 17: a lookup started after the sign-out began is the guest\'s', () => {
  test('discard does not delete it, and its usage report stays queued for the guest', HANG, async () => {
    const server = inProcessServer();
    let late: Capture | null = null;
    let meng: Meng | null = null;
    const steps = beforeEnd(async () => {
      late = capture('late');
      await lookUp(meng!, late);
    });
    const one = await pendingDevice(server, { steps });
    meng = one.meng;
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    const after = await dumpIdbStore(one.factory);
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.status, row.owner]), [[late!.id, 'ready', 'guest']]);
    assert.equal(after.usage?.length, 1, 'the guest lookup has no usage report');
    server.close();
  });

  test('when the sign-out stops to ask, it returns to the account with the account drafts, and its usage report is dropped', HANG, async () => {
    const server = inProcessServer();
    let late: Capture | null = null;
    let meng: Meng | null = null;
    let owner: string | undefined;
    const one = await pendingDevice(server, {
      steps: beforeEnd(async () => {
        late = capture('late');
        await lookUp(meng!, late);
        owner = draftsOf(await dumpIdbStore(one.factory)).find((row) => row.draft.capture.id === late!.id)?.owner;
      }),
    });
    meng = one.meng;
    const result = await one.meng.account.signOut();
    assert.equal(owner, 'guest', 'the lookup started after the sign-out began was not the guest\'s');
    assert.equal(result.status, 'leftovers');
    const after = await dumpIdbStore(one.factory);
    assert.deepEqual(sessionOf(after)?.leaving, false);
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.owner]).sort(), [[one.draft.id, one.user], [late!.id, one.user]].sort());
    assert.equal(after.usage?.length, 0, 'the usage report of a draft that returned to the account stayed queued');
    one.net.offline = false;
    await one.meng.sync();
    assert.ok(vaultIds(server, one.user).includes(late!.id), 'the returned draft did not go under the account');
    server.close();
  });

  test('on a woken device, the stop counts the late draft it returns to the account, and discard keeps the late draft with the local entries the guest wrote', HANG, async () => {
    const server = inProcessServer();
    const asleep = await pendingDevice(server);
    asleep.opened()?.close();
    const { net, route } = cuttable();
    net.offline = true;
    const late: Capture[] = [];
    let meng: Meng | null = null;
    const steps = freeRun({
      before: async (label) => {
        if (!label.endsWith(':session.endSignOut')) return;
        const c = capture(late.length === 0 ? 'slept' : 'jumped');
        late.push(c);
        await lookUp(meng!, c);
        if (late.length === 2) await meng!.change([{ kind: 'ignore.rule', scope: 'host', value: 'late.example', subdomains: false, ignored: true }]);
      },
    });
    const woken = signer(server, { factory: asleep.factory, held: asleep.auth.held, steps, route });
    meng = woken.meng;
    assert.deepEqual(await woken.meng.account.signOut(), { status: 'leftovers', drafts: 2, changes: 1 }, 'the stop did not count the draft it returned to the account');
    const stopped = await dumpIdbStore(asleep.factory);
    assert.equal(draftsOf(stopped).filter((row) => row.owner === asleep.user).length, 2);
    assert.deepEqual(await woken.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    const after = await dumpIdbStore(asleep.factory);
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.owner]), [[late[1]!.id, 'guest']]);
    const local = (after.local ?? []).map(({ value }) => value as { entity: { type: string; value: { wordKey?: string; value?: string } } });
    assert.deepEqual(local.map(({ entity }) => [entity.type, entity.value.wordKey ?? entity.value.value]).sort(), [['dictionary', 'jumped'], ['ignore', 'late.example']],
      'discard deleted what the guest wrote during the sign-out, or kept what the account wrote');
    assert.deepEqual(local.map((row) => Object.keys(row).sort()), [['attempts', 'entity', 'key'], ['attempts', 'entity', 'key']], 'a guest entry kept its sign-out mark');
    server.close();
  });
});

describe('Test 17: a lookup of the leaving account whose dictionary entry lands during the sign-out', () => {
  test('discard deletes the entry with its draft, and the next account on the device does not receive it', HANG, async () => {
    const server = inProcessServer();
    const base = fakeDictionary();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let asked = (): void => {};
    const reached = new Promise<void>((resolve) => { asked = resolve; });
    const dictionary: DictionaryPort = {
      lookup: async (word, signal) => {
        if (word === ('slept' as never)) {
          asked();
          await gate;
        }
        return base.lookup(word, signal);
      },
    };
    let landed = (): void => {};
    const entry = new Promise<void>((resolve) => { landed = resolve; });
    const steps = freeRun({
      before: async (label) => {
        if (!label.endsWith(':session.endSignOut')) return;
        release();
        await entry;
      },
    });
    const one = await signedIn(server, { steps, dictionary });
    const c = capture('slept');
    const running = (async () => {
      for await (const event of one.meng.lookup(c)) if (event.type === 'dictionary') landed();
    })();
    await reached;
    let before = await dumpIdbStore(one.factory);
    while (draftsOf(before).length === 0) before = await dumpIdbStore(one.factory);
    assert.deepEqual(draftsOf(before).map((row) => [row.draft.capture.id, row.owner]), [[c.id, one.user]], 'precondition: the lookup is the account\'s');
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    await running;
    const after = await dumpIdbStore(one.factory);
    assert.deepEqual([draftsOf(after), after.local ?? []], [[], []], 'discard kept the account lookup\'s draft or its dictionary entry');
    one.auth.as = 'yvonne';
    assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
    const y = one.auth.held.grant!.user;
    await one.meng.sync();
    const words = server.store.read.changedSince(y, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'dictionary' ? [entity.value.wordKey] : []));
    assert.deepEqual(words, [], 'the leaving account\'s dictionary entry went up to the next account');
    server.close();
  });
});

describe('a sign-out whose last transaction fails', () => {
  test('leaves the device signed in with no leaving mark, and the next sign-out on the same woken device ends', HANG, async () => {
    const server = inProcessServer();
    const asleep = await pendingDevice(server);
    asleep.opened()?.close();
    let failed = false;
    const steps = freeRun({
      before: async (label) => {
        if (failed || !label.endsWith(':session.endSignOut')) return;
        failed = true;
        throw new Error('fault: the transaction aborted');
      },
    });
    const woken = signer(server, { factory: asleep.factory, held: asleep.auth.held, steps });
    await assert.rejects(woken.meng.account.signOut({ leftover: 'discard' }), /fault: the transaction aborted/);
    const session = sessionOf(await dumpIdbStore(asleep.factory));
    assert.deepEqual([session?.user, session?.leaving, session?.grant], [asleep.user, false, asleep.grant]);
    assert.deepEqual(await woken.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    assert.deepEqual([sessionOf(await dumpIdbStore(asleep.factory)), asleep.auth.held.grant], [null, null]);
    server.close();
  });
});

describe('Test 17: the final push and the last step', () => {
  test('the final push sends the ready draft and the queued change under the leaving account, once each, without a pull', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, log, net, user, saved, draft } = await pendingDevice(server);
    net.offline = false;
    log.length = 0;
    assert.deepEqual(await meng.account.signOut(), { status: 'signed_out' });
    assert.deepEqual(log.filter((line) => line.startsWith('fetch')), ['fetch POST /v1/drafts', 'fetch POST /v1/changes', 'fetch POST /oauth/revoke']);
    assert.ok(vaultIds(server, user).includes(draft.id), 'the ready draft did not reach the leaving account');
    assert.equal(vaultHidden(server, user, saved.id), true, 'the queued change did not reach the leaving account');
    assert.equal(sessionOf(await dumpIdbStore(factory)), null);
    server.close();
  });

  test('each is tried once: a failing final push does not retry, and the sign-out still ends with discard', HANG, async () => {
    const server = inProcessServer();
    const { meng, log, user, draft } = await pendingDevice(server);
    log.length = 0;
    assert.deepEqual(await meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    const sent = log.filter((line) => line.startsWith('fetch'));
    assert.deepEqual(sent.filter((line) => line === 'fetch POST /v1/drafts').length, 1);
    assert.deepEqual(sent.filter((line) => line === 'fetch POST /v1/changes').length, 1);
    assert.ok(!sent.includes('fetch GET /v1/sync'));
    assert.ok(!vaultIds(server, user).includes(draft.id));
    server.close();
  });

  test('revoke goes to the origin of the grant though backendUrl moved, then the secret is cleared, and the guest token is deleted last', HANG, async () => {
    const first = inProcessServer({ port: 8811 });
    const second = inProcessServer({ port: 8812 });
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: first.origin };
    const routed = (request: Request): Promise<Response> => (new URL(request.url).origin === second.origin ? second : first).fetch(request);
    let auth: ReturnType<typeof signer>['auth'] | null = null;
    const steps = beforeEnd(async () => {
      await auth!.secrets.write({ guestToken: 'guest-token-from-the-sign-out' });
    });
    const one = await signedIn(first, { prefs: () => prefs, route: (request) => routed(request), steps });
    auth = one.auth;
    prefs = { ...prefs, backendUrl: second.origin };
    await one.meng.switchBackend();
    one.log.length = 0;
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    assert.deepEqual(second.requests, [], `requests reached the second server: ${second.requests.join(', ')}`);
    assert.deepEqual(one.log.slice(-3), ['fetch POST /oauth/revoke', 'clearGrant', 'write guestToken']);
    assert.equal(grantLive(first, one.user, one.grant), false, 'the grant is still live on its server');
    assert.deepEqual([one.auth.held.grant, one.auth.held.guestToken], [null, null]);
    first.close();
    second.close();
  });

  test('a revoke that fails on the network still clears the secret, and the grant stays live on the server', HANG, async () => {
    const server = inProcessServer();
    const one = await signedIn(server, {
      route: async (request, pass) => {
        if (new URL(request.url).pathname === '/oauth/revoke') throw new TypeError('fault: fetch failed');
        return pass();
      },
    });
    one.log.length = 0;
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    assert.ok(one.log.includes('fetch POST /oauth/revoke'), 'no revoke was tried');
    assert.equal(grantLive(server, one.user, one.grant), true, 'the revoke reached the server');
    assert.equal(one.auth.held.grant, null, 'the secret stayed after the revoke failed');
    server.close();
  });

  test('after a wake with no access token held, the secret is exchanged only at the grant origin though backendUrl moved', HANG, async () => {
    const first = inProcessServer({ port: 8813 });
    const second = inProcessServer({ port: 8814 });
    const routed = (request: Request): Promise<Response> => (new URL(request.url).origin === second.origin ? second : first).fetch(request);
    const one = await signedIn(first, { route: (request) => routed(request) });
    const woke = signer(first, { factory: one.factory, held: structuredClone(one.auth.held), prefs: () => ({ ...GUEST_PREFS, backendUrl: second.origin }), route: (request) => routed(request) });
    assert.deepEqual(await woke.meng.account.signOut(), { status: 'signed_out' });
    assert.ok(woke.log.includes('fetch POST /oauth/token'), `no secret exchange at the grant origin: ${woke.log.join(', ')}`);
    assert.deepEqual(second.requests, [], `requests reached the second server: ${second.requests.join(', ')}`);
    assert.equal(grantLive(first, one.user, one.grant), false, 'the grant is still live on its server');
    first.close();
    second.close();
  });

  test('after a wake, a secret exchange that fails on the network still clears the secret', HANG, async () => {
    const server = inProcessServer();
    const net = { down: false };
    const route = async (request: Request, pass: () => Promise<Response>): Promise<Response> => {
      if (net.down && new URL(request.url).pathname === '/oauth/token') throw new TypeError('fault: fetch failed');
      return pass();
    };
    const one = await signedIn(server, { route });
    const woke = signer(server, { factory: one.factory, held: structuredClone(one.auth.held), route });
    net.down = true;
    assert.deepEqual(await woke.meng.account.signOut(), { status: 'signed_out' });
    assert.ok(woke.log.includes('fetch POST /oauth/token'), 'no exchange was tried');
    assert.equal(woke.auth.held.grant, null, 'the secret stayed after the exchange failed');
    server.close();
  });

  test('a device with no session is already signed out, and touches nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, log, factory } = signer(server);
    await lookUp(meng, capture('ran'));
    const before = await dumpIdbStore(factory);
    log.length = 0;
    assert.deepEqual(await meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    assert.deepEqual(await dumpIdbStore(factory), before);
    assert.deepEqual(log, []);
    server.close();
  });
});

function cutAfter(n: number): Steps & { crashed: Promise<string>; labels: string[] } {
  let frozen = false;
  let crash: (label: string) => void = () => {};
  const crashed = new Promise<string>((resolve) => { crash = resolve; });
  const labels: string[] = [];
  const never = new Promise<never>(() => {});
  return {
    crashed, labels,
    async step(op, run) {
      if (frozen) return never;
      const value = await run();
      if (frozen) return never;
      labels.push(op);
      if (labels.length === n) {
        frozen = true;
        crash(op);
        return never;
      }
      return value;
    },
  };
}

describe('Test 17: a sign-out cut at every step', () => {
  async function prepared() {
    const server = inProcessServer();
    const one = await pendingDevice(server);
    one.net.offline = false;
    one.opened()?.close();
    return { server, factory: one.factory, held: one.auth.held, user: one.user, grant: one.grant, saved: one.saved, draft: one.draft };
  }

  test('the replica and the session vanish together, a restart converges, and the user can always sign out again', { timeout: 60_000 }, async () => {
    const whole = await prepared();
    const full = cutAfter(Number.POSITIVE_INFINITY);
    const reference = signer(whole.server, { factory: whole.factory, held: whole.held, steps: full });
    assert.deepEqual(await reference.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    whole.server.close();
    assert.ok(full.labels.length > 8, `too few steps: ${full.labels.join(', ')}`);
    for (let n = 1; n <= full.labels.length; n++) {
      const { server, factory, held, user, grant, saved, draft } = await prepared();
      const steps = cutAfter(n);
      const cut = signer(server, { factory, held, steps });
      void cut.meng.account.signOut({ leftover: 'discard' });
      const at = `${n}:${await steps.crashed}`;
      cut.opened()?.close();
      const dump = await dumpIdbStore(factory);
      const session = sessionOf(dump);
      if (session === null) {
        assert.deepEqual([replicaRows(dump), dump.drafts?.length, dump.changes?.length, dump.local?.length], [0, 0, 0, 0], `${at}: the session went but data stayed`);
        assert.deepEqual((dump.meta ?? []).map(({ key }) => key), ['keysVersion'], `${at}: the replica meta outlived the session`);
      } else {
        assert.ok(replicaIds(dump).includes(saved.id), `${at}: the replica lost a row while the session stayed`);
        const ids = new Set([...replicaIds(dump), ...draftsOf(dump).map((row) => row.draft.capture.id)]);
        assert.ok(ids.has(draft.id), `${at}: the draft is neither on the device nor in the replica`);
      }
      const woken = signer(server, { factory, held, steps: freeRun() });
      await woken.meng.pending();
      const after = sessionOf(await dumpIdbStore(factory));
      if (session === null) {
        assert.equal(held.grant, null, `${at}: the secret outlived the session after a restart`);
      } else {
        assert.deepEqual([after?.user, after?.leaving, after?.expired, after?.grant], [user, false, false, grant], `${at}: the restart did not resume the session`);
        assert.equal(held.grant?.id, grant, `${at}: the restart dropped the secret of a live session`);
        assert.deepEqual(await woken.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' }, `${at}: the user could not sign out again`);
        const ended = await dumpIdbStore(factory);
        assert.deepEqual([sessionOf(ended), replicaRows(ended), held.grant], [null, 0, null], `${at}: the second sign-out did not end`);
      }
      woken.opened()?.close();
      server.close();
    }
  });
});

test('a guest lookup made during sign-out is not sent by the final push, and stays a ready guest draft', { timeout: 10_000 }, async () => {
  const server = inProcessServer();
  const factory = newFactory();
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    sent.push(`${request.method} ${new URL(request.url).pathname}`);
    return server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as: 'xavier' });
  const guestDraft = capture('walked');
  let armed = false;
  const late: { meng: Meng | null; run: ReturnType<typeof collect> | null } = { meng: null, run: null };
  let finished = (): void => {};
  const ready = new Promise<void>((resolve) => { finished = resolve; });
  const steps = freeRun({
    after: (label) => { if (label.endsWith(':drafts.finish')) finished(); },
    before: async (label) => {
      if (!armed || !label.endsWith(':drafts.ready')) return;
      armed = false;
      assert.ok(late.meng !== null, 'the device is not built yet');
      late.run = collect(late.meng.lookup(guestDraft));
      await ready;
    },
  });
  const one = device({
    factory, steps, prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }), key: 'sk-ant-repro',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  const { meng } = one;
  late.meng = meng;
  assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
  const user = auth.held.grant?.user;
  assert.ok(user !== undefined, 'no grant after sign-in');

  armed = true;
  const pushedBefore = sent.filter((line) => line === 'POST /v1/drafts').length;
  assert.deepEqual(await meng.account.signOut(), { status: 'signed_out' });
  assert.equal(armed, false, 'precondition: the final push never read the drafts');

  assert.ok(late.run !== null, 'the guest lookup never started');
  const events = await late.run;
  assert.equal(events.at(-1)?.type, 'settled', `the guest lookup ended with ${JSON.stringify(events.at(-1))}`);
  const after = await dumpIdbStore(factory);
  const drafts = (after.drafts ?? []).map(({ value }) => value as StoredDraft);
  assert.equal((after.session?.[0]?.value as DeviceSession | undefined) ?? null, null);
  assert.deepEqual(drafts.map((row) => [row.draft.capture.id, row.status, row.owner]), [[guestDraft.id, 'ready', 'guest']], 'the guest draft did not stay a ready guest draft');
  assert.equal(sent.filter((line) => line === 'POST /v1/drafts').length, pushedBefore, 'the final push sent a draft');
  assert.deepEqual(vaultIds(server, user), [], 'a guest lookup made during sign-out reached the leaving account');
  server.close();
});

describe('Test 18: a dictionary reply of X\'s lookup that lands after Y signed in', () => {
  for (const leftover of ['discard', 'keep'] as const) for (const offline of [false, true]) test(`${leftover}, drafts push ${offline ? 'cut' : 'open'}: nothing of X's reaches Y's local entries as Y's, and Y's vault gets no X entry`, HANG, async () => {
    const server = inProcessServer();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => {};
    const asked = new Promise<void>((resolve) => { reached = resolve; });
    const base = fakeDictionary();
    let held = false;
    const dictionary: DictionaryPort = {
      lookup: async (word, signal) => {
        if (!held && word === ('slept' as never)) { held = true; reached(); await gate; }
        return base.lookup(word, signal);
      },
    };
    const net = { cut: offline };
    const one = await signedIn(server, { dictionary, route: async (request, pass) => { if (net.cut && new URL(request.url).pathname === '/v1/drafts') throw new TypeError('fault: fetch failed'); return pass(); } });
    const meng = one.meng;
    const c = capture('slept');
    const running = collect(meng.lookup(c));
    await asked;
    let before = await dumpIdbStore(one.factory);
    for (let i = 0; i < 200 && draftsOf(before).length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      before = await dumpIdbStore(one.factory);
    }
    assert.deepEqual(draftsOf(before).map((row) => [row.draft.capture.id, row.owner]), [[c.id, one.user]], 'precondition: X\'s draft is open before the sign-out');
    assert.deepEqual(await meng.account.signOut({ leftover }), { status: 'signed_out' });
    one.auth.as = 'yvonne';
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    const yGrant = one.auth.held.grant;
    assert.ok(yGrant !== null, 'no grant after Y signed in');
    const y = yGrant.user;
    assert.notEqual(y, one.user);
    release();
    await running;
    const after = await dumpIdbStore(one.factory);
    const local = (rowsOf(after, 'local') as { entity: { type: string; value: { wordKey?: string } } }[]).map((row) => [row.entity.type, row.entity.value.wordKey]);
    net.cut = false;
    await meng.sync();
    const yDict = server.store.read.changedSince(y, 0 as never, 10_000).entities.filter((e) => e.type === 'dictionary').map((e) => (e.value as { wordKey: string }).wordKey);
    const yLookups = vaultIds(server, y);
    if (leftover === 'discard') {
      assert.deepEqual(local, [], 'X\'s late entry was written under Y');
      assert.deepEqual(yDict, [], 'X\'s entry reached Y\'s vault');
    } else {
      assert.equal(yDict.includes('slept'), yLookups.includes(c.id), 'the entry and its kept lookup did not travel together');
    }
    server.close();
  });
});
