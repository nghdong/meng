import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DeviceSession, DictionaryPort, StoredDraft } from '@meng/client/extension';
import type { Capture, LookupId, PageRef, Timestamp, UserId } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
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
const replicaIds = (dump: Dump): string[] => (dump.lookups ?? []).map(({ key }) => String(key));
const vaultIds = (server: TestServer, user: UserId): LookupId[] =>
  server.store.read.changedSince(user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const liveGrants = (server: TestServer, user: UserId): string[] => server.store.read.grants(user).filter((row) => row.revokedAt === null).map((row) => row.id);
type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture): Promise<Settled> {
  const last = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Settled;
}
const until = async (ready: () => boolean): Promise<void> => {
  while (!ready()) await new Promise((resolve) => setTimeout(resolve, 2));
};

function signer(server: TestServer, options: { steps?: Steps; route?: (request: Request, pass: () => Promise<Response>) => Promise<Response>; dictionary?: DictionaryPort } = {}) {
  const factory = newFactory();
  const sent: string[] = [];
  const owners = new Map<string, UserId>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const bearer = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
    sent.push(`${request.method} ${pathname} as ${bearer === null ? 'none' : owners.get(bearer) ?? 'unknown'}`);
    const pass = (): Promise<Response> => server.fetch(request);
    const response = await (options.route === undefined ? pass() : options.route(request, pass));
    if (pathname === '/oauth/token' && response.ok) {
      const body = await response.clone().json() as { access_token: string; user: UserId | null };
      if (body.user !== null) owners.set(body.access_token, body.user);
    }
    return response;
  };
  const auth = fakeAuthDriver({ fetch, as: 'xavier' });
  const one = device({
    factory, steps: options.steps ?? freeRun(), prefs: () => ({ ...GUEST_PREFS, backendUrl: server.origin }), key: 'sk-ant-two-accounts',
    adapter: inProcessAdapter(), dictionary: options.dictionary ?? fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return { ...one, factory, auth, sent, users: () => [...new Set(owners.values())] };
}
async function signIn(one: ReturnType<typeof signer>, as: string): Promise<{ user: UserId; grant: string }> {
  one.auth.as = as;
  assert.deepEqual(await one.meng.account.signIn(), { status: 'signed_in' });
  const { grant } = one.auth.held;
  assert.ok(grant !== null, `no grant after ${as} signed in`);
  return { user: grant.user, grant: grant.id };
}
function cuttable() {
  const net = { offline: false };
  const route = async (request: Request, pass: () => Promise<Response>): Promise<Response> => {
    if (net.offline && new URL(request.url).pathname.startsWith('/v1/')) throw new TypeError('fault: fetch failed');
    return pass();
  };
  return { net, route };
}
async function xWithPending() {
  const server = inProcessServer();
  const { net, route } = cuttable();
  const one = signer(server, { route });
  const x = await signIn(one, 'xavier');
  const saved = capture('ran');
  await lookUp(one.meng, saved);
  net.offline = true;
  const draft = capture('walked');
  await lookUp(one.meng, draft);
  const dump = await dumpIdbStore(one.factory);
  assert.deepEqual(replicaIds(dump), [saved.id], 'precondition: X has a saved lookup in the replica');
  assert.deepEqual(draftsOf(dump).map((row) => [row.draft.capture.id, row.owner]), [[draft.id, x.user]], 'precondition: X has a ready draft');
  return { server, net, one, x, saved, draft };
}

describe('Test 18: X signs out, Y signs in', () => {
  test('after discard nothing of X reaches Y: not in Y\'s vault, not on the device under Y', HANG, async () => {
    const { server, net, one, x, saved, draft } = await xWithPending();
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    net.offline = false;
    const y = await signIn(one, 'yvonne');
    assert.notEqual(y.user, x.user);
    assert.deepEqual(vaultIds(server, y.user), [], 'an entity of X reached Y\'s vault');
    const dump = await dumpIdbStore(one.factory);
    assert.equal(sessionOf(dump)?.user, y.user);
    assert.deepEqual([replicaIds(dump), draftsOf(dump)], [[], []]);
    const seen = (await one.meng.history({ cursor: null, limit: 50, hidden: 'include' })).items.map((item) => item.id);
    assert.ok(!seen.includes(saved.id) && !seen.includes(draft.id), `Y sees X's lookups: ${seen.join(', ')}`);
    server.close();
  });

  test('after keep only the kept draft reaches Y, and X\'s saved lookup does not', HANG, async () => {
    const { server, net, one, x, draft } = await xWithPending();
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'keep' }), { status: 'signed_out' });
    net.offline = false;
    const y = await signIn(one, 'yvonne');
    assert.deepEqual(vaultIds(server, y.user), [draft.id]);
    assert.ok(!vaultIds(server, x.user).includes(draft.id), 'the kept draft also went to X');
    server.close();
  });

  test('a draft made after X signed out reaches Y', HANG, async () => {
    const { server, net, one } = await xWithPending();
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    const late = capture('slept');
    await lookUp(one.meng, late);
    assert.deepEqual(draftsOf(await dumpIdbStore(one.factory)).map((row) => [row.draft.capture.id, row.owner]), [[late.id, 'guest']]);
    net.offline = false;
    const y = await signIn(one, 'yvonne');
    assert.deepEqual(vaultIds(server, y.user), [late.id]);
    server.close();
  });

  test('a pull of X that answers after Y signed in writes nothing under Y, and X\'s hung round sends nothing with Y\'s token', HANG, async () => {
    const server = inProcessServer();
    const hold = { on: false, reached: (): void => {}, release: (): void => {} };
    const reached = new Promise<void>((resolve) => { hold.reached = resolve; });
    const released = new Promise<void>((resolve) => { hold.release = resolve; });
    const one = signer(server, {
      route: async (request, pass) => {
        if (!hold.on || new URL(request.url).pathname !== '/v1/sync') return pass();
        hold.on = false;
        const response = await pass();
        hold.reached();
        await released;
        return response;
      },
    });
    const x = await signIn(one, 'xavier');
    const saved = capture('ran');
    await lookUp(one.meng, saved);
    assert.deepEqual(vaultIds(server, x.user), [saved.id]);
    hold.on = true;
    const hung = one.meng.sync();
    await reached;
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    one.auth.as = 'yvonne';
    const signing = one.meng.account.signIn();
    await until(() => one.auth.held.grant !== null);
    const y = one.auth.held.grant!.user;
    const mark = one.sent.length;
    hold.release();
    await hung;
    assert.deepEqual(await signing, { status: 'signed_in' });
    const dump = await dumpIdbStore(one.factory);
    assert.equal(sessionOf(dump)?.user, y);
    assert.ok(!replicaIds(dump).includes(saved.id), 'the late pull of X wrote under Y');
    assert.deepEqual(vaultIds(server, y), []);
    const after = one.sent.slice(mark);
    assert.ok(!after.some((line) => line.endsWith(`as ${x.user}`)), `X's round sent with X's token after Y came in: ${after.join(', ')}`);
    const yours = after.filter((line) => line.endsWith(`as ${y}`));
    assert.ok(yours.length === 0 || yours[0] === `GET /v1/sync as ${y}`, `X's hung round sent with Y's token before Y's own round: ${after.join(', ')}`);
    server.close();
  });

  test('a pull of X that fails after Y signed in sends nothing with Y\'s token, though Y has a draft waiting', HANG, async () => {
    const server = inProcessServer();
    const hold = { on: false, reached: (): void => {}, release: (): void => {} };
    const reached = new Promise<void>((resolve) => { hold.reached = resolve; });
    const released = new Promise<void>((resolve) => { hold.release = resolve; });
    const one = signer(server, {
      route: async (request, pass) => {
        if (!hold.on || new URL(request.url).pathname !== '/v1/sync') return pass();
        hold.on = false;
        hold.reached();
        await released;
        throw new TypeError('fault: fetch failed');
      },
    });
    await signIn(one, 'xavier');
    hold.on = true;
    const hung = one.meng.sync();
    await reached;
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    const late = capture('slept');
    await lookUp(one.meng, late);
    one.auth.as = 'yvonne';
    const signing = one.meng.account.signIn();
    await until(() => one.auth.held.grant !== null);
    const y = one.auth.held.grant!.user;
    assert.deepEqual(draftsOf(await dumpIdbStore(one.factory)).map((row) => [row.draft.capture.id, row.owner]), [[late.id, y]], 'precondition: Y has a draft waiting');
    const mark = one.sent.length;
    hold.release();
    await hung;
    assert.deepEqual(await signing, { status: 'signed_in' });
    const after = one.sent.slice(mark);
    const yours = after.filter((line) => line.endsWith(`as ${y}`));
    assert.ok(yours.length === 0 || yours[0] === `GET /v1/sync as ${y}`, `X's hung round sent with Y's token before Y's own round: ${after.join(', ')}`);
    assert.deepEqual(vaultIds(server, y), [late.id]);
    server.close();
  });
});

describe('Test 14: signing in while another account signs out is refused', () => {
  test('Y\'s sign-in between X\'s final push and X\'s end is refused, its grant revoked, and X\'s sign-out still ends', HANG, async () => {
    const server = inProcessServer();
    let one: ReturnType<typeof signer> | null = null;
    let refused: unknown = null;
    let done = false;
    const steps = freeRun({
      before: async (label) => {
        if (done || !label.endsWith('session.endSignOut')) return;
        done = true;
        one!.auth.as = 'yvonne';
        refused = await one!.meng.account.signIn();
      },
    });
    one = signer(server, { steps });
    const x = await signIn(one, 'xavier');
    await lookUp(one.meng, capture('ran'));
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    assert.deepEqual(refused, { status: 'refused' });
    const [y, ...others] = one.users().filter((user) => user !== x.user);
    assert.ok(y !== undefined && others.length === 0, 'Y never got a grant');
    assert.equal(server.store.read.grants(y).length, 1);
    assert.deepEqual(liveGrants(server, y), [], 'the refused grant is still live');
    assert.deepEqual(liveGrants(server, x.user), [], 'X\'s grant is still live');
    assert.equal(one.auth.held.grant, null, 'a grant stayed in the secrets');
    assert.equal(sessionOf(await dumpIdbStore(one.factory)), null);
    server.close();
  });
});

describe('Test 33, last clause: X\'s last step leaves the account that just came in alone', () => {
  test('Y signs in right after X\'s endSignOut and before X\'s step 4: no revoke leaves the device, Y\'s grant stays live and in the secrets, and Y syncs', HANG, async () => {
    const server = inProcessServer();
    let armed = false;
    const steps = freeRun({ after: (label) => { if (label.endsWith('session.endSignOut')) armed = true; } });
    const one = signer(server, { steps });
    const x = await signIn(one, 'xavier');
    await lookUp(one.meng, capture('ran'));
    const read = one.auth.secrets.read;
    let y: { user: UserId; grant: string } | null = null;
    one.auth.secrets.read = async () => {
      if (armed) {
        armed = false;
        y = await signIn(one, 'yvonne');
      }
      return read();
    };
    const mark = one.sent.length;
    assert.deepEqual(await one.meng.account.signOut(), { status: 'signed_out' });
    assert.ok(y !== null, 'Y did not sign in inside the window');
    const { user, grant } = y as { user: UserId; grant: string };
    assert.ok(!one.sent.slice(mark).some((line) => line.startsWith('POST /oauth/revoke')), `a revoke left the device: ${one.sent.slice(mark).join(', ')}`);
    assert.deepEqual(liveGrants(server, user), [grant], 'Y\'s grant was revoked');
    assert.deepEqual([one.auth.held.grant?.id, one.auth.held.grant?.user], [grant, user], 'X\'s last step cleared Y\'s secret');
    assert.equal(sessionOf(await dumpIdbStore(one.factory))?.user, user);
    const late = capture('slept');
    await lookUp(one.meng, late);
    assert.deepEqual(vaultIds(server, user), [late.id], 'Y could not use its grant after X\'s last step');
    assert.notEqual(user, x.user);
    server.close();
  });
});

describe('Test 18: a dictionary entry of X\'s lookup that lands after X\'s sign-out ended', () => {
  test('is not written, so it stays off the guest device and off Y\'s vault', HANG, async () => {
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
    const one = signer(server, { dictionary });
    const x = await signIn(one, 'xavier');
    const c = capture('slept');
    const running = collect(one.meng.lookup(c));
    await reached;
    let before = await dumpIdbStore(one.factory);
    while (draftsOf(before).length === 0) before = await dumpIdbStore(one.factory);
    assert.deepEqual(draftsOf(before).map((row) => [row.draft.capture.id, row.owner]), [[c.id, x.user]], 'precondition: the lookup is X\'s');
    assert.deepEqual(await one.meng.account.signOut({ leftover: 'discard' }), { status: 'signed_out' });
    release();
    const events = await running;
    assert.ok(events.some((event) => event.type === 'dictionary'), 'the lookup never showed its dictionary entry');
    const after = await dumpIdbStore(one.factory);
    assert.deepEqual([draftsOf(after), after.local ?? []], [[], []], 'X\'s late dictionary entry stayed on the device as guest data');
    const y = await signIn(one, 'yvonne');
    await one.meng.sync();
    const words = server.store.read.changedSince(y.user, 0 as never, 10_000).entities.flatMap((entity) => (entity.type === 'dictionary' ? [entity.value.wordKey] : []));
    assert.deepEqual(words, [], 'X\'s dictionary entry went up to Y');
    server.close();
  });
});
