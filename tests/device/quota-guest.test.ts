import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, HistoryItem, Meng } from '@meng/client';
import type { AuthDriver, DevicePrefs, StoredDraft } from '@meng/client/extension';
import type { Capture, PageRef, Timestamp } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import type { Steps, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, guestSecrets, inProcessAdapter, inProcessServer, inThread, newFactory, threadNow } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
const LATER = (T0 + 60_000) as Timestamp;
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
type Row = StoredDraft & { keys: unknown };
async function draftsOn(factory: IDBFactory): Promise<Map<string, Row>> {
  return new Map(((await dumpIdbStore(factory)).drafts ?? []).map(({ key, value }) => [String(key), value as Row]));
}
const settledOf = (events: Array<ClientLookupEvent | { type: 'thrown'; error: string }>) => {
  const last = events.at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Extract<ClientLookupEvent, { type: 'settled' }>;
};
const meaning = (item: HistoryItem): string | null => (item.answer?.kind === 'word' ? item.answer.meaning : null);
const state = (item: HistoryItem): [string, string | null, string | null] => [item.at === 'device' ? item.draft : 'server', meaning(item), item.aiError];

function guest(server: TestServer, options: {
  factory?: IDBFactory; steps?: Steps; auth?: AuthDriver; prefs?: () => DevicePrefs; now?: () => Timestamp; version?: string; through?: typeof fetch; key?: string;
} = {}) {
  const factory = options.factory ?? newFactory();
  const auth = options.auth ?? guestSecrets();
  const sent: string[] = [];
  const made = device({
    factory, steps: options.steps ?? freeRun(), prefs: options.prefs ?? (() => ({ ...QUOTA_PREFS, backendUrl: server.origin })), key: options.key ?? null,
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, now: options.now ?? (() => LATER),
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push(`${request.method} ${request.url}`);
      return (options.through ?? server.fetch)(request);
    },
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  return { ...made, factory, auth, sent };
}
const paths = (sent: string[]): string[] => sent.map((line) => line.replace(/https?:\/\/[^/]+/, ''));

describe('Test 13, flow C: the guest rows of the done table', () => {
  test('answered, not saved: the open draft is on disk at every request, the sections stream, and the draft finishes explained with the server\'s answer', HANG, async () => {
    const server = inProcessServer();
    const factory = newFactory();
    const c = capture('ran');
    const seen: Array<string | undefined> = [];
    const steps = freeRun({ before: async (label) => { if (label === 'main:fetch') seen.push((await draftsOn(factory)).get(c.id)?.status); } });
    const { meng, sent } = guest(server, { factory, steps });
    const events = await collect(meng.lookup(c));
    const settled = settledOf(events);
    assert.deepEqual(seen, ['open', 'open'], 'a request left before the open draft was on disk');
    assert.deepEqual(paths(sent), ['POST /oauth/token', 'POST /v1/lookups']);
    assert.ok(events.some((event) => event.type === 'section'), 'no section streamed');
    assert.deepEqual([...state(settled.item), settled.error, settled.recalled], ['ready', 'chạy', null, null, null]);
    assert.equal(settled.item.receipt?.payer, 'anonymous_pool');
    const row = (await draftsOn(factory)).get(c.id);
    assert.deepEqual([row?.status, row?.draft.result.kind, row?.owner], ['ready', 'explained', 'guest']);
    const day = new Date().toISOString().slice(0, 10);
    assert.deepEqual(server.store.read.usage(day).map(({ payer, lookups }) => [payer, lookups]), [['anonymous_pool', 1]], 'the ledger has no row for the lookup');
    server.close();
  });

  test('the guest token is fetched once and reused, two lookups at once share one token request, and the token sits in the secrets with its origin', HANG, async () => {
    const server = inProcessServer();
    const auth = guestSecrets();
    const readers = new Set<string>();
    const watched: AuthDriver = { ...auth, secrets: { ...auth.secrets, read: () => { readers.add(threadNow()); return auth.secrets.read(); } } };
    const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    const through: typeof fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input)).pathname === '/oauth/token') {
        while (!readers.has('A') || !readers.has('B')) await turn();
        await turn();
      }
      return server.fetch(input, init);
    };
    const { meng, sent } = guest(server, { auth: watched, through });
    await Promise.all([inThread('A', () => collect(meng.lookup(capture('ran')))), inThread('B', () => collect(meng.lookup(capture('walked'))))]);
    await collect(meng.lookup(capture('slept')));
    assert.deepEqual(paths(sent).filter((path) => path === 'POST /oauth/token'), ['POST /oauth/token']);
    assert.equal(paths(sent).filter((path) => path === 'POST /v1/lookups').length, 3);
    const secrets = await auth.secrets.read();
    assert.deepEqual([secrets.origin, typeof secrets.guestToken], [server.origin, 'string']);
    server.close();
  });

  test('unanswered, guest units used up: anonymous_limit_reached, and the draft is kept with no answer', HANG, async () => {
    const server = inProcessServer({ env: { MENG_GUEST_UNITS_LIFETIME: '1' } });
    const { meng, factory } = guest(server);
    settledOf(await collect(meng.lookup(capture('ran'))));
    const c = capture('walked');
    const events = await collect(meng.lookup(c));
    const settled = settledOf(events);
    assert.deepEqual(events.map((event) => event.type), ['dictionary', 'settled']);
    assert.deepEqual([...state(settled.item), settled.error?.code], ['ready', null, 'anonymous_limit_reached', 'anonymous_limit_reached']);
    assert.equal((await draftsOn(factory)).get(c.id)?.status, 'ready');
    const reopened = await openIdbStore(factory);
    assert.deepEqual((await reopened.reads.history({ cursor: null, limit: 10, hidden: 'exclude' })).items.map((item) => item.id).includes(c.id), true);
    reopened.close();
    server.close();
  });

  test('unanswered, a server with no project key: project_quota_off', HANG, async () => {
    const server = inProcessServer({ env: { ANTHROPIC_API_KEY: '' } });
    const { meng } = guest(server);
    const settled = settledOf(await collect(meng.lookup(capture('ran'))));
    assert.deepEqual([...state(settled.item), settled.error?.code], ['ready', null, 'project_quota_off', 'project_quota_off']);
    server.close();
  });

  test('a second lookup at an answered place replays the draft and sends nothing', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = guest(server);
    const first = capture('ran');
    await collect(meng.lookup(first));
    const before = sent.length;
    const settled = settledOf(await collect(meng.lookup({ ...first, id: newLookupId((T0 + made++) as Timestamp) })));
    assert.deepEqual([settled.recalled, settled.item.id, sent.length - before], ['replay', first.id, 0]);
    server.close();
  });

  test('a second lookup at a place whose draft has no answer asks the server again, since the quota can still call the AI', HANG, async () => {
    const server = inProcessServer();
    server.front('/oauth/token', 'html-502');
    const { meng, sent } = guest(server);
    const first = capture('ran');
    assert.deepEqual(state(settledOf(await collect(meng.lookup(first))).item), ['ready', null, 'offline']);
    server.front('/oauth/token', 'live');
    const before = sent.length;
    const settled = settledOf(await collect(meng.lookup({ ...first, id: newLookupId((T0 + made++) as Timestamp) })));
    assert.deepEqual([settled.recalled, ...state(settled.item)], [null, 'ready', 'chạy', null]);
    assert.deepEqual(paths(sent.slice(before)), ['POST /oauth/token', 'POST /v1/lookups']);
    server.close();
  });
});

describe('Test 13, flow C: a 401 with no session', () => {
  test('the signing key changed: the device fetches one new guest token, sends again once, and settles', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent, auth } = guest(server);
    await collect(meng.lookup(capture('ran')));
    const old = (await auth.secrets.read()).guestToken;
    server.rotateKey();
    const before = sent.length;
    const settled = settledOf(await collect(meng.lookup(capture('walked'))));
    assert.deepEqual(paths(sent.slice(before)), ['POST /v1/lookups', 'POST /oauth/token', 'POST /v1/lookups']);
    assert.deepEqual([...state(settled.item), settled.error], ['ready', 'chạy', null, null]);
    assert.notEqual((await auth.secrets.read()).guestToken, old);
    server.close();
  });

  test('still 401 after the new token: the draft finishes with none and unauthenticated, after exactly one new token', HANG, async () => {
    const server = inProcessServer();
    const through: typeof fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input)).pathname === '/v1/lookups') server.rotateKey();
      return server.fetch(input, init);
    };
    const { meng, sent } = guest(server, { through });
    const settled = settledOf(await collect(meng.lookup(capture('ran'))));
    assert.deepEqual(paths(sent), ['POST /oauth/token', 'POST /v1/lookups', 'POST /oauth/token', 'POST /v1/lookups']);
    assert.deepEqual([...state(settled.item), settled.error?.code], ['ready', null, 'unauthenticated', 'unauthenticated']);
    server.close();
  });

  test('a 401 after backendUrl moved asks the origin of the refused token for a new one, and sends again there', HANG, async () => {
    const a = inProcessServer({ port: 8787 });
    const b = inProcessServer({ port: 8788 });
    const auth = guestSecrets();
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: a.origin };
    const route: typeof fetch = async (input, init) => (new URL(input instanceof Request ? input.url : String(input)).origin === b.origin ? b : a).fetch(input, init);
    const { meng, sent } = guest(a, { auth, prefs: () => prefs, through: route });
    await collect(meng.lookup(capture('ran')));
    const old = (await auth.secrets.read()).guestToken;
    prefs = { ...prefs, backendUrl: b.origin };
    a.rotateKey();
    const before = sent.length;
    const settled = settledOf(await collect(meng.lookup(capture('walked'))));
    assert.deepEqual(sent.slice(before), [`POST ${a.origin}/v1/lookups`, `POST ${a.origin}/oauth/token`, `POST ${a.origin}/v1/lookups`]);
    assert.deepEqual([...state(settled.item), settled.error], ['ready', 'chạy', null, null]);
    assert.deepEqual(b.requests, []);
    const secrets = await auth.secrets.read();
    assert.deepEqual([secrets.origin, secrets.guestToken === old], [a.origin, false]);
    a.close();
    b.close();
  });

  test('the token goes only to the origin that issued it, even when backendUrl has changed since', HANG, async () => {
    const server = inProcessServer();
    const auth = guestSecrets();
    await collect(guest(server, { auth }).meng.lookup(capture('ran')));
    const { meng, sent } = guest(server, { auth, prefs: () => ({ ...QUOTA_PREFS, backendUrl: 'http://127.0.0.1:9' }) });
    settledOf(await collect(meng.lookup(capture('walked'))));
    assert.deepEqual(sent, [`POST ${server.origin}/v1/lookups`]);
    server.close();
  });
});

describe('Test 13, flow C: every row of "Responses outside the stream"', () => {
  const lookUpWith = async (server: TestServer, options: Parameters<typeof guest>[1] = {}, c = capture('ran')) => {
    const made = guest(server, options);
    const settled = settledOf(await collect(made.meng.lookup(c)));
    return { ...made, settled, row: (await draftsOn(made.factory)).get(c.id) };
  };

  test('409 in_progress: the draft stays open and settled says in_progress', HANG, async () => {
    const server = inProcessServer();
    server.front('/v1/lookups', 'in-progress');
    const { settled, row } = await lookUpWith(server);
    assert.deepEqual([...state(settled.item), settled.error?.code, row?.status], ['open', null, null, 'in_progress', 'open']);
    server.close();
  });

  test('409 already_processed: the draft finishes with none and that code', HANG, async () => {
    const server = inProcessServer();
    server.front('/v1/lookups', 'already-processed');
    const { settled, row } = await lookUpWith(server);
    assert.deepEqual([...state(settled.item), settled.error?.code, row?.status], ['ready', null, 'already_processed', 'already_processed', 'ready']);
    server.close();
  });

  test('every other refusal before the AI: 413, 422, 429 and 503 shutting_down each finish the draft with none and that code', HANG, async () => {
    const tooLong = { ...capture('ran'), text: 'a'.repeat(LIMITS.text + 1) };
    const notV7 = { ...capture('ran'), id: '00000000-0000-4000-8000-000000000000' as Capture['id'] };
    for (const [c, code] of [[tooLong, 'too_large'], [notV7, 'invalid_request']] as const) {
      const server = inProcessServer();
      const { settled, row } = await lookUpWith(server, {}, c);
      assert.deepEqual([settled.item.aiError, settled.error?.code, row?.status], [code, code, 'ready']);
      server.close();
    }
    const busy = inProcessServer({ env: { MENG_GUEST_UNITS_LIFETIME: '100' } });
    const { meng } = guest(busy);
    for (let n = 0; n < 20; n++) settledOf(await collect(meng.lookup(capture(`word${n}`))));
    const limited = settledOf(await collect(meng.lookup(capture('ran'))));
    assert.deepEqual([...state(limited.item), limited.error?.code], ['ready', null, 'rate_limited', 'rate_limited']);
    busy.close();
    const stopping = inProcessServer();
    stopping.front('/v1/lookups', 'shutting-down');
    const { settled } = await lookUpWith(stopping);
    assert.deepEqual([...state(settled.item), settled.error?.code], ['ready', null, 'shutting_down', 'shutting_down']);
    stopping.close();
  });

  test('426 client_too_old, on the lookup and on the token request: the draft finishes with none and that code', HANG, async () => {
    const server = inProcessServer();
    const auth = guestSecrets();
    await collect(guest(server, { auth }).meng.lookup(capture('ran')));
    const old = await lookUpWith(server, { auth, version: '0.9.0' }, capture('walked'));
    assert.deepEqual(paths(old.sent), ['POST /v1/lookups']);
    assert.deepEqual([...state(old.settled.item), old.settled.error?.code], ['ready', null, 'client_too_old', 'client_too_old']);
    const fresh = await lookUpWith(server, { version: '0.9.0' }, capture('slept'));
    assert.deepEqual(paths(fresh.sent), ['POST /oauth/token'], 'the lookup went out without a token');
    assert.deepEqual([...state(fresh.settled.item), fresh.settled.error?.code], ['ready', null, 'client_too_old', 'client_too_old']);
    server.close();
  });

  test('a network error, a body that is not Meng\'s, and a stream cut before done each leave the draft open, and settled says offline', HANG, async () => {
    const down = inProcessServer();
    const refuse: typeof fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input)).pathname === '/v1/lookups') throw new TypeError('fetch failed');
      return down.fetch(input, init);
    };
    const network = await lookUpWith(down, { through: refuse });
    assert.deepEqual([...state(network.settled.item), network.settled.error?.code, network.row?.status], ['open', null, null, 'offline', 'open']);
    down.close();
    for (const mode of ['html-502', 'cut'] as const) {
      const server = inProcessServer();
      server.front('/v1/lookups', mode);
      const { settled, row } = await lookUpWith(server);
      assert.deepEqual([mode, ...state(settled.item), settled.error?.code, row?.status], [mode, 'open', null, null, 'offline', 'open']);
      assert.equal(server.reached.filter((line) => line === 'POST /v1/lookups').length, mode === 'cut' ? 1 : 0);
      server.close();
    }
  });

  test('any other MengError outside the stream, such as a 500 internal or a 502 provider_unavailable, finishes the draft with none and that code', HANG, async () => {
    for (const [status, code] of [[500, 'internal'], [502, 'provider_unavailable']] as const) {
      const server = inProcessServer();
      const refused: typeof fetch = async (input, init) => {
        if (new URL(input instanceof Request ? input.url : String(input)).pathname !== '/v1/lookups') return server.fetch(input, init);
        return new Response(JSON.stringify({ error: { code, message: 'refused by the test' } }), { status, headers: { 'content-type': 'application/json' } });
      };
      const { settled, row } = await lookUpWith(server, { through: refused });
      assert.deepEqual([code, ...state(settled.item), settled.error?.code, row?.status], [code, 'ready', null, code, code, 'ready']);
      server.close();
    }
  });

  test('a token request with no answer: the lookup was never sent, so the draft finishes with none and offline', HANG, async () => {
    const server = inProcessServer();
    server.front('/oauth/token', 'html-502');
    const { settled, sent } = await lookUpWith(server);
    assert.deepEqual(paths(sent), ['POST /oauth/token']);
    assert.deepEqual([...state(settled.item), settled.error?.code], ['ready', null, 'offline', 'offline']);
    server.close();
  });
});

describe('the sweep of dead drafts', () => {
  test('a cut lookup leaves an open draft; a start-up 15 minutes later turns it into ready with interrupted, and history and pageMarks show it', HANG, async () => {
    const server = inProcessServer();
    server.front('/v1/lookups', 'cut');
    const factory = newFactory();
    const c = capture('ran');
    const cut = guest(server, { factory, now: () => T0 });
    assert.equal(settledOf(await collect(cut.meng.lookup(c))).item.at === 'device' ? 'open' : 'saved', 'open');
    cut.opened()?.close();
    const soon = guest(server, { factory, now: () => (T0 + 15 * 60_000) as Timestamp });
    const early = await soon.meng.history({ cursor: null, limit: 10, hidden: 'exclude' });
    assert.deepEqual(early.items.map(state), [['open', null, null]], 'a draft exactly 15 minutes old was swept');
    soon.opened()?.close();
    const later = guest(server, { factory, now: () => (T0 + 15 * 60_000 + 1) as Timestamp });
    const items = (await later.meng.history({ cursor: null, limit: 10, hidden: 'exclude' })).items;
    assert.deepEqual(items.map((item) => [item.id, ...state(item)]), [[c.id, 'ready', null, 'interrupted']]);
    assert.deepEqual((await later.meng.pageMarks(PAGE)).marks.map((mark) => [mark.lookupId, mark.pending, mark.meaning]), [[c.id, true, null]]);
    server.close();
  });

  test('every sync sweeps too, on the clock of that sync', HANG, async () => {
    const server = inProcessServer();
    server.front('/v1/lookups', 'cut');
    let now = T0;
    const { meng, factory } = guest(server, { now: () => now });
    const c = capture('ran');
    await collect(meng.lookup(c));
    now = (T0 + 16 * 60_000) as Timestamp;
    await meng.sync();
    assert.deepEqual([(await draftsOn(factory)).get(c.id)?.status, (await draftsOn(factory)).get(c.id)?.draft.result], ['ready', { kind: 'none', aiError: 'interrupted' }]);
    server.close();
  });
});

describe('the sweep leaves a lookup that still runs on this Meng alone', () => {
  test('a sync more than 15 minutes after the capture, while its lookup still streams, keeps the draft open, and the answer lands', HANG, async () => {
    const server = inProcessServer();
    let now = T0;
    let meng: Meng | null = null;
    let synced = false;
    let fetches = 0;
    const steps = freeRun({
      before: async (label) => {
        if (label === 'main:fetch') fetches++;
        if (label !== 'main:fetch.read' || fetches !== 2 || synced) return;
        now = (T0 + 16 * 60_000) as Timestamp;
        await meng!.sync();
        synced = true;
      },
    });
    const made = guest(server, { steps, now: () => now });
    meng = made.meng;
    const c = capture('ran');
    const settled = settledOf(await collect(meng.lookup(c)));
    assert.ok(synced, 'the sync never ran while the lookup streamed');
    assert.deepEqual([...state(settled.item), settled.error], ['ready', 'chạy', null, null]);
    assert.equal((await draftsOn(made.factory)).get(c.id)?.draft.result.kind, 'explained');
    server.close();
  });
});

describe('a discard of a quota lookup that still runs wins at every point', () => {
  const POINTS = ['start', 'main:reads.recall', 'main:drafts.open', 'after main:drafts.open', 'main:fetch#1', 'main:fetch#2', 'main:fetch.read#1', 'main:fetch.read#3', 'main:drafts.finish', 'main:reads.item', 'after main:reads.item'];
  const BEFORE_OPEN = new Set(['start', 'main:reads.recall']);
  const BEFORE_SEND = new Set([...BEFORE_OPEN, 'main:drafts.open', 'after main:drafts.open']);
  for (const point of POINTS) {
    test(`discarded at ${point}: no draft, no mark, no history item, settled says not_found`, HANG, async () => {
      const server = inProcessServer();
      const factory = newFactory();
      const c = capture('ran');
      let meng: Meng | null = null;
      let discarding: Promise<void> | null = null;
      const discard = (): Promise<void> => (discarding ??= meng!.discard(c.id));
      const counts = new Map<string, number>();
      const steps = freeRun({
        before: async (label) => {
          const n = (counts.get(label) ?? 0) + 1;
          counts.set(label, n);
          if (point === label || point === `${label}#${n}`) await discard();
        },
        after: (label) => { if (`after ${label}` === point) queueMicrotask(() => void discard()); },
      });
      ({ meng } = guest(server, { factory, steps }));
      const reading = collect(meng.lookup(c));
      if (point === 'start') await discard();
      const settled = settledOf(await reading);
      assert.ok(discarding !== null, `the discard at ${point} never ran`);
      await discarding;
      assert.deepEqual([settled.item.id, settled.error?.code], [c.id, 'not_found']);
      assert.equal((await draftsOn(factory)).has(c.id), false, 'the discarded lookup left its draft on disk');
      const reopened = await openIdbStore(factory);
      assert.deepEqual((await reopened.reads.pageMarks(PAGE)).marks, []);
      assert.deepEqual((await reopened.reads.history({ cursor: null, limit: 10, hidden: 'include' })).items, []);
      reopened.close();
      if (BEFORE_SEND.has(point)) assert.equal(server.reached.includes('POST /v1/lookups'), false, 'a lookup discarded before its request still sent it');
      server.close();
    });
  }

  test('discarded while the request waits on a cut stream: the open outcome still settles not_found and leaves no draft', HANG, async () => {
    const server = inProcessServer();
    server.front('/v1/lookups', 'cut');
    const factory = newFactory();
    const c = capture('ran');
    let meng: Meng | null = null;
    const steps = freeRun({ before: async (label) => { if (label === 'main:reads.item') await meng!.discard(c.id); } });
    ({ meng } = guest(server, { factory, steps }));
    const settled = settledOf(await collect(meng.lookup(c)));
    assert.deepEqual([settled.error?.code, (await draftsOn(factory)).has(c.id)], ['not_found', false]);
    server.close();
  });
});

describe('Constraint 4: a guest that holds its own key never sends it to Meng', () => {
  test('a network whose guest tokens ran out for the hour: the lookup and account.me say guest_grant_limited, not "too fast"', HANG, async () => {
    const server = inProcessServer();
    // Sixty other devices behind the same address asked first, so the device's own request is the one past the cap.
    const crowded: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === '/oauth/token') for (let n = 0; n < 60; n++) await server.fetch(request.clone());
      return server.fetch(request);
    };
    const { meng } = guest(server, { through: crowded });
    const { item, error } = settledOf(await collect(meng.lookup(capture('ran'))));
    assert.deepEqual([item.aiError, error?.code], ['guest_grant_limited', 'guest_grant_limited']);
    await assert.rejects(meng.account.me(), (thrown: { code?: unknown }) => thrown.code === 'guest_grant_limited');
    server.close();
  });

  test('no request to Meng carries the key in its URL, a header or its body: the token request, POST /v1/lookups, the new token and resend after a 401, and POST /v1/usage', HANG, async () => {
    const server = inProcessServer();
    const key = 'sk-ant-test-device-key';
    let prefs: DevicePrefs = { ...QUOTA_PREFS, backendUrl: server.origin };
    const seen: string[] = [];
    const leaked: string[] = [];
    const through: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const where = `${request.method} ${new URL(request.url).pathname}`;
      seen.push(where);
      const parts = [request.url, await request.clone().text(), ...[...request.headers].map(([name, value]) => `${name}: ${value}`)];
      if (parts.some((part) => part.includes(key))) leaked.push(where);
      return server.fetch(request);
    };
    const { meng } = guest(server, { key, prefs: () => prefs, through });
    await collect(meng.lookup(capture('ran')));
    server.rotateKey();
    await collect(meng.lookup(capture('walked')));
    prefs = { ...GUEST_PREFS, backendUrl: server.origin };
    await collect(meng.lookup(capture('slept')));
    assert.equal((await meng.sync()).pushed, 1);
    assert.deepEqual(seen, ['POST /oauth/token', 'POST /v1/lookups', 'POST /v1/lookups', 'POST /oauth/token', 'POST /v1/lookups', 'POST /v1/usage']);
    assert.deepEqual(leaked, []);
    server.close();
  });
});
