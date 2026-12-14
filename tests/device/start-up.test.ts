import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DeviceSecrets, DeviceSession, StoredDraft } from '@meng/client/extension';
import type { Capture, GrantId, PageRef, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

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
const draftsOf = (dump: Dump): StoredDraft[] => (dump.drafts ?? []).map(({ value }) => value as StoredDraft);
const sessionOf = (dump: Dump): DeviceSession | null => (dump.session?.[0]?.value as DeviceSession | undefined) ?? null;
const withSession = (dump: Dump, patch: Partial<DeviceSession>): Dump => ({
  ...dump, session: (dump.session ?? []).map(({ key, value }) => ({ key, value: { ...(value as DeviceSession), ...patch } })),
});
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}

function signer(server: TestServer, options: { factory?: IDBFactory; held?: DeviceSecrets; steps?: Steps; as?: string; offline?: () => boolean } = {}) {
  const factory = options.factory ?? newFactory();
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    sent.push(`${request.method} ${pathname}`);
    if (options.offline?.() === true && pathname.startsWith('/v1/')) throw new TypeError('fault: fetch failed');
    return server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as: options.as ?? 'xavier', ...(options.held === undefined ? {} : { held: options.held }) });
  const one = device({
    factory, steps: options.steps ?? freeRun(), prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }), key: 'sk-ant-start-up',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth, sent };
}
async function wake(server: TestServer, asleep: { factory: IDBFactory; held: DeviceSecrets }) {
  const steps = freeRun();
  const woken = signer(server, { factory: asleep.factory, held: asleep.held, steps });
  await woken.meng.pending();
  return { ...woken, labels: steps.labels };
}
const FIRST = ['main:store.open', 'main:session.recover'];

async function signedInDevice(server: TestServer, cut: boolean) {
  let offline = false;
  let late: Capture | null = null;
  let meng: Meng | null = null;
  let stop = (): void => {};
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const steps = freeRun({
    before: async (label) => {
      if (!cut || late !== null || !label.endsWith('session.endSignOut')) return;
      late = capture('late');
      await lookUp(meng!, late);
      stop();
      await new Promise<never>(() => {});
    },
  });
  const one = signer(server, { steps, offline: () => offline });
  meng = one.meng;
  assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
  const user = one.auth.held.grant!.user;
  const saved = capture('ran');
  await lookUp(one.meng, saved);
  offline = true;
  const draft = capture('walked');
  await lookUp(one.meng, draft);
  if (cut) {
    void one.meng.account.signOut();
    await stopped;
  }
  one.opened()?.close();
  return { factory: one.factory, held: one.auth.held, user, grant: one.auth.held.grant!.id, saved, draft, late: late as Capture | null };
}

describe('Test 17, start-up: recover runs first after each wake, and the session on the device decides', () => {
  test('a session without leaving and the secret of that account: recover changes nothing', HANG, async () => {
    const server = inProcessServer();
    const asleep = await signedInDevice(server, false);
    const before = await dumpIdbStore(asleep.factory);
    const held = structuredClone(asleep.held);
    const woken = await wake(server, asleep);
    assert.deepEqual(woken.labels.slice(0, 2), FIRST, 'recover is not the first operation after the store opens');
    assert.deepEqual(await dumpIdbStore(asleep.factory), before);
    assert.deepEqual(asleep.held, held);
    assert.deepEqual(woken.sent, [], 'the wake sent a request');
    server.close();
  });

  test('a session with leaving and the secret of that account: leaving drops, the guest draft of the cut sign-out returns to the account, and the user can sign out again', HANG, async () => {
    const server = inProcessServer();
    const asleep = await signedInDevice(server, true);
    const before = await dumpIdbStore(asleep.factory);
    assert.equal(sessionOf(before)?.leaving, true, 'precondition: the sign-out was cut while leaving');
    assert.deepEqual(draftsOf(before).find((row) => row.draft.capture.id === asleep.late?.id)?.owner, 'guest', 'precondition: the late lookup is the guest\'s');
    assert.equal(before.usage?.length, 1, 'precondition: the guest lookup queued a usage report');
    const held = structuredClone(asleep.held);
    const woken = await wake(server, asleep);
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    const after = await dumpIdbStore(asleep.factory);
    assert.deepEqual(sessionOf(after), { user: asleep.user, origin: server.origin, grant: asleep.grant, leaving: false, expired: false });
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.owner]).sort(), [[asleep.draft.id, asleep.user], [asleep.late!.id, asleep.user]].sort());
    assert.equal(after.usage?.length, 0, 'the usage report of a draft that returned to the account stayed queued');
    assert.deepEqual(after.lookups, before.lookups, 'the replica changed');
    assert.deepEqual(asleep.held, held, 'the secret of the session was touched');
    assert.deepEqual(await woken.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    assert.deepEqual([sessionOf(await dumpIdbStore(asleep.factory)), asleep.held.grant], [null, null]);
    assert.deepEqual((await dumpIdbStore(asleep.factory)).local ?? [], [], 'the entry the guest wrote during the cut sign-out stayed the guest\'s after the wake returned it to the account');
    server.close();
  });

  test('a session under another grant of the same account and origin (a sign-in cut before its secret, over an older secret): the session takes the grant of the secret', HANG, async () => {
    const server = inProcessServer();
    const asleep = await signedInDevice(server, false);
    const store = await openIdbStore(asleep.factory);
    await store.session.expire(asleep.user, asleep.grant);
    assert.ok(await store.session.signIn(asleep.user, server.origin, 'a-grant-whose-secret-was-never-written' as GrantId));
    store.close();
    const before = await dumpIdbStore(asleep.factory);
    assert.equal(sessionOf(before)?.grant, 'a-grant-whose-secret-was-never-written', 'precondition: the session and the secret name different grants');
    const held = structuredClone(asleep.held);
    const woken = await wake(server, asleep);
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    assert.deepEqual(await dumpIdbStore(asleep.factory), withSession(before, { grant: asleep.grant }));
    assert.deepEqual(asleep.held, held, 'the secret of the session was touched');
    const synced = await woken.meng.sync();
    assert.equal(synced.reachable, true);
    assert.equal(sessionOf(await dumpIdbStore(asleep.factory))?.expired, false, 'the adopted secret did not work');
    server.close();
  });

  test('a session with no secret (a sign-in cut between the session and the secret): expired, and nothing else changes', HANG, async () => {
    const server = inProcessServer();
    const steps = freeRun({ crashAfter: 'session.signIn' });
    const asleep = signer(server, { steps });
    await lookUp(asleep.meng, capture('ran'));
    void asleep.meng.account.signIn();
    await steps.crashed;
    asleep.opened()?.close();
    const before = await dumpIdbStore(asleep.factory);
    assert.ok(sessionOf(before) !== null && asleep.auth.held.grant === null, 'precondition: a session and no secret');
    assert.equal(draftsOf(before).length, 1);
    const woken = await wake(server, { factory: asleep.factory, held: asleep.auth.held });
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    assert.deepEqual(await dumpIdbStore(asleep.factory), withSession(before, { expired: true }));
    assert.equal(asleep.auth.held.grant, null);
    server.close();
  });

  test('a cut sign-out with the secret of another account: leaving drops, the guest draft returns, expired, nothing is deleted, and the client clears that secret', HANG, async () => {
    const server = inProcessServer();
    const asleep = await signedInDevice(server, true);
    const other = signer(server, { as: 'yvonne' });
    assert.deepEqual(await other.meng.account.signIn(), { status: 'signed_in' });
    asleep.held.grant = structuredClone(other.auth.held.grant);
    const before = await dumpIdbStore(asleep.factory);
    const woken = await wake(server, asleep);
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    const after = await dumpIdbStore(asleep.factory);
    assert.deepEqual(sessionOf(after), { user: asleep.user, origin: server.origin, grant: asleep.grant, leaving: false, expired: true });
    assert.deepEqual(draftsOf(after).map((row) => [row.draft.capture.id, row.owner]).sort(), [[asleep.draft.id, asleep.user], [asleep.late!.id, asleep.user]].sort());
    for (const name of ['lookups', 'words', 'dictionary', 'ignore', 'changes', 'meta']) assert.deepEqual(after[name], before[name], `${name} changed`);
    const entities = (dump: Dump) => (dump.local ?? []).map(({ key, value }) => [key, (value as { entity: unknown }).entity]);
    assert.deepEqual(entities(after), entities(before), 'local changed');
    assert.equal(asleep.held.grant, null, 'the secret of another account stayed');
    assert.equal(asleep.held.origin, server.origin);
    server.close();
  });

  test('a session and the secret of the same account on another origin: expired, and the client clears that secret', HANG, async () => {
    const server = inProcessServer();
    const asleep = await signedInDevice(server, false);
    asleep.held.origin = 'http://127.0.0.1:9';
    const before = await dumpIdbStore(asleep.factory);
    await wake(server, asleep);
    assert.deepEqual(await dumpIdbStore(asleep.factory), withSession(before, { expired: true }));
    assert.equal(asleep.held.grant, null);
    server.close();
  });

  test('no session and a secret (a sign-out cut after its data step): the client clears the secret, and nothing else changes', HANG, async () => {
    const server = inProcessServer();
    const steps = freeRun({ crashAfter: 'session.endSignOut' });
    const asleep = signer(server, { steps });
    assert.deepEqual(await asleep.meng.account.signIn(), { status: 'signed_in' });
    await lookUp(asleep.meng, capture('ran'));
    void asleep.meng.account.signOut();
    await steps.crashed;
    asleep.opened()?.close();
    const before = await dumpIdbStore(asleep.factory);
    assert.ok(sessionOf(before) === null && asleep.auth.held.grant !== null, 'precondition: no session and a secret');
    const woken = await wake(server, { factory: asleep.factory, held: asleep.auth.held });
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    assert.equal(asleep.auth.held.grant, null, 'the secret outlived the session');
    assert.deepEqual(woken.sent, [], 'the wake revoked or exchanged the leftover secret: flows.md asks only to clear it');
    assert.deepEqual(await dumpIdbStore(asleep.factory), before);
    server.close();
  });

  test('no session and no secret: recover changes nothing', HANG, async () => {
    const server = inProcessServer();
    const asleep = signer(server);
    await lookUp(asleep.meng, capture('ran'));
    asleep.auth.held.guestToken = 'guest-token-of-the-last-run';
    asleep.opened()?.close();
    const before = await dumpIdbStore(asleep.factory);
    assert.equal(draftsOf(before).length, 1, 'precondition: a guest draft');
    const held = structuredClone(asleep.auth.held);
    const woken = await wake(server, { factory: asleep.factory, held: asleep.auth.held });
    assert.deepEqual(woken.labels.slice(0, 2), FIRST);
    assert.deepEqual(await dumpIdbStore(asleep.factory), before);
    assert.deepEqual(asleep.auth.held, held);
    server.close();
  });
});
