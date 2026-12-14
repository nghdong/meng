import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, StoredDraft } from '@meng/client/extension';
import type { Capture, PageRef, Timestamp } from '@meng/domain';
import { deriveKeys, newLookupId, pageKeyOf } from '@meng/domain';
import { CURRENT, buildPrompt, promptInputOf } from '@meng/prompt';
import { anthropicAt } from '@meng/providers';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import type { FakeAnthropic } from '../fakes/anthropic.ts';
import { fakeAnthropic } from '../fakes/anthropic.ts';
import type { Steps } from './steps.ts';
import { GUEST_PREFS, collect, device, fakeDictionary, freeRun, inThread, newFactory } from './steps.ts';

const KEY = 'sk-ant-test-device-key';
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
type Row = StoredDraft & { keys: unknown };
async function draftsOn(factory: IDBFactory): Promise<Map<string, Row>> {
  return new Map(((await dumpIdbStore(factory)).drafts ?? []).map(({ key, value }) => [String(key), value as Row]));
}
const settledOf = (events: Array<ClientLookupEvent | { type: 'thrown'; error: string }>) => {
  const last = events.at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last as Extract<ClientLookupEvent, { type: 'settled' }>;
};

let provider: FakeAnthropic;
let hanging: Server;
const held = new Set<Socket>();
let hangPort = 0;
let downPort = 0;
const realFetch = globalThis.fetch;
const sent: string[] = [];
before(async () => {
  provider = await fakeAnthropic({ delayMs: 2 });
  hanging = createServer((socket) => { held.add(socket); });
  await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', () => resolve()));
  hangPort = (hanging.address() as AddressInfo).port;
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()));
  downPort = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  globalThis.fetch = (input, init) => {
    sent.push(new Request(input, init).url);
    return realFetch(input, init);
  };
});
after(async () => {
  globalThis.fetch = realFetch;
  await provider.close();
  for (const socket of held) socket.destroy();
  await new Promise<void>((resolve) => hanging.close(() => resolve()));
});

function guest(options: { factory?: IDBFactory; steps?: Steps; prefs?: () => DevicePrefs; fetch?: typeof fetch } = {}) {
  const factory = options.factory ?? newFactory();
  const steps = options.steps ?? freeRun();
  const dictionary = fakeDictionary();
  const made = device({
    factory, steps, prefs: options.prefs ?? (() => ({ ...GUEST_PREFS, backendUrl: `http://127.0.0.1:${downPort}` })), key: KEY,
    adapter: anthropicAt(provider.url), dictionary, fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
  });
  return { ...made, factory, dictionary };
}

describe('Test 19: a guest BYOK lookup with the server down or hanging, on the first run', () => {
  for (const server of ['down', 'hang'] as const) {
    test(`server ${server}: the lookup settles, the draft survives a reopen and marks the page again, and no request reaches Meng`, HANG, async () => {
      sent.length = 0;
      const origin = `http://127.0.0.1:${server === 'down' ? downPort : hangPort}`;
      const steps = freeRun();
      const { meng, factory } = guest({ steps, prefs: () => ({ ...GUEST_PREFS, backendUrl: origin }) });
      assert.deepEqual(steps.labels, [], 'createMeng waited for a store or network call');
      assert.equal(Object.keys(await dumpIdbStore(factory)).length, 0, 'createMeng opened the database before the first operation');
      const c = capture('ran');
      const settled = settledOf(await collect(meng.lookup(c)));
      assert.equal(settled.item.answer?.kind === 'word' ? settled.item.answer.meaning : null, 'nghĩa của ran');
      assert.deepEqual(settled.item.at === 'device' ? [settled.item.draft, settled.item.receipt?.payer] : null, ['ready', 'byok']);
      assert.deepEqual(sent.filter((url) => url.startsWith(origin)), [], 'a request went to the Meng origin');
      assert.deepEqual(sent.map((url) => new URL(url).pathname), ['/v1/messages']);

      const reopened = await openIdbStore(factory);
      const marks = await reopened.reads.pageMarks(PAGE);
      assert.deepEqual(marks.marks.map((mark) => [mark.lookupId, mark.meaning]), [[c.id, 'nghĩa của ran']]);
      assert.deepEqual((await reopened.reads.history({ cursor: null, limit: 10, hidden: 'exclude' })).items.map((item) => item.id), [c.id]);
      reopened.close();
    });
  }
});

describe('Test 13, flow D', () => {
  test('the open draft is on disk before the provider is called', HANG, async () => {
    const factory = newFactory();
    const c = capture('ran');
    const seen: Array<string | undefined> = [];
    const steps = freeRun({ before: async (label) => { if (label.endsWith(':ai.send')) seen.push((await draftsOn(factory)).get(c.id)?.status); } });
    const { meng } = guest({ factory, steps });
    settledOf(await collect(meng.lookup(c)));
    assert.deepEqual(seen, ['open']);
  });

  test('the step after the provider\'s last event writes the ready draft, so a kill right after it leaves the answer on disk', HANG, async () => {
    const factory = newFactory();
    const c = capture('ran');
    const steps = freeRun({ crashAfter: 'drafts.finish' });
    const { meng } = guest({ factory, steps });
    const events: ClientLookupEvent[] = [];
    void (async () => { for await (const event of meng.lookup(c)) events.push(event); })();
    await steps.crashed;
    const main = steps.labels.filter((label) => !/:(local\.|dictionary\.)/.test(label));
    assert.deepEqual(main.slice(-2), ['main:ai.next', 'main:drafts.finish'], `the lookup did other work between the answer and the ready draft: ${main.join(' ')}`);
    assert.equal(events.some((event) => event.type === 'settled'), false);
    const reopened = await openIdbStore(factory);
    const item = await reopened.reads.item(c.id);
    assert.deepEqual(item?.at === 'device' ? [item.draft, item.answer?.kind === 'word' ? item.answer.meaning : null] : null, ['ready', 'nghĩa của ran']);
    reopened.close();
  });

  test('a kill right after the open draft leaves it on disk with its capture', HANG, async () => {
    const factory = newFactory();
    const c = capture('ran');
    const steps = freeRun({ crashAfter: 'drafts.open' });
    const { meng } = guest({ factory, steps });
    void collect(meng.lookup(c));
    await steps.crashed;
    const row = (await draftsOn(factory)).get(c.id);
    assert.deepEqual({ status: row?.status, text: row?.draft.capture.text, owner: row?.owner }, { status: 'open', text: 'ran', owner: 'guest' });
  });

  test('after a kill leaves an open draft, looking up the same place with no key a minute later gets a draft of its own, not the dead one, and a replay of it still says key_rejected', HANG, async () => {
    const factory = newFactory();
    const c = capture('ran');
    const steps = freeRun({ crashAfter: 'drafts.open' });
    const killed = guest({ factory, steps });
    void collect(killed.meng.lookup(c));
    await steps.crashed;
    killed.opened()?.close();
    const { meng } = device({
      factory, steps: freeRun(), prefs: () => ({ ...GUEST_PREFS, backendUrl: `http://127.0.0.1:${downPort}` }), key: null,
      adapter: anthropicAt(provider.url), dictionary: fakeDictionary(), fetch: (input, init) => globalThis.fetch(input, init), now: () => (T0 + 60_000) as Timestamp,
    });
    const next = { ...c, id: newLookupId((T0 + made++) as Timestamp) };
    const settled = settledOf(await collect(meng.lookup(next)));
    assert.deepEqual([settled.recalled, settled.item.id, settled.error?.code], [null, next.id, 'key_rejected']);
    assert.equal(settled.item.at === 'device' ? settled.item.draft : null, 'ready');
    const drafts = await draftsOn(factory);
    assert.deepEqual([drafts.get(c.id)?.status, drafts.get(next.id)?.status], ['open', 'ready']);

    const replayed = settledOf(await collect(meng.lookup({ ...c, id: newLookupId((T0 + made++) as Timestamp) })));
    assert.deepEqual([replayed.recalled, replayed.item.id, replayed.error?.code], ['replay', next.id, 'key_rejected'], 'a replay with no key hid that the key is missing');
  });

  test('two lookups at once each finish only their own draft, and a result arriving after a discard does not bring the draft back', HANG, async () => {
    const factory = newFactory();
    const first = capture('ran');
    const second = capture('walked');
    let discard: () => Promise<void> = async () => {};
    const steps = freeRun({ before: async (label) => { if (label === 'A:ai.next') await discard(); } });
    const { meng } = guest({ factory, steps });
    discard = () => meng.discard(first.id);
    const [a, b] = await Promise.all([inThread('A', () => collect(meng.lookup(first))), inThread('B', () => collect(meng.lookup(second)))]);
    const drafts = await draftsOn(factory);
    assert.equal(drafts.has(first.id), false, 'the late result recreated the discarded draft');
    assert.equal(settledOf(a).error?.code, 'not_found');
    const kept = drafts.get(second.id);
    assert.deepEqual([kept?.status, kept?.draft.result.kind === 'explained' && kept.draft.result.answer.kind === 'word' ? kept.draft.result.answer.meaning : null], ['ready', 'nghĩa của walked']);
    assert.equal(settledOf(b).item.id, second.id);
  });

  test('of two lookups at once, a discard of the first before its draft is written drops only the first: the second keeps its draft and its answer', HANG, async () => {
    const factory = newFactory();
    const first = capture('ran');
    const second = capture('walked');
    let b: ReturnType<typeof collect> = Promise.resolve([]);
    const steps = freeRun({
      before: async (label) => {
        if (label !== 'A:reads.recall') return;
        await meng.discard(first.id);
        await b;
      },
    });
    const { meng } = guest({ factory, steps });
    const a = inThread('A', () => collect(meng.lookup(first)));
    b = inThread('B', () => collect(meng.lookup(second)));
    const [dropped, kept] = [settledOf(await a), settledOf(await b)];
    const drafts = await draftsOn(factory);
    assert.deepEqual([dropped.item.id, dropped.error?.code, drafts.has(first.id)], [first.id, 'not_found', false]);
    assert.deepEqual([kept.item.id, kept.error, kept.item.answer?.kind === 'word' ? kept.item.answer.meaning : null], [second.id, null, 'nghĩa của walked']);
    assert.equal(drafts.get(second.id)?.status, 'ready');
  });
});

describe('a discard of a lookup that still runs wins at every point', () => {
  const POINTS = ['start', 'prefs', 'main:reads.recall', 'main:drafts.open', 'after main:drafts.open', 'main:ai.send', 'main:ai.next', 'main:drafts.finish', 'main:usage.push', 'main:reads.item', 'after main:reads.item'];
  const BEFORE_OPEN = new Set(['start', 'prefs', 'main:reads.recall']);
  const BEFORE_AI = new Set([...BEFORE_OPEN, 'main:drafts.open', 'after main:drafts.open']);
  const when = (point: string): string => (point === 'start' ? 'right after lookup is called, while the store opens'
    : point === 'prefs' ? 'while the preferences load' : point.startsWith('after ') ? `just as ${point.slice('after '.length)} returns, before the lookup goes on` : `just before ${point}`);
  const hooks = (point: string, discard: () => Promise<void>) => ({
    before: async (label: string) => { if (label === point) await discard(); },
    after: (label: string) => { if (`after ${label}` === point) queueMicrotask(() => void discard()); },
  });

  for (const point of POINTS) {
    test(`discarded ${when(point)}: no draft, no mark, no history item, and settled says not_found`, HANG, async () => {
      const factory = newFactory();
      const c = capture('ran');
      let meng: Meng | null = null;
      let discarding: Promise<void> | null = null;
      const discard = (): Promise<void> => (discarding ??= meng!.discard(c.id));
      const steps = freeRun(hooks(point, discard));
      const prefs = (): DevicePrefs => {
        if (point === 'prefs') void discard();
        return { ...GUEST_PREFS, backendUrl: `http://127.0.0.1:${downPort}` };
      };
      ({ meng } = guest({ factory, steps, prefs }));
      const pages: string[] = [];
      meng.onChange((notice) => { if (notice.pages !== 'all') pages.push(...notice.pages); });
      const calls = provider.requests.length;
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
      if (BEFORE_AI.has(point)) assert.equal(provider.requests.length - calls, 0, 'a lookup discarded before its AI call still called the provider');
      if (BEFORE_OPEN.has(point)) assert.deepEqual(pages, [], 'a lookup discarded before its draft was written wrote it');
    });
  }

  for (const step of ['drafts.open', 'reads.item']) {
    test(`discarded just as ${step} returns, while the discard's own delete still waits: the lookup deletes its draft itself before settled`, HANG, async () => {
      const factory = newFactory();
      const c = capture('ran');
      let meng: Meng | null = null;
      let release: () => void = () => {};
      const queued = new Promise<void>((resolve) => { release = resolve; });
      let discarding: Promise<void> | null = null;
      const steps = freeRun({
        before: async (label) => { if (label === 'popup:drafts.discard') await queued; },
        after: (label) => { if (label === `main:${step}`) queueMicrotask(() => { discarding = inThread('popup', () => meng!.discard(c.id)); }); },
      });
      ({ meng } = guest({ factory, steps }));
      const settled = settledOf(await collect(meng.lookup(c)));
      assert.equal(settled.error?.code, 'not_found');
      assert.equal((await draftsOn(factory)).has(c.id), false, 'the lookup settled while its discarded draft was still on disk');
      assert.ok(discarding !== null, `the discard at ${step} never ran`);
      release();
      await discarding;
    });
  }

  for (const point of ['start', 'after replay:reads.item']) {
    test(`a lookup that would replay the place, discarded ${point === 'start' ? 'right after lookup is called' : 'just as it reads the earlier lookup'}: settled says not_found instead of the replay, and the earlier lookup keeps its draft`, HANG, async () => {
      const factory = newFactory();
      const first = capture('ran');
      const second = { ...first, id: newLookupId((T0 + made++) as Timestamp) };
      let meng: Meng | null = null;
      let discarding: Promise<void> | null = null;
      const discard = (): Promise<void> => (discarding ??= meng!.discard(second.id));
      ({ meng } = guest({ factory, steps: freeRun(hooks(point, discard)) }));
      settledOf(await collect(meng.lookup(first)));
      const calls = provider.requests.length;
      const reading = inThread('replay', () => collect(meng!.lookup(second)));
      if (point === 'start') await discard();
      const settled = settledOf(await reading);
      assert.ok(discarding !== null, `the discard at ${point} never ran`);
      await discarding;
      assert.deepEqual([settled.item.id, settled.error?.code], [second.id, 'not_found']);
      assert.deepEqual([...(await draftsOn(factory)).keys()], [first.id]);
      assert.equal(provider.requests.length - calls, 0);
    });
  }
});

describe('Constraint 4, 9 and 15: what leaves the device on a guest BYOK lookup', () => {
  const tagOf = (text: string): string => {
    const tag = /<(page-[0-9a-f]{8})>/.exec(text)?.[1];
    assert.ok(tag !== undefined, `no page tag in ${JSON.stringify(text)}`);
    return tag;
  };

  test('the provider gets the prompt package buildPrompt makes for the capture, with no other field, and the key the device holds', HANG, async () => {
    const { meng } = guest();
    const c = capture('ran');
    const before = provider.requests.length;
    settledOf(await collect(meng.lookup(c)));
    const requests = provider.requests.slice(before);
    assert.deepEqual(requests.map((request) => [request.method, request.path, request.apiKey === KEY]), [['POST', '/v1/messages', true]]);
    const body = requests[0]!.body as { system: string };
    const keys = deriveKeys(c);
    const prompt = buildPrompt(CURRENT[keys.mode], promptInputOf(c, keys));
    const sameTag = (text: string): string => text.replaceAll(tagOf(prompt.system), tagOf(body.system));
    assert.deepEqual(body, {
      model: 'claude-haiku-5-5', max_tokens: prompt.maxTokens, stream: true, system: sameTag(prompt.system),
      messages: [{ role: 'user', content: sameTag(prompt.user) }], thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    });
  });

  test('with reportUsage off, the only request is the one to the provider: none to Meng, none elsewhere, none through the fetch createMeng was given', HANG, async () => {
    sent.length = 0;
    const throughMeng: string[] = [];
    const { meng } = guest({
      prefs: () => ({ ...GUEST_PREFS, backendUrl: `http://127.0.0.1:${downPort}`, reportUsage: false }),
      fetch: (input, init) => {
        throughMeng.push(new Request(input, init).url);
        return globalThis.fetch(input, init);
      },
    });
    settledOf(await collect(meng.lookup(capture('ran'))));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(throughMeng, []);
    assert.deepEqual(sent, [`${provider.url}/v1/messages`]);
  });
});

describe('flow D around the lookup', () => {
  test('with reportUsage on, each answered lookup queues one usage report; with it off, none', HANG, async () => {
    let prefs: DevicePrefs = { ...GUEST_PREFS, reportUsage: true };
    const { meng, factory } = guest({ prefs: () => prefs });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...prefs, reportUsage: false };
    await collect(meng.lookup(capture('walked')));
    assert.deepEqual(((await dumpIdbStore(factory)).usage ?? []).map(({ value }) => value), [{ provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 } }]);
  });

  test('preferences are read on every lookup: AI off for words gives a draft with no answer, and the dictionary event still comes', HANG, async () => {
    let prefs: DevicePrefs = GUEST_PREFS;
    const { meng, dictionary } = guest({ prefs: () => prefs });
    await collect(meng.lookup(capture('ran')));
    prefs = { ...GUEST_PREFS, aiForWords: false };
    sent.length = 0;
    const events = await collect(meng.lookup(capture('slept')));
    assert.deepEqual(events.map((event) => event.type), ['dictionary', 'settled']);
    const settled = settledOf(events);
    assert.deepEqual([settled.item.answer, settled.item.aiError, settled.error], [null, null, null]);
    assert.equal(sent.length, 0, 'AI off still called the provider');
    assert.equal(dictionary.calls, 2);
  });

  test('looking up the same place again replays the first lookup: no new draft and no second provider call', HANG, async () => {
    const { meng, factory } = guest();
    const first = capture('ran');
    await collect(meng.lookup(first));
    sent.length = 0;
    const settled = settledOf(await collect(meng.lookup({ ...first, id: newLookupId((T0 + made++) as Timestamp) })));
    assert.deepEqual([settled.recalled, settled.item.id], ['replay', first.id]);
    assert.equal(sent.length, 0);
    assert.equal((await draftsOn(factory)).size, 1);
  });

  test('with no key, a place with an answered lookup and a newer one that got no answer replays the answered one, as the page marks show it', HANG, async () => {
    const { meng, factory } = guest();
    const answered = capture('ran');
    await collect(meng.lookup(answered));
    const keyless = () => device({
      factory, steps: freeRun(), prefs: () => ({ ...GUEST_PREFS, backendUrl: `http://127.0.0.1:${downPort}` }), key: null,
      adapter: anthropicAt(provider.url), dictionary: fakeDictionary(), fetch: (input, init) => globalThis.fetch(input, init),
    }).meng;
    const failed = settledOf(await collect(keyless().lookup({ ...answered, id: newLookupId((T0 + made++) as Timestamp) }, { force: true })));
    assert.deepEqual([failed.item.answer, failed.error?.code], [null, 'key_rejected']);
    assert.equal((await draftsOn(factory)).get(failed.item.id)?.status, 'ready');

    const shown = keyless();
    const settled = settledOf(await collect(shown.lookup({ ...answered, id: newLookupId((T0 + made++) as Timestamp) })));
    assert.deepEqual([settled.recalled, settled.item.id, settled.error], ['replay', answered.id, null]);
    assert.deepEqual((await shown.pageMarks(PAGE)).marks.map((mark) => mark.lookupId), [answered.id]);
  });

  test('the lookup keeps going when its reader stops, and onChange names the page', HANG, async () => {
    const { meng, factory } = guest();
    const notices: unknown[] = [];
    meng.onChange((notice) => notices.push(notice));
    const c = capture('ran');
    for await (const event of meng.lookup(c)) if (event.type === 'section' || event.type === 'dictionary') break;
    for (let tries = 0; tries < 200 && (await draftsOn(factory)).get(c.id)?.status !== 'ready'; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await draftsOn(factory)).get(c.id)?.status, 'ready');
    assert.ok(notices.some((notice) => JSON.stringify(notice) === JSON.stringify({ pages: [pageKeyOf(PAGE)] })), `onChange never named the page: ${JSON.stringify(notices)}`);
  });
});
