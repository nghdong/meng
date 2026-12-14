import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, DeviceSession, StoredDraft } from '@meng/client/extension';
import type { Capture, Entity, Lookup, PageRef, RemoteConfig, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { dumpIdbStore, seedReplica } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type Rows = Record<string, Array<{ key: IDBValidKey; value: unknown }>>;
const draftsOf = (dump: Rows): StoredDraft[] => (dump.drafts ?? []).map(({ value }) => value as StoredDraft);
const sessionOf = (dump: Rows): DeviceSession | null => (dump.session?.[0]?.value as DeviceSession | undefined) ?? null;
const settledOf = (events: Array<ClientLookupEvent | { type: 'thrown'; error: string }>): Extract<ClientLookupEvent, { type: 'settled' }> => {
  const last = events.at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Extract<ClientLookupEvent, { type: 'settled' }>;
};

function signer(server: TestServer, options: {
  factory?: IDBFactory; steps?: Steps; as?: string; prefs?: () => DevicePrefs; adapter?: ProviderAdapter; key?: string | null; through?: typeof fetch;
  config?: { value: RemoteConfig | null };
} = {}) {
  const factory = options.factory ?? newFactory();
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    sent.push(`${request.method} ${request.url}`);
    return (options.through ?? server.fetch)(request);
  };
  const auth = fakeAuthDriver({ fetch, as: options.as ?? 'alice' });
  const made = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin })), key: options.key === undefined ? 'sk-ant-test' : options.key,
    adapter: options.adapter ?? inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => T0,
    ...(options.config === undefined ? {} : { config: options.config }),
  });
  return { ...made, factory, auth, sent };
}
async function lookUpAll(meng: Meng, words: string[]): Promise<Capture[]> {
  const captures = words.map(capture);
  for (const c of captures) settledOf(await collect(meng.lookup(c)));
  return captures;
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

describe('Test 14: sign-in attaches the guest drafts in the session transaction', () => {
  test('case one sets the session, relabels every guest draft and drops the usage queue in one transaction, before any secret is written', HANG, async () => {
    const server = inProcessServer();
    const steps = freeRun({ crashAfter: 'session.signIn' });
    const { meng, factory, auth } = signer(server, { steps });
    await lookUpAll(meng, ['ran', 'walked', 'slept']);
    const before = await dumpIdbStore(factory);
    assert.deepEqual(draftsOf(before).map((row) => row.owner), ['guest', 'guest', 'guest']);
    assert.equal(before.usage?.length, 3, 'three BYOK reports queued as a guest');
    void meng.account.signIn();
    await steps.crashed;
    const after = await dumpIdbStore(factory);
    const session = sessionOf(after);
    assert.ok(session !== null, 'no session after session.signIn');
    assert.deepEqual([session.origin, session.leaving, session.expired, session.grant !== null], [server.origin, false, false, true]);
    assert.deepEqual(draftsOf(after).map((row) => row.owner), [session.user, session.user, session.user], 'a draft kept the guest label');
    assert.equal(after.usage?.length, 0, 'the usage reports survived the sign-in');
    assert.equal(auth.held.grant, null, 'the secret was written before the crash point');
    server.close();
  });

  test('after signIn the sign-in sync pulls once, then pushes the attached drafts, they show in history and pageMarks as saved, onChange fires all, and the secret holds the grant and its origin', HANG, async () => {
    const server = inProcessServer();
    const { meng, auth, sent } = signer(server);
    const [ran] = await lookUpAll(meng, ['ran', 'walked']);
    const notices: Array<string[] | 'all'> = [];
    meng.onChange((notice) => notices.push(notice.pages));
    const sentBefore = sent.length;
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(notices.includes('all'), `onChange did not fire with all: ${JSON.stringify(notices)}`);
    const history = await meng.history({ cursor: null, limit: 10, hidden: 'exclude' });
    assert.equal(history.items.length, 2);
    assert.ok(history.items.every((item) => item.at === 'server'), `a draft was not saved by the sign-in sync: ${JSON.stringify(history.items.map((item) => item.at))}`);
    const marks = await meng.pageMarks(PAGE);
    assert.ok(marks.marks.some((mark) => mark.lookupId === ran.id && mark.meaning !== null && !mark.pending), 'the saved draft has no saved mark');
    const after = sent.slice(sentBefore).map((line) => line.replace(server.origin, ''));
    assert.deepEqual(after.filter((line) => line.includes('/oauth/token') || line.includes('/v1/')), ['POST /oauth/token', 'GET /v1/sync?limit=500', 'POST /v1/drafts', 'POST /v1/vault/import'],
      'the sign-in sync did not pull once, push the drafts, then import the dictionary entries the guest fetched, on the access token of the code exchange');
    assert.equal(auth.held.origin, server.origin);
    assert.equal(auth.held.guestToken, null, 'the guest token stayed beside the grant');
    assert.ok(auth.held.grant !== null && auth.held.grant.secret.startsWith('mgs_'), 'no secret of the grant');
    server.close();
  });

  test('a device holding an old replica and no session clears the replica on sign-in', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory } = signer(server);
    await lookUpAll(meng, ['ran']);
    const old = capture('swam');
    const lookup: Lookup = {
      id: old.id, text: old.text, context: old.context, page: old.page, anchor: old.anchor, capturedAt: old.capturedAt, answer: null, aiError: null, receipt: null,
      reusedFrom: null, committedAt: T0, rev: 7 as Lookup['rev'], hidden: false, mode: 'word', lemma: 'swim' as Extract<Lookup, { mode: 'word' }>['lemma'],
    };
    await seedReplica([{ type: 'lookup', value: lookup } satisfies Entity], factory);
    assert.equal((await dumpIdbStore(factory)).lookups?.length, 1);
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    const after = await dumpIdbStore(factory);
    assert.ok(!(after.lookups ?? []).some((row) => (row.value as { entity: { value: { id: string } } }).entity.value.id === old.id), 'the old replica row survived');
    assert.equal(after.lookups?.length, 1, 'the guest draft is not in the replica after the sign-in sync saved it');
    assert.equal(draftsOf(after).length, 0, 'the saved guest draft stayed on the device');
    server.close();
  });

  test('a guest BYOK lookup that streams across signIn finishes the relabelled draft and sends it under the account, and its usage report is not queued', HANG, async () => {
    const server = inProcessServer();
    const adapter = heldAdapter();
    const { meng, factory } = signer(server, { adapter });
    const c = capture('ran');
    const running = collect(meng.lookup(c));
    await adapter.streaming;
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    adapter.release();
    const settled = settledOf(await running);
    assert.deepEqual([settled.item.id, settled.item.at, settled.error], [c.id, 'device', null]);
    assert.ok(settled.item.answer !== null, 'the lookup settled without its answer');
    const dump = await dumpIdbStore(factory);
    assert.equal(draftsOf(dump).length, 0, 'the finished draft was not sent');
    const saved = await meng.history({ cursor: null, limit: 10, hidden: 'exclude' });
    assert.deepEqual(saved.items.map((item) => [item.id, item.at, item.receipt?.payer]), [[c.id, 'server', 'byok']]);
    assert.equal(dump.usage?.length, 0, 'the report of a lookup that finished under the account was queued');
    server.close();
  });

  test('a guest quota lookup whose request is in flight across signIn finishes the relabelled draft, and the push keeps its guest payer', HANG, async () => {
    const server = inProcessServer();
    let signedIn = (): void => {};
    const done = new Promise<void>((resolve) => { signedIn = resolve; });
    let asking = (): void => {};
    const asked = new Promise<void>((resolve) => { asking = resolve; });
    const through: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === '/v1/lookups') {
        asking();
        await done;
      }
      return server.fetch(request);
    };
    const { meng, factory } = signer(server, { prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), key: null, through });
    const c = capture('ran');
    const running = collect(meng.lookup(c));
    await asked;
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    signedIn();
    const settled = settledOf(await running);
    assert.deepEqual([settled.item.id, settled.error], [c.id, null]);
    assert.equal(settled.item.receipt?.payer, 'anonymous_pool');
    assert.equal(draftsOf(await dumpIdbStore(factory)).length, 0, 'the finished draft was not sent');
    const saved = await meng.history({ cursor: null, limit: 10, hidden: 'exclude' });
    assert.deepEqual(saved.items.map((item) => [item.id, item.at, item.receipt?.payer]), [[c.id, 'server', 'anonymous_pool']]);
    server.close();
  });

  test('a guest lookup discarded after signIn still settles not_found and leaves no draft', HANG, async () => {
    const server = inProcessServer();
    const adapter = heldAdapter();
    const { meng, factory } = signer(server, { adapter });
    const c = capture('ran');
    const running = collect(meng.lookup(c));
    await adapter.streaming;
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    await meng.discard(c.id);
    adapter.release();
    const settled = settledOf(await running);
    assert.equal(settled.error?.code, 'not_found');
    assert.equal(draftsOf(await dumpIdbStore(factory)).length, 0);
    server.close();
  });

  test('a device signed in as one account refuses another: signIn says refused, the new grant is revoked, and the first account is untouched', HANG, async () => {
    const server = inProcessServer();
    const other = signer(server, { as: 'bob' });
    assert.deepEqual(await other.meng.account.signIn(), { status: 'signed_in' });
    const bob = other.auth.held.grant?.user;
    assert.ok(bob !== undefined);
    const { meng, factory, auth } = signer(server, { as: 'alice' });
    await lookUpAll(meng, ['ran']);
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    const before = await dumpIdbStore(factory);
    const held = structuredClone(auth.held);
    auth.as = 'bob';
    assert.deepEqual(await meng.account.signIn(), { status: 'refused' });
    assert.deepEqual(await dumpIdbStore(factory), before, 'the refused sign-in changed the device');
    assert.deepEqual(auth.held, held, 'the refused sign-in changed the secrets');
    const grants = server.store.read.grants(bob);
    assert.equal(grants.length, 2);
    assert.deepEqual(grants.map((grant) => grant.revokedAt !== null).sort(), [false, true], 'the refused grant is still live');
    assert.equal(grants.find((grant) => grant.revokedAt === null)?.id, other.auth.held.grant?.id, 'the other device lost its grant');
    server.close();
  });
});

describe('Test 33, first clause: the code exchange goes to the origin the sign-in started with', () => {
  test('backendUrl moves to a second server while the window is open: no code, secret or token reaches it, and the grant records the first origin', HANG, async () => {
    const first = inProcessServer({ port: 8787 });
    const second = inProcessServer({ port: 8788 });
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: first.origin };
    const routed: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      return (new URL(request.url).origin === second.origin ? second : first).fetch(request);
    };
    const { meng, auth, sent } = signer(first, { prefs: () => prefs, through: routed });
    await lookUpAll(meng, ['ran']);
    auth.whileOpen = async () => {
      prefs = { ...prefs, backendUrl: second.origin };
      await meng.switchBackend();
    };
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    await meng.sync();
    await meng.switchBackend();
    assert.deepEqual(second.requests, [], `requests reached the second server: ${second.requests.join(', ')}`);
    assert.ok(!sent.some((line) => line.includes(second.origin)), `the device sent to the second server: ${sent.join(', ')}`);
    assert.equal(auth.held.origin, first.origin);
    assert.ok(auth.held.grant !== null);
    first.close();
    second.close();
  });
});

describe('sign-in pins the origin it started with and drops what the guest held', () => {
  function twoServers(firstPort: number, secondPort: number) {
    const first = inProcessServer({ port: firstPort });
    const second = inProcessServer({ port: secondPort });
    const routed: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      return (new URL(request.url).origin === second.origin ? second : first).fetch(request);
    };
    return { first, second, routed };
  }

  test('a refused sign-in while backendUrl moves revokes at the first origin and sends nothing to the second', HANG, async () => {
    const { first, second, routed } = twoServers(8797, 8798);
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: first.origin };
    const { meng, auth } = signer(first, { prefs: () => prefs, through: routed });
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    auth.as = 'bob';
    auth.whileOpen = async () => {
      prefs = { ...prefs, backendUrl: second.origin };
      await meng.switchBackend();
    };
    assert.deepEqual(await meng.account.signIn(), { status: 'refused' });
    assert.deepEqual(second.requests, [], `requests reached the second server: ${second.requests.join(', ')}`);
    first.close();
    second.close();
  });

  test('the session records the origin the sign-in started with, not the backendUrl it moved to', HANG, async () => {
    const { first, second, routed } = twoServers(8799, 8800);
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: first.origin };
    const { meng, auth, factory } = signer(first, { prefs: () => prefs, through: routed });
    auth.whileOpen = async () => {
      prefs = { ...prefs, backendUrl: second.origin };
      await meng.switchBackend();
    };
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    assert.equal(sessionOf(await dumpIdbStore(factory))?.origin, first.origin);
    first.close();
    second.close();
  });

  test('a guest token held before sign-in is dropped when the grant is written', HANG, async () => {
    const server = inProcessServer({ port: 8801 });
    const { meng, auth } = signer(server, { prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), key: null });
    settledOf(await collect(meng.lookup(capture('ran'))));
    assert.ok(auth.held.guestToken !== null, 'precondition: a guest token is held');
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    assert.equal(auth.held.guestToken, null, 'the guest token stayed beside the grant');
    server.close();
  });

  test('the RemoteConfig fetched from another origin is dropped at sign-in', HANG, async () => {
    const { first, second, routed } = twoServers(8802, 8803);
    const config: { value: RemoteConfig | null } = { value: { api: { version: 1, features: [] }, server: { version: '0.1.0' } } as unknown as RemoteConfig };
    const { meng, auth } = signer(first, { prefs: () => ({ ...GUEST_PREFS, backendUrl: first.origin }), through: routed, config });
    auth.held.origin = second.origin;
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    assert.equal(auth.held.origin, first.origin);
    assert.equal(config.value, null, 'the RemoteConfig of the second origin survived');
    first.close();
    second.close();
  });
});
