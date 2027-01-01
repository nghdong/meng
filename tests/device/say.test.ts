import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { DevicePrefs, StoredDraft } from '@meng/client/extension';
import type { Capture, PageRef, RemoteConfig, Timestamp, UserId } from '@meng/domain';
import { SAY_FEATURE, SAY_URL, newLookupId, saidOf } from '@meng/domain';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 15_000 };
const QUICK: PageRef = { kind: 'web', url: 'meng:quick', title: 'Tra nhanh' };
const T0 = Date.now() as Timestamp;
let made = 0;
function capture(text: string, page: PageRef = QUICK, sentence = text): Capture {
  return { id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: '', after: '' }, page, anchor: null, capturedAt: T0 };
}
const say = (text: string): Capture => capture(text, { ...QUICK, url: SAY_URL.phrase }, '');

type Settled = Extract<ClientLookupEvent, { type: 'settled' }>;
async function lookUp(meng: Meng, c: Capture, options: Parameters<Meng['lookup']>[1] = {}): Promise<Settled> {
  const last = (await collect(meng.lookup(c, options))).at(-1);
  assert.ok(last?.type === 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last;
}
type Before = (path: string, server: TestServer, request: Request) => Promise<Response | null>;
function open(prefs: DevicePrefs = QUOTA_PREFS, before: Before = async () => null) {
  const server = inProcessServer();
  const factory = newFactory();
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    sent.push(path);
    return await before(path, server, request) ?? server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as: 'say' });
  const adapter = inProcessAdapter();
  const dictionary = fakeDictionary();
  const { meng } = device({ factory, steps: freeRun(), prefs: () => ({ ...prefs, backendUrl: server.origin }), key: 'sk-ant-say', adapter, dictionary, auth, fetch });
  const signIn = async (): Promise<UserId> => {
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    return auth.held.grant!.user;
  };
  const rows = async () => {
    const dump = await dumpIdbStore(factory);
    return { drafts: (dump.drafts ?? []).map(({ value }) => value as StoredDraft), lookups: (dump.lookups ?? []).length, words: (dump.words ?? []).length, dictionary: (dump.dictionary ?? []).length };
  };
  const vault = (user: UserId) => server.store.read.changedSince(user, 0 as never, 1000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));
  return { meng, server, adapter, sent, signIn, rows, vault };
}
const NOTHING = { drafts: [], lookups: 0, words: 0, dictionary: 0 };
/** The config of a server from before the feature, whose strict codec refuses `save`. */
const older: Before = async (path, server, request) => {
  if (path !== '/v1/config') return null;
  const config = await (await server.fetch(request)).json() as RemoteConfig;
  return Response.json({ ...config, api: { ...config.api, features: config.api.features.filter((one) => one !== SAY_FEATURE) } });
};

describe('Test 58: a lookup that is only shown, on the device', () => {
  for (const [who, prefs] of [['the quota', QUOTA_PREFS], ['the key of the device', GUEST_PREFS]] as const) {
    test(`it answers on ${who}, for a guest and a signed-in person, and leaves nothing on the device or in the vault`, HANG, async () => {
      const { meng, adapter, signIn, rows, vault } = open(prefs);
      for (const signedIn of [false, true]) {
        const user = signedIn ? await signIn() : null;
        const word = capture('honest', QUICK, "She's honest.");
        const settled = await lookUp(meng, word, { save: false });
        assert.deepEqual([settled.error, settled.item?.answer?.kind, settled.item?.id], [null, 'word', word.id]);
        assert.deepEqual(await rows(), NOTHING);
        assert.equal(await meng.kept(word), null);
        if (user !== null) assert.deepEqual(vault(user), []);
      }
      assert.equal(adapter.calls, prefs === GUEST_PREFS ? 2 : 0);
    });
  }

  test('a word the device already has answers it with no new call, and the kept lookup stays', HANG, async () => {
    const { meng, adapter, rows } = open(GUEST_PREFS);
    const saved = capture('honest', QUICK, "She's honest.");
    await lookUp(meng, saved);
    const shown = await lookUp(meng, capture('honest', QUICK, "She's honest."), { save: false });
    assert.deepEqual([shown.recalled, shown.item?.id, adapter.calls], ['replay', saved.id, 1]);
    assert.equal((await rows()).drafts.length, 1);
  });

  test('keeping it saves the answer it was shown with and its dictionary entry, with no new AI call, and taking it out removes it', HANG, async () => {
    const { meng, signIn, sent, vault } = open();
    const user = await signIn();
    const word = capture('honest', QUICK, "She's honest.");
    const shown = (await lookUp(meng, word, { save: false })).item!.answer!;
    const asked = sent.filter((path) => path === '/v1/lookups').length;
    await meng.keep(word, { from: word.id, answer: shown });
    assert.equal(await meng.kept(capture('honest', QUICK, "She's honest.")), word.id, 'asked about by its place, not by its id');
    const [kept, ...others] = vault(user);
    assert.deepEqual([kept?.id, kept?.answer?.kind, others.length], [word.id, 'word', 0]);
    assert.equal(sent.filter((path) => path === '/v1/lookups').length, asked);
    assert.equal((await meng.entryOf(word))?.translation, 'dịch honest');
    await meng.discard(word.id);
    await meng.sync();
    assert.equal(await meng.kept(word), null);
    assert.deepEqual(vault(user), []);
  });

  test('a way to say something is kept as a word with what the answer said about it, and the question stays in the history alone', HANG, async () => {
    const { meng, signIn, vault } = open();
    const user = await signIn();
    const question = say('thật thà');
    const answer = (await lookUp(meng, question)).item!.answer!;
    assert.ok(answer.kind === 'passage', JSON.stringify(answer));
    const way = saidOf(answer.translation, answer.sections).ways[0]!;
    assert.equal(way.text, 'honest');
    const history = async () => (await meng.history({ cursor: null, limit: 10, hidden: 'include' })).items.map((item) => [item.text, item.mode]);
    assert.deepEqual(await history(), [['thật thà', 'passage']]);
    const word = capture('honest', QUICK, 'She is honest.');
    await meng.keep(word, { from: question.id, way });
    const kept = vault(user).find((lookup) => lookup.id === word.id);
    assert.ok(kept?.mode === 'word' && kept.answer?.kind === 'word', JSON.stringify(kept));
    assert.equal(kept.answer.meaning, way.meaning ?? way.use);
    assert.deepEqual((await history()).sort(), [['honest', 'word'], ['thật thà', 'passage']]);
  });
});

describe('Test 58: a server that does not know it yet', () => {
  test('Vietnamese text and a lookup that is only shown say the server is too old, and nothing is sent or kept', HANG, async () => {
    const { meng, sent, rows } = open(QUOTA_PREFS, older);
    for (const settled of [await lookUp(meng, say('thật thà')), await lookUp(meng, capture('honest'), { save: false })]) assert.equal(settled.error?.code, 'server_too_old');
    assert.equal(sent.includes('/v1/lookups'), false);
    assert.deepEqual(await rows(), NOTHING);
    assert.equal((await lookUp(meng, capture('honest'))).error, null, 'an English lookup goes on as before');
  });

  test('a config read before the server was updated is read once more before the lookup is refused', HANG, async () => {
    let updated = false;
    const { meng } = open(QUOTA_PREFS, async (path, server, request) => (updated ? null : older(path, server, request)));
    await meng.config();
    updated = true;
    assert.equal((await lookUp(meng, say('thật thà'))).error, null);
  });

  test('with no network the lookup says so, and the text can be asked again', HANG, async () => {
    const { meng, rows } = open(QUOTA_PREFS, async () => { throw new TypeError('fault: fetch failed'); });
    assert.equal((await lookUp(meng, say('thật thà'))).error?.code, 'offline');
    assert.deepEqual((await rows()).drafts, []);
  });
});
