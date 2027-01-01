import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { DevicePrefs } from '@meng/client/extension';
import type { SentenceDraft, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { anthropicAt } from '@meng/providers';
import { dumpIdbStore } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { FakeAnthropic } from '../fakes/anthropic.ts';
import { fakeAnthropic } from '../fakes/anthropic.ts';
import type { TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, device, fakeDictionary, freeRun, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
let made = 0;
const draft = (): SentenceDraft =>
  ({ id: newLookupId((Date.now() + made++) as Timestamp), text: 'The dog ran home.', before: 'It was late.', after: 'We slept.', title: 'A dog' });

let provider: FakeAnthropic;
before(async () => { provider = await fakeAnthropic(); });
after(async () => { await provider.close(); });

function options(server: TestServer, { prefs = QUOTA_PREFS, as = 'mira', keyAt = provider.url, answer }: { prefs?: DevicePrefs; as?: string; keyAt?: string; answer?: (path: string) => Response | null } = {}) {
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    sent.push(`${request.method} ${pathname}`);
    return answer?.(pathname) ?? server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as });
  const factory = newFactory();
  const one = device({
    factory, steps: freeRun(), prefs: () => ({ ...prefs, backendUrl: server.origin }), key: prefs.byok.length > 0 ? 'sk-ant-test-device-key' : null,
    adapter: anthropicAt(keyAt), dictionary: fakeDictionary(), auth, fetch,
  });
  return { ...one, factory, sent };
}
const refusal = (status: number, code: string) => (path: string): Response | null =>
  (path === '/v1/translations' ? new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { 'content-type': 'application/json' } }) : null);

describe('Test 55: Meng.translate on the extension', () => {
  test('a guest and a signed-in reader are paid for by the server, and the device keeps no lookup', HANG, async () => {
    const server = inProcessServer();
    const guest = options(server);
    const given = await guest.meng.translate(draft());
    assert.equal(given.payer, 'anonymous_pool');
    assert.ok(given.translation.length > 0);
    assert.deepEqual(guest.sent, ['POST /oauth/token', 'POST /v1/translations']);
    assert.deepEqual((await dumpIdbStore(guest.factory)).drafts ?? [], []);
    const user = options(server, { as: 'linh' });
    await user.meng.account.signIn();
    user.sent.length = 0;
    assert.equal((await user.meng.translate(draft())).payer, 'personal_quota');
    assert.deepEqual(user.sent, ['POST /v1/translations']);
    server.close();
  });

  test('a key saved on the device pays by itself: the sentence goes to the vendor, never to Meng, and holds no address', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent, factory } = options(server, { prefs: GUEST_PREFS });
    provider.requests.length = 0;
    const given = await meng.translate(draft());
    assert.equal(given.payer, 'byok');
    assert.equal(provider.requests.length, 1);
    const body = JSON.stringify(provider.requests[0]!.body);
    for (const part of ['The dog ran home.', 'It was late.', 'We slept.', 'A dog']) assert.ok(body.includes(part), part);
    assert.doesNotMatch(body, /https?:/);
    assert.ok(!sent.includes('POST /v1/translations'));
    assert.equal((await dumpIdbStore(factory)).usage?.length, 1, 'a guest\'s token counts wait to be sent, as after a lookup');
    server.close();
  });

  test('a saved key that fails never falls back to the quota', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = options(server, { prefs: GUEST_PREFS, keyAt: 'http://127.0.0.1:9' });
    await assert.rejects(meng.translate(draft()), { code: 'provider_unavailable' });
    assert.deepEqual(sent, []);
    server.close();
  });

  test('the server\'s refusal comes back as its code, and a server without the route is too old', HANG, async () => {
    const server = inProcessServer();
    await assert.rejects(options(server, { answer: refusal(429, 'anonymous_limit_reached') }).meng.translate(draft()), { code: 'anonymous_limit_reached' });
    await assert.rejects(options(server, { answer: refusal(404, 'not_found') }).meng.translate(draft()), { code: 'server_too_old' });
    server.close();
  });
});
