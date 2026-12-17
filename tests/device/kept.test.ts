import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { Capture, LookupId, PageRef, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 20_000 };
const KEPT = 2;
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/kept', title: 'Kept' };
const T0 = Date.now() as Timestamp;
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
function phone(server: TestServer, as: string, byok = false) {
  const fetch: typeof globalThis.fetch = async (input, init) => server.fetch(new Request(input, init));
  const auth = fakeAuthDriver({ fetch, as });
  const one = device({
    factory: newFactory(), steps: freeRun(), prefs: () => ({ ...(byok ? GUEST_PREFS : QUOTA_PREFS), backendUrl: server.origin }),
    key: byok ? 'sk-ant-kept-not-used' : null, adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch, now: () => Date.now() as Timestamp,
  });
  return one.meng;
}
async function lookUp(meng: Meng, c: Capture): Promise<void> {
  const last: ClientLookupEvent | { type: 'thrown'; error: string } | undefined = (await collect(meng.lookup(c))).at(-1);
  assert.equal(last?.type, 'settled', `the lookup ended with ${JSON.stringify(last)}`);
}
const held = async (meng: Meng): Promise<LookupId[]> =>
  (await meng.history({ cursor: null, limit: 50, hidden: 'include' })).items.map((item) => item.id).sort();
const ids = (sources: Capture[]): LookupId[] => sources.map((source) => source.id).sort();
const server = (): TestServer => inProcessServer({ env: { MENG_LOOKUPS_KEPT: String(KEPT) } });

describe('Test 36: the devices of an account hold only its newest lookups', () => {
  test(`a second device gets only the ${KEPT} newest, and the first drops the rest at its next sync`, HANG, async () => {
    const live = server();
    const first = phone(live, 'kept-a');
    assert.deepEqual(await first.account.signIn(), { status: 'signed_in' });
    const sources = ['ran', 'walked', 'jumped'].map(capture);
    for (const source of sources) {
      await lookUp(first, source);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await first.sync();
    assert.deepEqual(await held(first), ids(sources.slice(-KEPT)));
    const second = phone(live, 'kept-a');
    assert.deepEqual(await second.account.signIn(), { status: 'signed_in' });
    await second.sync();
    assert.deepEqual(await held(second), ids(sources.slice(-KEPT)));
    live.close();
  });

  test(`a guest who signs in with more than ${KEPT} lookups on the device keeps ${KEPT}`, HANG, async () => {
    const live = server();
    const guest = phone(live, 'kept-b', true);
    assert.equal((await guest.config()).lookupsKept, KEPT, 'GET /v1/config publishes the cap');
    const sources = ['ran', 'walked', 'jumped'].map(capture);
    for (const source of sources) await lookUp(guest, source);
    assert.deepEqual(await held(guest), ids(sources));
    assert.deepEqual(await guest.account.signIn(), { status: 'signed_in' });
    await guest.sync();
    assert.deepEqual(await held(guest), ids(sources.slice(-KEPT)));
    live.close();
  });
});
