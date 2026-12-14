import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClientLookupEvent } from '@meng/client';
import type { DevicePrefs, DictionaryPort, StoredDraft } from '@meng/client/extension';
import type { Capture, PageRef, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { anthropicAdapter } from '@meng/providers';
import { dumpIdbStore } from '@meng/store-idb';
import { FAKE_USAGE, fakeAnswer } from '../fakes/anthropic.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, freeRun, guestSecrets, inProcessAdapter, newFactory } from './steps.ts';

/** Only `setTimeout` is mocked. fake-indexeddb schedules with `setImmediate`, so the store still runs, and each test's `timeout` keeps real time. */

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
const refuse: typeof fetch = async () => { throw new Error('flow D sent a request to Meng'); };
const turns = async (count: number): Promise<void> => { for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve)); };
async function until(done: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 2000 && !done(); turn++) await turns(1);
  assert.ok(done(), `never reached: ${what}`);
}
function tracked(events: AsyncIterable<ClientLookupEvent>): { seen: Promise<Awaited<ReturnType<typeof collect>>>; over: () => boolean } {
  let over = false;
  const seen = collect(events).finally(() => { over = true; });
  return { seen, over: () => over };
}
async function draftOn(factory: IDBFactory, id: string): Promise<StoredDraft & { status: string }> {
  const row = ((await dumpIdbStore(factory)).drafts ?? []).find(({ key }) => key === id);
  assert.ok(row !== undefined, `draft ${id} is not on disk`);
  return row.value as StoredDraft & { status: string };
}

interface Resolvers<T> { promise: Promise<T>; resolve(value: T): void }
function resolvers<T>(): Resolvers<T> {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function heldProvider(): { adapter: ProviderAdapter; reached(n: number): Promise<void>; release(n: number): void; events: number } {
  const reached: Array<Resolvers<void>> = [];
  const releases: Array<() => void> = [];
  const at = (n: number): Resolvers<void> => (reached[n] ??= resolvers<void>());
  const answer = fakeAnswer({ system: '', user: 'ran' });
  const events: ProviderEvent[] = [...answer.map((text): ProviderEvent => ({ type: 'text', text })), { type: 'end', usage: FAKE_USAGE, stop: 'complete' }];
  return {
    events: events.length,
    reached: (n) => at(n).promise,
    release: (n) => releases[n]?.(),
    adapter: {
      ...anthropicAdapter,
      async *stream(_request, _credentials, signal): AsyncIterable<ProviderEvent> {
        for (const [n, event] of events.entries()) {
          await new Promise<void>((resolve, reject) => {
            releases[n] = resolve;
            signal.addEventListener('abort', () => reject(new Error('the stream was aborted')), { once: true });
            at(n).resolve();
          });
          yield event;
        }
      },
    },
  };
}

test('a dictionary source that never answers is dropped after 10 seconds, and the lookup settles without an entry', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked: AbortSignal | undefined;
  const called = resolvers<void>();
  const dictionary: DictionaryPort = { lookup: (_word, signal) => { asked = signal; called.resolve(); return new Promise(() => {}); } };
  const steps = freeRun();
  const prefs = (): DevicePrefs => ({ ...GUEST_PREFS, aiForWords: false });
  const { meng } = device({ factory: newFactory(), steps, prefs, key: null, adapter: inProcessAdapter(), dictionary, fetch: refuse });
  const lookup = tracked(meng.lookup(capture('ran')));
  await called.promise;
  await until(() => steps.labels.includes('main:drafts.finish'), 'the ready draft');
  t.mock.timers.tick(9_999);
  await turns(20);
  assert.equal(lookup.over(), false, 'the lookup settled before the dictionary deadline');
  t.mock.timers.tick(1);
  const seen = await lookup.seen;
  assert.deepEqual(seen.map((event) => event.type), ['dictionary', 'settled']);
  assert.deepEqual(seen[0], { type: 'dictionary', entry: null });
  assert.equal(asked?.aborted, true, 'the dictionary request was not aborted at its deadline');
});

test('a stream silent for 30 seconds after an event is cut, and the ready draft records offline', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const held = heldProvider();
  const factory = newFactory();
  const { meng } = device({ factory, steps: freeRun(), prefs: () => GUEST_PREFS, key: 'sk-ant-test-device-key', adapter: held.adapter, dictionary: null, fetch: refuse });
  const c = capture('ran');
  const lookup = tracked(meng.lookup(c));
  await held.reached(0);
  held.release(0);
  await held.reached(1);
  t.mock.timers.tick(29_999);
  await turns(20);
  assert.equal(lookup.over(), false, 'the stream was cut before 30 seconds of silence');
  t.mock.timers.tick(1);
  const seen = await lookup.seen;
  const settled = seen.at(-1);
  assert.equal(settled?.type, 'settled');
  assert.equal(settled.type === 'settled' ? settled.error?.code : null, 'offline');
  const row = await draftOn(factory, c.id);
  assert.deepEqual([row.status, row.draft.result], ['ready', { kind: 'none', aiError: 'offline' }]);
});

test('the stream deadline counts the silence between two events, not the whole stream', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const held = heldProvider();
  const factory = newFactory();
  const { meng } = device({ factory, steps: freeRun(), prefs: () => GUEST_PREFS, key: 'sk-ant-test-device-key', adapter: held.adapter, dictionary: null, fetch: refuse });
  const c = capture('ran');
  const lookup = tracked(meng.lookup(c));
  for (let n = 0; n < held.events; n++) {
    await held.reached(n);
    t.mock.timers.tick(20_000);
    held.release(n);
  }
  assert.ok(held.events * 20_000 > 30_000);
  const seen = await lookup.seen;
  const settled = seen.at(-1);
  assert.equal(settled?.type === 'settled' ? settled.error : 'not settled', null);
  assert.equal((await draftOn(factory, c.id)).draft.result.kind, 'explained');
});

function quotaGuest(answer: (signal: AbortSignal | null | undefined) => Promise<Response>) {
  const factory = newFactory();
  const asked = resolvers<void>();
  const auth = guestSecrets({ origin: 'http://127.0.0.1:9', grant: null, guestToken: 'guest-token-for-the-deadline-test' });
  const fetch: typeof globalThis.fetch = (_input, init) => {
    asked.resolve();
    return answer(init?.signal);
  };
  const { meng } = device({ factory, steps: freeRun(), prefs: () => QUOTA_PREFS, key: null, adapter: inProcessAdapter(), dictionary: null, fetch, auth, now: () => T0 });
  return { meng, factory, asked: asked.promise };
}
function pinging(): { body: ReadableStream<Uint8Array>; ping(): void } {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({ start: (opened) => { controller = opened; } });
  return { body, ping: () => controller?.enqueue(new TextEncoder().encode(': ping\n\n')) };
}

test('a quota request with no answer in 10 seconds is aborted, the draft stays open, and settled says offline', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal: AbortSignal | null | undefined;
  const { meng, factory, asked } = quotaGuest((given) => {
    signal = given;
    return new Promise(() => {});
  });
  const c = capture('ran');
  const lookup = tracked(meng.lookup(c));
  await asked;
  t.mock.timers.tick(9_999);
  await turns(20);
  assert.equal(lookup.over(), false, 'the request was given up before 10 seconds');
  t.mock.timers.tick(1);
  const settled = (await lookup.seen).at(-1);
  assert.equal(settled?.type === 'settled' ? settled.error?.code : null, 'offline');
  assert.equal(signal?.aborted, true, 'the request was not aborted at its deadline');
  assert.equal((await draftOn(factory, c.id)).status, 'open');
});

test('a quota stream silent for 30 seconds is cut and the draft stays open; a ping counts as a sign of life', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stream = pinging();
  const { meng, factory, asked } = quotaGuest(async () => new Response(stream.body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  const c = capture('ran');
  const lookup = tracked(meng.lookup(c));
  await asked;
  stream.ping();
  await turns(20);
  t.mock.timers.tick(20_000);
  stream.ping();
  await turns(20);
  t.mock.timers.tick(29_999);
  await turns(20);
  assert.equal(lookup.over(), false, 'the stream was cut though a ping came less than 30 seconds ago');
  t.mock.timers.tick(1);
  const settled = (await lookup.seen).at(-1);
  assert.equal(settled?.type === 'settled' ? settled.error?.code : null, 'offline');
  assert.equal((await draftOn(factory, c.id)).status, 'open');
});
