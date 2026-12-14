import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, DeviceSecrets, DeviceSession, QueuedChange, StoredDraft } from '@meng/client/extension';
import type { Capture, GrantId, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.now() as Timestamp;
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
const vaultLive = (server: TestServer, user: UserId): LookupId[] =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const vaultHidden = (server: TestServer, user: UserId, id: LookupId): boolean | undefined =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' && entity.value.id === id ? [entity.value.hidden] : []))[0];
const grantLive = (server: TestServer, user: UserId, grant: string): boolean => server.store.read.grants(user).find((row) => row.id === grant)?.revokedAt === null;
const revoke = (server: TestServer, grant: GrantId): void => server.store.write((tx) => tx.accounts.revokeGrant(grant, Date.now() as Timestamp));
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}

function signer(server: TestServer, options: {
  factory?: IDBFactory; held?: DeviceSecrets; as?: string; prefs?: () => DevicePrefs; net?: { offline: boolean };
  hold?: (request: Request) => Promise<void> | null; steps?: Steps; spent?: boolean;
} = {}) {
  const factory = options.factory ?? newFactory();
  const log: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (options.net?.offline === true && pathname.startsWith('/v1/')) throw new TypeError('fault: fetch failed');
    log.push(`${request.method} ${pathname}`);
    await options.hold?.(request);
    const response = await server.fetch(request);
    if (options.spent !== true || pathname !== '/oauth/token' || !response.ok) return response;
    return Response.json({ ...await response.json() as object, expires_in: 0 }, { status: response.status });
  };
  const auth = fakeAuthDriver({ fetch, as: options.as ?? 'xavier', ...(options.held === undefined ? {} : { held: options.held }) });
  const one = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin })), key: 'sk-ant-expired',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth, log };
}

async function expiredDevice(server: TestServer) {
  const net = { offline: false };
  const first = signer(server, { net });
  assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = first.auth.held;
  assert.ok(grant !== null);
  const saved = capture('ran');
  await lookUp(first.meng, saved);
  await first.meng.sync();
  net.offline = true;
  const draft = capture('walked');
  await lookUp(first.meng, draft);
  await first.meng.change([{ kind: 'lookup.hidden', lookupId: saved.id, hidden: true }]);
  net.offline = false;
  first.opened()?.close();
  revoke(server, grant.id);
  const before = await dumpIdbStore(first.factory);
  assert.equal(draftsOf(before).length, 1, 'precondition: one ready draft');
  assert.equal(queuedOf(before).length, 1, 'precondition: one queued change');
  const woken = signer(server, { factory: first.factory, held: first.auth.held });
  const result = await woken.meng.sync();
  return { ...woken, user: grant.user, grant: grant.id, saved, draft, before, result };
}

describe('Test 28: the server answers session_expired', () => {
  test('the wake marks the session expired, clears the secret, stops the round after the exchange, and changes no other row', HANG, async () => {
    const server = inProcessServer();
    const { factory, auth, log, before, result } = await expiredDevice(server);
    assert.deepEqual(log, ['POST /oauth/token'], 'the round went on after session_expired');
    assert.equal(result.pushed, 0);
    assert.equal(auth.held.grant, null, 'the refused secret stayed');
    const after = await dumpIdbStore(factory);
    assert.equal(sessionOf(after)?.expired, true);
    assert.deepEqual({ ...after, session: [] }, { ...before, session: [] }, 'Law 3: a row other than the session changed');
    assert.deepEqual({ ...sessionOf(after), expired: false }, sessionOf(before));
    server.close();
  });

  test('marks still show, history still lists every row, and pending reports expired with the draft and the change waiting', HANG, async () => {
    const server = inProcessServer();
    const { meng, saved, draft } = await expiredDevice(server);
    const marks = await meng.pageMarks(PAGE);
    assert.equal(marks.marks.length, 2, 'an expired session lost a mark');
    const listed = await meng.history({ cursor: null, limit: 10, hidden: 'include' });
    assert.deepEqual(new Set(listed.items.map((item) => item.id)), new Set([saved.id, draft.id]));
    const pending = await meng.pending();
    assert.deepEqual([pending.session, pending.drafts.ready, pending.changes.queued], ['expired', 1, 1]);
    server.close();
  });

  test('a BYOK lookup still runs and settles as a draft that waits; the sync after it sends nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, log } = await expiredDevice(server);
    const fresh = capture('slept');
    const settled = await lookUp(meng, fresh);
    assert.equal(settled.item.at, 'device');
    assert.ok(settled.item.answer !== null, 'the BYOK lookup did not answer');
    await meng.sync();
    assert.deepEqual(log, ['POST /oauth/token'], 'an expired session sent a request');
    assert.ok(draftsOf(await dumpIdbStore(factory)).some((row) => row.draft.capture.id === fresh.id && row.status === 'ready'));
    server.close();
  });

  test('a quota lookup fails with session_expired and sends no request, and its draft stays', HANG, async () => {
    const server = inProcessServer();
    const { factory, held } = await (async () => {
      const one = await expiredDevice(server);
      one.opened()?.close();
      return { factory: one.factory, held: one.auth.held };
    })();
    const quota = signer(server, { factory, held, prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }) });
    const calls = server.providerCalls();
    const settled = await lookUp(quota.meng, capture('swam'));
    assert.deepEqual([settled.item.at, settled.error?.code], ['device', 'session_expired']);
    assert.deepEqual(quota.log, [], 'the quota lookup reached the server');
    assert.equal(server.providerCalls(), calls);
    assert.equal(draftsOf(await dumpIdbStore(factory)).length, 2);
    server.close();
  });

  test('the same account signs in again: expired drops, the replica stays, and the waiting draft and change go out at the next sync', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth, user, grant, saved, draft } = await expiredDevice(server);
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    const session = sessionOf(await dumpIdbStore(factory));
    assert.equal(session?.expired, false);
    assert.notEqual(session?.grant, grant);
    assert.equal(auth.held.grant?.id, session?.grant);
    await meng.sync();
    assert.ok(vaultLive(server, user).includes(draft.id), 'the waiting draft did not go out');
    assert.equal(vaultHidden(server, user, saved.id), true, 'the waiting change did not go out');
    const after = await dumpIdbStore(factory);
    assert.deepEqual([draftsOf(after).length, queuedOf(after).length], [0, 0]);
    server.close();
  });

  test('another account is refused while the expired account holds the device, and gets in once that account signs out', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth, user } = await expiredDevice(server);
    const before = await dumpIdbStore(factory);
    auth.as = 'yvonne';
    assert.deepEqual(await meng.account.signIn(), { status: 'refused' });
    assert.deepEqual(await dumpIdbStore(factory), before, 'a refused sign-in changed the device');
    assert.equal(auth.held.grant, null, 'the refused account left its secret');
    assert.deepEqual(await meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    const session = sessionOf(await dumpIdbStore(factory));
    assert.ok(session !== null && session.user !== user && !session.expired);
    server.close();
  });

  test('sign-out on an expired session with a waiting draft stops to ask keep or discard, and sends nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, log } = await expiredDevice(server);
    const before = await dumpIdbStore(factory);
    assert.deepEqual(await meng.account.signOut(), { status: 'leftovers', drafts: 1, changes: 1 });
    assert.deepEqual(log, ['POST /oauth/token'], 'the final push of an expired session sent a request');
    assert.deepEqual(await dumpIdbStore(factory), before, 'a sign-out that stopped changed the device');
    server.close();
  });

  test('a wake with a session and no secret marks it expired and deletes nothing', HANG, async () => {
    const server = inProcessServer();
    const first = signer(server);
    assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
    await lookUp(first.meng, capture('ran'));
    first.opened()?.close();
    first.auth.held.grant = null;
    const before = await dumpIdbStore(first.factory);
    const woken = signer(server, { factory: first.factory, held: first.auth.held });
    await woken.meng.pageMarks(PAGE);
    const after = await dumpIdbStore(first.factory);
    assert.equal(sessionOf(after)?.expired, true);
    assert.deepEqual({ ...after, session: [] }, { ...before, session: [] });
    assert.deepEqual(woken.log, []);
    server.close();
  });
});

describe('Test 33: a late session_expired for an old grant', () => {
  test('after the same account signed in again, it neither marks the session nor clears the new secret, and the new grant stays live', HANG, async () => {
    const server = inProcessServer();
    const first = signer(server);
    assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
    const old = first.auth.held.grant;
    assert.ok(old !== null);
    first.opened()?.close();
    revoke(server, old.id);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => {};
    const holding = new Promise<void>((resolve) => { reached = resolve; });
    let held = false;
    const late = signer(server, {
      factory: first.factory, held: first.auth.held,
      hold: (request) => {
        if (held || new URL(request.url).pathname !== '/oauth/token') return null;
        held = true;
        reached();
        return gate;
      },
    });
    const round = late.meng.sync();
    await holding;
    const other = signer(server, { factory: first.factory, held: first.auth.held });
    await other.meng.sync();
    assert.equal(sessionOf(await dumpIdbStore(first.factory))?.expired, true, 'precondition: the second wake saw session_expired');
    assert.deepEqual(await other.meng.account.signIn(), { status: 'signed_in' });
    const fresh = first.auth.held.grant;
    assert.ok(fresh !== null && fresh.id !== old.id);
    release();
    await round;
    const session = sessionOf(await dumpIdbStore(first.factory));
    assert.deepEqual([session?.expired, session?.grant], [false, fresh.id], 'the late answer marked the new session');
    assert.equal(first.auth.held.grant?.id, fresh.id, 'the late answer cleared the new secret');
    assert.ok(grantLive(server, fresh.user, fresh.id));
    other.opened()?.close();
    late.opened()?.close();
    server.close();
  });

  test('the round whose own exchange gets the late session_expired stops there, and sends nothing under the new grant', HANG, async () => {
    const server = inProcessServer();
    const first = signer(server);
    assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
    const old = first.auth.held.grant;
    assert.ok(old !== null);
    first.opened()?.close();
    revoke(server, old.id);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => {};
    const holding = new Promise<void>((resolve) => { reached = resolve; });
    let held = false;
    const late = signer(server, {
      factory: first.factory, held: first.auth.held,
      hold: (request) => {
        if (held || new URL(request.url).pathname !== '/oauth/token') return null;
        held = true;
        reached();
        return gate;
      },
    });
    const round = late.meng.sync();
    await holding;
    const net = { offline: false };
    const other = signer(server, { factory: first.factory, held: first.auth.held, net });
    await other.meng.sync();
    assert.deepEqual(await other.meng.account.signIn(), { status: 'signed_in' });
    net.offline = true;
    const waiting = capture('slept');
    await lookUp(other.meng, waiting);
    assert.equal(draftsOf(await dumpIdbStore(first.factory)).length, 1, 'precondition: a ready draft waits under the new grant');
    release();
    assert.deepEqual(await round, { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual(late.log, ['POST /oauth/token'], 'the round went on after session_expired');
    assert.ok(!vaultLive(server, old.user).includes(waiting.id));
    other.opened()?.close();
    late.opened()?.close();
    server.close();
  });

  test('a late session_expired on the exchange of the return to a restored server stops the round there: nothing is imported or pushed under the new grant', HANG, async () => {
    const server = inProcessServer();
    const first = signer(server);
    assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
    const old = first.auth.held.grant;
    assert.ok(old !== null);
    const backup = server.snapshot();
    const lost = capture('ran');
    await lookUp(first.meng, lost);
    await first.meng.sync();
    assert.ok(vaultLive(server, old.user).includes(lost.id), 'precondition: the lookup was saved');
    first.opened()?.close();
    server.restore(backup);
    let returning = false;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = (): void => {};
    const holding = new Promise<void>((resolve) => { reached = resolve; });
    let held = false;
    const late = signer(server, {
      factory: first.factory, held: first.auth.held, spent: true,
      steps: freeRun({ after: (label) => { if (label.endsWith(':replica.unconfirmed')) returning = true; } }),
      hold: (request) => {
        if (held || !returning || new URL(request.url).pathname !== '/oauth/token') return null;
        held = true;
        reached();
        return gate;
      },
    });
    const round = late.meng.sync();
    await holding;
    const mark = late.log.length;
    revoke(server, old.id);
    const net = { offline: false };
    const other = signer(server, { factory: first.factory, held: first.auth.held, net });
    await other.meng.sync();
    assert.deepEqual(await other.meng.account.signIn(), { status: 'signed_in' });
    net.offline = true;
    const waiting = capture('slept');
    await lookUp(other.meng, waiting);
    assert.equal(draftsOf(await dumpIdbStore(first.factory)).length, 1, 'precondition: a ready draft waits under the new grant');
    release();
    await round;
    assert.deepEqual(late.log.slice(mark - 1), ['POST /oauth/token'], 'the round went on after the return step met session_expired');
    assert.ok(!vaultLive(server, old.user).includes(waiting.id), 'the round pushed the waiting draft under the new grant');
    other.opened()?.close();
    late.opened()?.close();
    server.close();
  });
});

test('a quota lookup whose own exchange gets session_expired finishes with that error under the account, and after the same account signs in again it is saved with no answer', HANG, async () => {
  const server = inProcessServer();
  const first = signer(server);
  assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = first.auth.held;
  assert.ok(grant !== null);
  first.opened()?.close();
  revoke(server, grant.id);
  const woken = signer(server, { factory: first.factory, held: first.auth.held, prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }) });
  const calls = server.providerCalls();
  const c = capture('swam');
  const settled = await lookUp(woken.meng, c);
  assert.deepEqual([settled.item.at, settled.item.answer, settled.item.aiError, settled.error?.code], ['device', null, 'session_expired', 'session_expired']);
  assert.deepEqual(woken.log, ['POST /oauth/token'], 'the lookup went past the refused exchange');
  assert.equal(server.providerCalls(), calls);
  const dump = await dumpIdbStore(first.factory);
  assert.deepEqual([sessionOf(dump)?.expired, first.auth.held.grant], [true, null]);
  assert.deepEqual(draftsOf(dump).map((row) => [row.draft.capture.id, row.owner, row.status]), [[c.id, grant.user, 'ready']]);
  assert.deepEqual(await woken.meng.account.signIn(), { status: 'signed_in' });
  const [item] = (await woken.meng.history({ cursor: null, limit: 10, hidden: 'include' })).items;
  assert.deepEqual([item?.id, item?.at, item?.answer, item?.aiError], [c.id, 'server', null, 'session_expired']);
  assert.ok(vaultLive(server, grant.user).includes(c.id));
  server.close();
});

test('an expired session that still holds its secret (a cut between expire and clearGrant) makes no request on sync', HANG, async () => {
  const server = inProcessServer();
  const net = { offline: false };
  const first = signer(server, { net });
  assert.deepEqual(await first.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = first.auth.held;
  assert.ok(grant !== null);
  await lookUp(first.meng, capture('ran'));
  await first.meng.sync();
  net.offline = true;
  await lookUp(first.meng, capture('walked'));
  net.offline = false;
  first.opened()?.close();
  const store = await openIdbStore(first.factory);
  await store.session.expire(grant.user, grant.id);
  store.close();
  const before = await dumpIdbStore(first.factory);
  assert.equal(sessionOf(before)?.expired, true, 'precondition: the session is expired');
  assert.equal(draftsOf(before).filter((row) => row.status === 'ready').length, 1, 'precondition: one ready draft');
  const woken = signer(server, { factory: first.factory, held: first.auth.held });
  await woken.meng.sync();
  assert.deepEqual(woken.log, [], 'sync on an expired session reached the server');
  assert.equal(vaultLive(server, grant.user).length, 1, 'the waiting draft went up from an expired session');
  server.close();
});
