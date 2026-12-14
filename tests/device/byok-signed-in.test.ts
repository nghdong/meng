import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, HistoryItem, Meng } from '@meng/client';
import type { DevicePrefs, StoredDraft } from '@meng/client/extension';
import type { Capture, LedgerEntry, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const KEY = 'sk-ant-signed-in-device-key';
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
const WORDS = ['ran', 'walked', 'slept', 'jumped', 'swam'];
type Event = ClientLookupEvent | { type: 'thrown'; error: string };
const settledOf = (events: Event[]): Extract<ClientLookupEvent, { type: 'settled' }> => {
  const last = events.at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Extract<ClientLookupEvent, { type: 'settled' }>;
};
const draftsOf = async (factory: IDBFactory): Promise<StoredDraft[]> => ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => value as StoredDraft);
const vaultIds = (server: TestServer, user: UserId): LookupId[] => server.store.read.changedSince(user, 0 as never, 1000).entities
  .flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const ledgerOf = (server: TestServer, id: LookupId): LedgerEntry | null => server.store.write((tx) => tx.ledger.entry(id));
const byokRowsToday = (server: TestServer): Array<[string, number]> => server.store.read.usage(new Date().toISOString().slice(0, 10))
  .filter(({ payer }) => payer === 'byok').map(({ model, lookups }) => [model, lookups]);
const historyOf = async (meng: Meng): Promise<HistoryItem[]> => (await meng.history({ cursor: null, limit: 50, hidden: 'exclude' })).items;

type Front = 'live' | 'offline' | { status: number };
function signer(server: TestServer, options: { factory?: IDBFactory; steps?: Steps; prefs?: () => DevicePrefs; auth?: ReturnType<typeof fakeAuthDriver> } = {}) {
  const factory = options.factory ?? newFactory();
  const requests: string[] = [];
  const leaks: string[] = [];
  const vaultAfterPush: number[] = [];
  let front: Front = 'live';
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const where = `${request.method} ${new URL(request.url).pathname}`;
    requests.push(where);
    const parts = [request.url, await request.clone().text(), ...[...request.headers].map(([name, value]) => `${name}: ${value}`)];
    if (parts.some((part) => part.includes(KEY))) leaks.push(where);
    if (where === 'POST /v1/drafts' && front !== 'live') {
      if (front === 'offline') throw new TypeError('fault: fetch failed');
      return new Response('<html><body>no</body></html>', { status: front.status, headers: { 'content-type': 'text/html' } });
    }
    const response = await server.fetch(request);
    if (where === 'POST /v1/drafts') {
      const { grant } = auth.held;
      if (grant !== null) vaultAfterPush.push(vaultIds(server, grant.user).length);
    }
    return response;
  };
  const auth = options.auth ?? fakeAuthDriver({ fetch, as: 'alice' });
  const made = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin, reportUsage: true })), key: KEY,
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => T0,
  });
  return { ...made, factory, auth, requests, leaks, vaultAfterPush, setFront: (next: Front) => { front = next; } };
}
async function signedIn(server: TestServer, options: Parameters<typeof signer>[1] = {}) {
  const made = signer(server, options);
  assert.deepEqual(await made.meng.account.signIn(), { status: 'signed_in' });
  const user = made.auth.held.grant?.user;
  assert.ok(user !== undefined, 'no grant after sign-in');
  return { ...made, user };
}
const lookUp = async (meng: Meng, c: Capture) => settledOf(await collect(meng.lookup(c)));

describe('Flow B: a signed-in BYOK lookup', () => {
  test('the draft goes to Meng right after it finishes and is saved: the vault holds one lookup, the ledger one byok row of zero units, the device no draft', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user, requests } = await signedIn(server);
    const c = capture('ran');
    const settled = await lookUp(meng, c);
    assert.deepEqual([settled.item.id, settled.error], [c.id, null]);
    assert.ok(settled.item.answer !== null, 'the lookup settled without its answer');
    assert.deepEqual(vaultIds(server, user), [c.id]);
    const row = ledgerOf(server, c.id);
    assert.deepEqual([row?.receipt.payer, row?.units, row?.outcome], ['byok', 0, 'completed']);
    assert.deepEqual(byokRowsToday(server), [['claude-haiku-5-5', 1]]);
    assert.equal((await draftsOf(factory)).length, 0, 'the saved draft stayed on the device');
    assert.deepEqual((await historyOf(meng)).map((item) => [item.id, item.at, item.receipt?.payer]), [[c.id, 'server', 'byok']]);
    const marks = await meng.pageMarks(PAGE);
    assert.deepEqual(marks.marks.map((mark) => [mark.lookupId, mark.pending, mark.meaning !== null]), [[c.id, false, true]]);
    assert.equal(requests.filter((line) => line === 'POST /v1/drafts').length, 1);
    assert.ok(!requests.includes('POST /v1/usage'), 'a signed-in BYOK lookup sent a usage report');
    assert.equal((await dumpIdbStore(factory)).usage?.length, 0, 'a signed-in BYOK lookup queued a usage report');
    server.close();
  });

  test('Constraint 4: no request to Meng carries the key in its URL, a header or its body: sign-in, the push, the secret exchange of a new Meng, and the resend after a 401', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    await lookUp(first.meng, capture('ran'));
    first.opened()?.close();
    const second = signer(server, { factory: first.factory, auth: first.auth });
    await lookUp(second.meng, capture('walked'));
    server.rotateKey();
    await lookUp(second.meng, capture('slept'));
    await second.meng.sync();
    const all = [...first.requests, ...second.requests];
    assert.ok(second.requests.filter((line) => line === 'POST /oauth/token').length >= 2, `no secret exchange in ${second.requests.join(', ')}`);
    assert.ok(all.filter((line) => line === 'POST /v1/drafts').length >= 4, `too few pushes in ${all.join(', ')}`);
    assert.deepEqual([...first.leaks, ...second.leaks], []);
    assert.equal(vaultIds(server, first.user).length, 3);
    server.close();
  });

  test('Constraint 15: drafts go only to the origin of the session, never to a backendUrl changed after sign-in, and not at all when the secret names another origin', HANG, async () => {
    const server = inProcessServer();
    const other = inProcessServer({ port: 8788 });
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: server.origin };
    const { meng, factory, user, auth } = await signedIn(server, { prefs: () => prefs });
    prefs = { ...prefs, backendUrl: other.origin };
    const c = capture('ran');
    await lookUp(meng, c);
    assert.deepEqual(vaultIds(server, user), [c.id]);
    assert.deepEqual(other.requests, []);
    auth.held.origin = other.origin;
    const d = capture('walked');
    await lookUp(meng, d);
    await meng.sync();
    assert.deepEqual(other.requests, [], 'a secret recorded for another origin sent the draft there');
    assert.deepEqual((await draftsOf(factory)).map((row) => [row.draft.capture.id, row.status]), [[d.id, 'ready']]);
    server.close();
    other.close();
  });

  test('Constraint 15: a new Meng holding no token exchanges the secret at the origin of the session, not at a backendUrl changed after sign-in, and sends its draft there', HANG, async () => {
    const server = inProcessServer();
    const other = inProcessServer({ port: 8788 });
    const seen: string[] = [];
    let secret = '';
    const both: TestServer = {
      ...server,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { origin, pathname } = new URL(request.url);
        const carries = secret !== '' && (await request.clone().text()).includes(secret);
        seen.push(`${origin} ${request.method} ${pathname}${carries ? ' with the secret' : ''}`);
        return (origin === other.origin ? other : server).fetch(request);
      },
    };
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: server.origin };
    const first = await signedIn(both, { prefs: () => prefs });
    first.opened()?.close();
    secret = first.auth.held.grant?.secret ?? '';
    assert.notEqual(secret, '', 'no secret after sign-in');
    prefs = { ...prefs, backendUrl: other.origin };
    seen.length = 0;
    const fresh = signer(both, { factory: first.factory, auth: first.auth, prefs: () => prefs });
    const c = capture('ran');
    await lookUp(fresh.meng, c);
    await fresh.meng.sync();
    assert.deepEqual(seen, [
      `${server.origin} POST /oauth/token with the secret`, `${server.origin} POST /v1/drafts`, `${server.origin} GET /v1/sync`, `${server.origin} POST /v1/vault/import`,
    ]);
    assert.deepEqual(other.requests, [], 'the changed backendUrl received a request');
    assert.deepEqual(vaultIds(server, first.user), [c.id]);
    server.close();
    other.close();
  });

  for (const [name, mismatch] of [
    ['no grant', (held: ReturnType<typeof fakeAuthDriver>['held']) => { held.grant = null; }],
    ['the grant of another account', (held: ReturnType<typeof fakeAuthDriver>['held']) => { if (held.grant !== null) held.grant = { ...held.grant, user: 'someone-else' as UserId }; }],
  ] as const) {
    test(`Constraint 15: a secret holding ${name} sends no token request and no draft, and the draft stays ready`, HANG, async () => {
      const server = inProcessServer();
      const first = await signedIn(server);
      first.opened()?.close();
      mismatch(first.auth.held);
      const fresh = signer(server, { factory: first.factory, auth: first.auth });
      const c = capture('ran');
      await lookUp(fresh.meng, c);
      assert.deepEqual(await fresh.meng.sync(), { pulled: 0, pushed: 0, reachable: true });
      assert.deepEqual(fresh.requests.filter((line) => line === 'POST /oauth/token' || line === 'POST /v1/drafts'), []);
      assert.deepEqual((await draftsOf(first.factory)).map((row) => [row.draft.capture.id, row.status, row.attempts]), [[c.id, 'ready', 0]]);
      server.close();
    });
  }

  test('Test 13: a signed-in lookup has its open draft on disk before the AI call, and its ready draft on disk when the process dies right after the answer', HANG, async () => {
    const server = inProcessServer();
    const first = await signedIn(server);
    first.opened()?.close();
    let seenAi = false;
    const crashAfter = (target: string): Steps & { crashed: Promise<void> } => {
      let frozen = false;
      let crash = (): void => {};
      const crashed = new Promise<void>((resolve) => { crash = resolve; });
      return {
        crashed,
        async step(op, run) {
          if (frozen) return new Promise<never>(() => {});
          if (op === 'ai.send') seenAi = true;
          const value = await run();
          if (op === target) {
            frozen = true;
            crash();
            return new Promise<never>(() => {});
          }
          return value;
        },
      };
    };
    const opening = crashAfter('drafts.open');
    const a = signer(server, { factory: first.factory, auth: first.auth, steps: opening });
    const c = capture('ran');
    void collect(a.meng.lookup(c));
    await opening.crashed;
    a.opened()?.close();
    assert.equal(seenAi, false, 'the AI was called before the open draft was on disk');
    assert.deepEqual((await draftsOf(first.factory)).map((row) => [row.draft.capture.id, row.owner, row.status]), [[c.id, first.user, 'open']]);
    const finishing = crashAfter('drafts.finish');
    const b = signer(server, { factory: first.factory, auth: first.auth, steps: finishing });
    const d = capture('walked');
    void collect(b.meng.lookup(d));
    await finishing.crashed;
    b.opened()?.close();
    const row = (await draftsOf(first.factory)).find((one) => one.draft.capture.id === d.id);
    assert.deepEqual([row?.owner, row?.status, row?.draft.result.kind], [first.user, 'ready', 'explained']);
    assert.deepEqual(vaultIds(server, first.user), [], 'a draft reached the vault before the crash point');
    server.close();
  });

  test('a lookup started as a guest whose draft opened after sign-in settles under the account, and a discarded one still settles not_found', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user } = await signedIn(server);
    const c = capture('ran');
    const kept = await lookUp(meng, c);
    assert.equal(kept.error, null);
    assert.deepEqual(vaultIds(server, user), [c.id]);
    const d = capture('walked');
    const events = meng.lookup(d);
    await meng.discard(d.id);
    assert.equal(settledOf(await collect(events)).error?.code, 'not_found');
    assert.deepEqual(vaultIds(server, user), [c.id], 'the discarded lookup reached the vault');
    assert.equal((await draftsOf(factory)).length, 0);
    server.close();
  });
});

describe('Pushing drafts (api.md, "Verdicts for what the device sends")', () => {
  test('a send that fails on the network keeps the draft and its mark, adds no strike, and the next sync saves it', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user, setFront } = await signedIn(server);
    setFront('offline');
    const c = capture('ran');
    await lookUp(meng, c);
    assert.deepEqual((await draftsOf(factory)).map((row) => [row.status, row.attempts]), [['ready', 0]]);
    const marks = await meng.pageMarks(PAGE);
    assert.deepEqual(marks.marks.map((mark) => [mark.lookupId, mark.pending, mark.meaning !== null]), [[c.id, true, true]]);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: false });
    assert.equal((await draftsOf(factory))[0]?.attempts, 0, 'a network failure counted as a strike');
    setFront('live');
    assert.deepEqual(await meng.sync(), { pulled: 1, pushed: 1, reachable: true });
    assert.deepEqual(vaultIds(server, user), [c.id]);
    assert.equal((await draftsOf(factory)).length, 0);
    server.close();
  });

  test('five failed sends of 500 park the draft as rejected; 401, 426, 429, 503 and the send right after the lookup add no strike', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, setFront } = await signedIn(server);
    setFront({ status: 500 });
    const c = capture('ran');
    await lookUp(meng, c);
    const state = async (): Promise<[string, number, string | null] | null> => {
      const row = (await draftsOf(factory))[0];
      return row === undefined ? null : [row.status, row.attempts, row.error];
    };
    assert.deepEqual(await state(), ['ready', 0, null], 'the send right after the lookup counted');
    for (let n = 1; n <= 4; n++) {
      await meng.sync();
      assert.deepEqual(await state(), ['ready', n, null]);
    }
    for (const status of [401, 426, 429, 429, 429, 503]) {
      setFront({ status });
      await meng.sync();
      assert.deepEqual(await state(), ['ready', 4, null], `${status} counted as a strike`);
    }
    setFront({ status: 500 });
    await meng.sync();
    assert.deepEqual(await state(), ['rejected', 5, 'internal']);
    setFront('live');
    await meng.sync();
    assert.deepEqual(await state(), ['rejected', 5, 'internal'], 'a parked draft was sent again');
    server.close();
  });

  test('a batch that fails with 500 is sent again one draft at a time, each taking one strike; one that fails on the network or with 429 is not', HANG, async () => {
    const server = inProcessServer();
    const made = signer(server);
    for (const word of WORDS.slice(0, 3)) await lookUp(made.meng, capture(word));
    made.setFront('offline');
    assert.deepEqual(await made.meng.account.signIn(), { status: 'signed_in' });
    const pushes = (): number => made.requests.filter((line) => line === 'POST /v1/drafts').length;
    assert.equal(pushes(), 1, 'a batch lost on the network was sent again one by one');
    made.setFront({ status: 429 });
    await made.meng.sync();
    assert.equal(pushes(), 2, 'a batch refused with 429 was sent again one by one');
    assert.deepEqual((await draftsOf(made.factory)).map((row) => row.attempts), [0, 0, 0]);
    made.setFront({ status: 500 });
    await made.meng.sync();
    assert.equal(pushes(), 6, 'the failed batch was not sent again as three single drafts');
    assert.deepEqual((await draftsOf(made.factory)).map((row) => [row.status, row.attempts]), [['ready', 1], ['ready', 1], ['ready', 1]]);
    server.close();
  });

  test('resend puts a parked draft back to ready with no strikes, and the push it starts saves it', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user, setFront, requests } = await signedIn(server);
    setFront({ status: 500 });
    const c = capture('ran');
    await lookUp(meng, c);
    for (let n = 0; n < 5; n++) await meng.sync();
    assert.equal((await draftsOf(factory))[0]?.status, 'rejected');
    setFront('live');
    const before = requests.length;
    await meng.resend(c.id);
    assert.ok(requests.slice(before).includes('POST /v1/drafts'), 'resend did not push');
    assert.deepEqual(vaultIds(server, user), [c.id]);
    assert.equal((await draftsOf(factory)).length, 0);
    server.close();
  });

  test('pushes run one at a time: a lookup that finishes while a sync push waits starts no POST /v1/drafts until that one answers, and each draft is sent once', HANG, async () => {
    const server = inProcessServer();
    const order: string[] = [];
    const bodies: string[] = [];
    let hold: Promise<void> | null = null;
    let arrived = (): void => {};
    let finished = (): void => {};
    const gated: TestServer = {
      ...server,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname !== '/v1/drafts') return server.fetch(request);
        const n = bodies.push(await request.clone().text());
        order.push(`start ${n}`);
        arrived();
        if (hold !== null) await hold;
        const response = await server.fetch(request);
        order.push(`end ${n}`);
        return response;
      },
    };
    const steps = freeRun({ after: (label) => { if (label.endsWith(':drafts.finish')) finished(); } });
    const { meng, user, setFront } = await signedIn(gated, { steps });
    setFront('offline');
    const c = capture('ran');
    await lookUp(meng, c);
    setFront('live');
    let release = (): void => {};
    hold = new Promise((resolve) => { release = resolve; });
    const first = new Promise<void>((resolve) => { arrived = resolve; });
    const syncing = meng.sync();
    await first;
    const second = new Promise<void>((resolve) => { arrived = resolve; });
    const done = new Promise<void>((resolve) => { finished = resolve; });
    const d = capture('walked');
    const looking = lookUp(meng, d);
    await done;
    await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 100))]);
    release();
    hold = null;
    await Promise.all([syncing, looking]);
    assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2'], 'a push started before the one in flight answered');
    assert.deepEqual([c.id, d.id].map((id) => bodies.filter((body) => body.includes(id)).length), [1, 1], 'a draft was sent twice');
    assert.deepEqual(vaultIds(server, user).sort(), [c.id, d.id].sort());
    server.close();
  });

  test('a draft whose id has a reserved ledger row gets in_progress and stays ready with no strike', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, user } = await signedIn(server);
    const c = capture('ran');
    const quota = server.store.write((tx) => tx.accounts.account(user))?.quota;
    assert.ok(quota !== undefined);
    server.store.write((tx) => tx.ledger.insert({
      lookupId: c.id, at: Date.now() as Timestamp, day: new Date().toISOString().slice(0, 10), principal: { kind: 'user', quota },
      receipt: { payer: 'personal_quota', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: null },
      contract: 'word@1' as LedgerEntry['contract'], outcome: 'reserved', units: 1,
    }));
    await lookUp(meng, c);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual((await draftsOf(factory)).map((row) => [row.draft.capture.id, row.status, row.attempts]), [[c.id, 'ready', 0]]);
    assert.deepEqual(vaultIds(server, user), []);
    server.close();
  });

  test('an empty draft for a place the vault already answered is replayed: the device drops it and shows the answered lookup', HANG, async () => {
    const server = inProcessServer();
    const a = await signedIn(server);
    const answered = capture('ran');
    await lookUp(a.meng, answered);
    const b = await signedIn(server, { prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin, aiForWords: false }) });
    const empty = { ...answered, id: newLookupId((T0 + made++) as Timestamp) };
    await lookUp(b.meng, empty);
    assert.equal((await draftsOf(b.factory)).length, 0, 'the replayed draft stayed');
    assert.deepEqual(vaultIds(server, a.user), [answered.id]);
    const marks = await b.meng.pageMarks(PAGE);
    assert.deepEqual(marks.marks.map((mark) => [mark.lookupId, mark.pending, mark.meaning !== null]), [[answered.id, false, true]]);
    server.close();
  });

  test('a full vault rejects the draft with vault_full: it stays on the device as rejected and its mark still shows', HANG, async () => {
    const server = inProcessServer({ env: { MENG_VAULT_BYTES: '1' } });
    const { meng, factory, user } = await signedIn(server);
    const c = capture('ran');
    await lookUp(meng, c);
    assert.deepEqual((await draftsOf(factory)).map((row) => [row.status, row.error, row.attempts]), [['rejected', 'vault_full', 0]]);
    assert.deepEqual(vaultIds(server, user), []);
    assert.deepEqual((await meng.pageMarks(PAGE)).marks.map((mark) => [mark.lookupId, mark.pending]), [[c.id, true]]);
    server.close();
  });

  test('120 drafts attached at sign-in reach the server in three batches of at most 50, in id order', HANG, async () => {
    const server = inProcessServer({ limits: false });
    const made = signer(server);
    const captures = Array.from({ length: 120 }, (_, n) => capture(`word${n}`));
    for (const c of captures) await lookUp(made.meng, c);
    assert.deepEqual(await made.meng.account.signIn(), { status: 'signed_in' });
    assert.deepEqual(made.vaultAfterPush, [50, 100, 120]);
    const user = made.auth.held.grant?.user;
    assert.ok(user !== undefined);
    const saved = server.store.read.changedSince(user, 0 as never, 1000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));
    const byRev = [...saved].sort((x, y) => x.rev - y.rev).map((lookup) => lookup.id);
    assert.deepEqual(byRev, captures.map((c) => c.id), 'the drafts were not saved in id order');
    assert.equal((await draftsOf(made.factory)).length, 0);
    server.close();
  });
});

describe('Test 14: attached guest drafts reach the server exactly once, whatever step the device crashes at', () => {
  function crashAt(at: (op: string, subject: string | undefined) => boolean): Steps & { crashed: Promise<void> } {
    let frozen = false;
    let crash = (): void => {};
    const crashed = new Promise<void>((resolve) => { crash = resolve; });
    const never = new Promise<never>(() => {});
    return {
      crashed,
      async step(op, run, detail) {
        if (frozen) return never;
        const value = await run();
        if (frozen) return never;
        if (at(op, detail?.subject)) {
          frozen = true;
          crash();
          return never;
        }
        return value;
      },
    };
  }
  const afterPush = (): ((op: string, subject: string | undefined) => boolean) => {
    let sent = false;
    return (op, subject) => {
      if (op === 'fetch' && subject === '/v1/drafts') sent = true;
      return sent && op === 'fetch.read';
    };
  };
  const points: Array<[string, () => (op: string, subject: string | undefined) => boolean]> = [
    ['drafts.ready', () => (op) => op === 'drafts.ready'],
    ['the POST /v1/drafts request', () => (op, subject) => op === 'fetch' && subject === '/v1/drafts'],
    ['reading its body', afterPush],
    ['drafts.settle', () => (op) => op === 'drafts.settle'],
  ];
  for (const [name, at] of points) {
    test(`crash after ${name}: the next Meng on the same device sends what is left, and the vault holds each of the five drafts once`, HANG, async () => {
      const server = inProcessServer();
      const factory = newFactory();
      const guest = signer(server, { factory });
      const captures = WORDS.map(capture);
      for (const c of captures) await lookUp(guest.meng, c);
      guest.opened()?.close();
      const steps = crashAt(at());
      const crashing = signer(server, { factory, steps, auth: guest.auth });
      void crashing.meng.account.signIn();
      await steps.crashed;
      crashing.opened()?.close();
      const again = signer(server, { factory, auth: guest.auth });
      await again.meng.sync();
      const session = (await dumpIdbStore(factory)).session?.[0]?.value as { user: UserId } | undefined;
      assert.ok(session !== undefined && guest.auth.held.grant !== null, 'no session or secret after the crash');
      const ids = vaultIds(server, session.user);
      assert.deepEqual([...ids].sort(), captures.map((c) => c.id).sort());
      assert.equal(new Set(ids).size, ids.length);
      assert.equal((await draftsOf(factory)).length, 0, 'a draft stayed after recovery');
      server.close();
    });
  }
});
