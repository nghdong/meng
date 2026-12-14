import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AuthDriver, DevicePrefs } from '@meng/client/extension';
import type { Capture, PageRef, RemoteConfig, Timestamp, UsageReport } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, guestSecrets, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
const REPORT: UsageReport = { provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 } };
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
const today = (): string => new Date().toISOString().slice(0, 10);
const guestUsage = (server: TestServer): number => server.store.read.usage(today()).filter(({ payer }) => payer === 'byok').reduce((sum, row) => sum + row.lookups, 0);
const usageRows = async (factory: IDBFactory): Promise<number> => ((await dumpIdbStore(factory)).usage ?? []).length;
async function queue(factory: IDBFactory, count: number): Promise<void> {
  const store = await openIdbStore(factory);
  for (let n = 0; n < count; n++) await store.usage.push(REPORT);
  store.close();
}

function guest(server: TestServer, options: {
  factory?: IDBFactory; prefs?: () => DevicePrefs; config?: { value: RemoteConfig | null }; auth?: AuthDriver; fetch?: typeof fetch; steps?: Steps;
} = {}) {
  const factory = options.factory ?? newFactory();
  const auth = options.auth ?? guestSecrets();
  const made = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: server.origin })), key: 'sk-ant-test-device-key',
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), fetch: options.fetch ?? server.fetch, auth, now: () => (T0 + 60_000) as Timestamp,
    ...(options.config === undefined ? {} : { config: options.config }),
  });
  return { ...made, factory, auth };
}

describe('Test 30, the device clause: guest usage reports', () => {
  test('three BYOK lookups queue three reports; a sync sends them in one request, the server counts them, and the queue is empty', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory } = guest(server);
    for (const word of ['ran', 'walked', 'slept']) await collect(meng.lookup(capture(word)));
    assert.equal(await usageRows(factory), 3);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 3, reachable: true });
    assert.deepEqual(server.reached.filter((line) => line !== 'POST /oauth/token'), ['POST /v1/usage']);
    assert.equal(guestUsage(server), 3);
    assert.equal(await usageRows(factory), 0);
    server.close();
  });

  test('a failed request loses its reports: the store holds none, the server counted none, and the next sync sends nothing again', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory } = guest(server);
    for (const word of ['ran', 'walked', 'slept']) await collect(meng.lookup(capture(word)));
    server.front('/v1/usage', 'html-502');
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: false });
    assert.equal(await usageRows(factory), 0);
    server.front('/v1/usage', 'live');
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual(server.requests.filter((line) => line === 'POST /v1/usage'), ['POST /v1/usage'], 'the device sent its reports again');
    assert.deepEqual([server.reached.includes('POST /v1/usage'), guestUsage(server)], [false, 0]);
    server.close();
  });

  test('with no guest token to be had, the reports stay in the queue for a later sync', HANG, async () => {
    const server = inProcessServer();
    const factory = newFactory();
    await queue(factory, 2);
    server.front('/oauth/token', 'html-502');
    const { meng } = guest(server, { factory });
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: false });
    assert.equal(await usageRows(factory), 2);
    server.front('/oauth/token', 'live');
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 2, reachable: true });
    server.close();
  });

  test('a sync with an empty queue asks for no guest token and sends nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory } = guest(server);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual(server.requests, []);
    await queue(factory, 1);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 1, reachable: true });
    assert.deepEqual(server.requests, ['POST /oauth/token', 'POST /v1/usage']);
    server.close();
  });

  test('a sync sends at most 100 reports a request, oldest first, until the queue is empty', HANG, async () => {
    const server = inProcessServer();
    const factory = newFactory();
    await queue(factory, 230);
    const { meng } = guest(server, { factory });
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 230, reachable: true });
    assert.equal(server.reached.filter((line) => line === 'POST /v1/usage').length, 3);
    assert.equal(guestUsage(server), 230);
    server.close();
  });

  test('a token the server refuses loses that batch, without a resend; the device gets a new token, and the next sync goes through', HANG, async () => {
    const server = inProcessServer();
    const { meng, factory, auth } = guest(server);
    await queue(factory, 2);
    await meng.sync();
    const old = (await auth.secrets.read()).guestToken;
    server.rotateKey();
    await queue(factory, 2);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.equal(await usageRows(factory), 0);
    assert.notEqual((await auth.secrets.read()).guestToken, old);
    await queue(factory, 1);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 1, reachable: true });
    assert.equal(guestUsage(server), 3);
    server.close();
  });
});

const CONFIG = { api: { version: 1, features: [] }, server: { version: '0.1.0' } } as unknown as RemoteConfig;

describe('Meng.switchBackend', () => {
  test('after backendUrl changes, it drops the guest token, the unsent reports and the stored RemoteConfig, and keeps every draft', HANG, async () => {
    const server = inProcessServer();
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: server.origin };
    const config = { value: CONFIG };
    const { meng, factory, auth } = guest(server, { prefs: () => prefs, config });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...QUOTA_PREFS, backendUrl: server.origin };
    await collect(meng.lookup(capture('walked')));
    assert.deepEqual([await usageRows(factory), typeof (await auth.secrets.read()).guestToken], [1, 'string']);
    prefs = { ...prefs, backendUrl: 'http://127.0.0.1:9' };
    await meng.switchBackend();
    assert.deepEqual([await usageRows(factory), (await auth.secrets.read()).guestToken, config.value], [0, null, null]);
    assert.equal(((await dumpIdbStore(factory)).drafts ?? []).length, 2);
    server.close();
  });

  test('with backendUrl still the origin of the token, it drops nothing', HANG, async () => {
    const server = inProcessServer();
    const config = { value: CONFIG };
    const { meng, factory, auth } = guest(server, { prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), config });
    await collect(meng.lookup(capture('ran')));
    await queue(factory, 1);
    const token = (await auth.secrets.read()).guestToken;
    await meng.switchBackend();
    assert.deepEqual([await usageRows(factory), (await auth.secrets.read()).guestToken, config.value], [1, token, CONFIG]);
    server.close();
  });
});

describe('Meng.switchBackend: the guest token, the reports and the RemoteConfig belong to the origin the device last moved to', () => {
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  function twoServers() {
    const a = inProcessServer({ port: 8787 });
    const b = inProcessServer({ port: 8788 });
    let hold: ((request: Request) => Promise<void>) | null = null;
    const route: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      await hold?.(request);
      return (new URL(request.url).origin === b.origin ? b : a).fetch(request);
    };
    return { a, b, route, holdWith: (gate: typeof hold) => { hold = gate; }, close: () => { a.close(); b.close(); } };
  }

  test('a second call while backendUrl stays on the new origin drops nothing: the first call recorded that origin', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const config: { value: RemoteConfig | null } = { value: CONFIG };
    const { meng, factory, auth } = guest(a, { prefs: () => prefs, config, fetch: route });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...GUEST_PREFS, backendUrl: b.origin };
    await meng.switchBackend();
    const moved = await auth.secrets.read();
    assert.deepEqual([moved.origin, moved.guestToken, config.value], [b.origin, null, null]);
    config.value = CONFIG;
    await collect(meng.lookup(capture('walked')));
    await meng.switchBackend();
    assert.deepEqual([await usageRows(factory), config.value], [1, CONFIG]);
    close();
  });

  test('A, then B, then A again: the report queued and the RemoteConfig stored while on B are dropped, and neither server counts B\'s report', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const config: { value: RemoteConfig | null } = { value: null };
    const { meng, factory } = guest(a, { prefs: () => prefs, config, fetch: route });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...GUEST_PREFS, backendUrl: b.origin };
    await meng.switchBackend();
    await collect(meng.lookup(capture('walked')));
    config.value = CONFIG;
    prefs = { ...prefs, backendUrl: a.origin };
    await meng.switchBackend();
    assert.deepEqual([await usageRows(factory), config.value], [0, null]);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual([guestUsage(a), guestUsage(b)], [0, 0]);
    close();
  });

  test('a token request in flight when the backend changes is not stored: the lookup that asked uses it once at that origin, and the next lookup asks the new backend', HANG, async () => {
    const { a, b, route, holdWith, close } = twoServers();
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const { meng, auth } = guest(a, { prefs: () => prefs, fetch: route });
    let release = (): void => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let arrived = (): void => {};
    const asked = new Promise<void>((resolve) => { arrived = resolve; });
    holdWith(async (request) => {
      if (request.url !== `${a.origin}/oauth/token`) return;
      arrived();
      await released;
    });
    const first = collect(meng.lookup(capture('ran')));
    await asked;
    prefs = { ...prefs, backendUrl: b.origin };
    await meng.switchBackend();
    release();
    const settled = (await first).at(-1);
    assert.ok(settled?.type === 'settled' && settled.item.answer !== null && settled.error === null, `the first lookup ended with ${JSON.stringify(settled)}`);
    const after = await auth.secrets.read();
    assert.deepEqual([after.origin, after.guestToken], [b.origin, null]);
    await collect(meng.lookup(capture('walked')));
    assert.deepEqual([a.reached, b.reached], [['POST /oauth/token', 'POST /v1/lookups'], ['POST /oauth/token', 'POST /v1/lookups']]);
    close();
  });

  test('the report of a BYOK lookup that began before the switch is not queued after it, so the new backend never counts it', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: a.origin };
    let release = (): void => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let arrived = (): void => {};
    const finishing = new Promise<void>((resolve) => { arrived = resolve; });
    const steps = freeRun({
      before: async (label) => {
        if (label !== 'main:drafts.finish') return;
        arrived();
        await released;
      },
    });
    const { meng, factory } = guest(a, { prefs: () => prefs, fetch: route, steps });
    const first = collect(meng.lookup(capture('ran')));
    await finishing;
    prefs = { ...prefs, backendUrl: b.origin };
    await meng.switchBackend();
    release();
    const settled = (await first).at(-1);
    assert.ok(settled?.type === 'settled' && settled.item.answer !== null, `the lookup ended with ${JSON.stringify(settled)}`);
    assert.equal(await usageRows(factory), 0);
    await meng.sync();
    assert.deepEqual([guestUsage(a), guestUsage(b)], [0, 0]);
    close();
  });

  test('a token whose write is under way when switchBackend starts is dropped by it, not kept after it', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const auth = guestSecrets();
    let release = (): void => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let arrived = (): void => {};
    const writing = new Promise<void>((resolve) => { arrived = resolve; });
    const held: AuthDriver = {
      ...auth,
      secrets: {
        ...auth.secrets,
        write: async (patch) => {
          if (typeof patch.guestToken === 'string') {
            arrived();
            await released;
          }
          return auth.secrets.write(patch);
        },
      },
    };
    const { meng } = guest(a, { prefs: () => prefs, auth: held, fetch: route });
    const first = collect(meng.lookup(capture('ran')));
    await writing;
    prefs = { ...prefs, backendUrl: b.origin };
    const switching = meng.switchBackend();
    await Promise.race([switching, new Promise((resolve) => setTimeout(resolve, 50))]);
    release();
    await switching;
    await first;
    for (let n = 0; n < 3; n++) await turn();
    const after = await auth.secrets.read();
    assert.deepEqual([after.origin, after.guestToken], [b.origin, null]);
    close();
  });

  test('a report queued before the device holds any token belongs to the backend it was queued under: a quota lookup after backendUrl changes, before switchBackend, still goes there, and the switch drops the report', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: a.origin };
    const config: { value: RemoteConfig | null } = { value: CONFIG };
    const { meng, factory, auth } = guest(a, { prefs: () => prefs, config, fetch: route });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...QUOTA_PREFS, backendUrl: b.origin };
    const settled = (await collect(meng.lookup(capture('walked')))).at(-1);
    assert.ok(settled?.type === 'settled' && settled.item.answer !== null, `the quota lookup ended with ${JSON.stringify(settled)}`);
    assert.deepEqual([a.reached, b.reached], [['POST /oauth/token', 'POST /v1/lookups'], []]);
    await meng.switchBackend();
    const moved = await auth.secrets.read();
    assert.deepEqual([await usageRows(factory), config.value, moved.origin, moved.guestToken], [0, null, b.origin, null]);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual([guestUsage(a), guestUsage(b)], [0, 0]);
    close();
  });

  test('a sync after backendUrl changes, before switchBackend, sends a report queued before the device held any token to the backend it was queued under', HANG, async () => {
    const { a, b, route, close } = twoServers();
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: a.origin };
    const config: { value: RemoteConfig | null } = { value: CONFIG };
    const { meng } = guest(a, { prefs: () => prefs, config, fetch: route });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...prefs, backendUrl: b.origin };
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 1, reachable: true });
    await meng.switchBackend();
    assert.deepEqual([guestUsage(a), guestUsage(b), b.reached, config.value], [1, 0, [], null]);
    close();
  });

  test('a guest token from the old backend keeps its origin when backendUrl changes, before switchBackend: a BYOK lookup, a quota lookup and a sync in the gap carry that token to the old backend only', HANG, async () => {
    const { a, b, route, close } = twoServers();
    const sent: string[] = [];
    const watched: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      sent.push(`${request.method} ${request.url} ${request.headers.get('authorization') ?? ''}`);
      return route(request);
    };
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const { meng, auth } = guest(a, { prefs: () => prefs, config: { value: CONFIG }, fetch: watched });
    await collect(meng.lookup(capture('walked')));
    const issued = await auth.secrets.read();
    assert.deepEqual([issued.origin, typeof issued.guestToken], [a.origin, 'string']);
    const mark = sent.length;
    prefs = { ...GUEST_PREFS, backendUrl: b.origin };
    await collect(meng.lookup(capture('ran')));
    prefs = { ...QUOTA_PREFS, backendUrl: b.origin };
    const settled = (await collect(meng.lookup(capture('jumped')))).at(-1);
    assert.ok(settled?.type === 'settled' && settled.item.answer !== null, `the quota lookup ended with ${JSON.stringify(settled)}`);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 1, reachable: true });
    assert.deepEqual(sent.slice(mark), [`POST ${a.origin}/v1/lookups Bearer ${issued.guestToken}`, `POST ${a.origin}/v1/usage Bearer ${issued.guestToken}`]);
    assert.deepEqual([b.requests, guestUsage(a), guestUsage(b)], [[], 1, 0]);
    const held = await auth.secrets.read();
    assert.deepEqual([held.origin, held.guestToken], [a.origin, issued.guestToken]);
    close();
  });

  test('a sync whose token request to the old backend lands after the switch takes none of the reports queued since, and the next sync sends them to the new backend', HANG, async () => {
    const { a, b, route, holdWith, close } = twoServers();
    let prefs: DevicePrefs = { ...GUEST_PREFS, backendUrl: a.origin };
    const { meng, factory } = guest(a, { prefs: () => prefs, fetch: route });
    let release = (): void => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let arrived = (): void => {};
    const asked = new Promise<void>((resolve) => { arrived = resolve; });
    holdWith(async (request) => {
      if (request.url !== `${a.origin}/oauth/token`) return;
      arrived();
      await released;
    });
    await collect(meng.lookup(capture('ran')));
    const syncing = meng.sync();
    await asked;
    prefs = { ...prefs, backendUrl: b.origin };
    await meng.switchBackend();
    await collect(meng.lookup(capture('walked')));
    release();
    assert.deepEqual(await syncing, { pulled: 0, pushed: 0, reachable: true });
    assert.deepEqual([await usageRows(factory), a.reached], [1, ['POST /oauth/token']]);
    assert.deepEqual(await meng.sync(), { pulled: 0, pushed: 1, reachable: true });
    assert.deepEqual([guestUsage(a), guestUsage(b)], [0, 1]);
    close();
  });
});
