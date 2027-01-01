import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Capture, PageRef, Timestamp } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import { FAKE_KMS_KEY } from '../fakes/sealer.ts';
import type { TestServer } from './steps.ts';
import { QUOTA_PREFS, collect, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/me', title: 'Me' };
let made = 0;
function capture(text: string): Capture {
  const at = Date.now() as Timestamp;
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((at + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: at,
  };
}

function options(server: TestServer, net: { offline: boolean } = { offline: false }, as = 'mira') {
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (net.offline) throw new TypeError('fault: fetch failed');
    sent.push(`${request.method} ${pathname}`);
    return server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as });
  const adapter = { ...inProcessAdapter(), check: async ({ apiKey }: { apiKey: string }) => (apiKey === 'good' ? 'ok' as const : 'key_rejected' as const) };
  const one = device({
    factory: newFactory(), steps: freeRun(), prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), key: null,
    adapter, dictionary: fakeDictionary(), auth, fetch,
  });
  return { ...one, auth, sent };
}

describe('Meng.account.me on the extension', () => {
  test('a guest gets the guest fund with the guest token, which it asks for once; a quota lookup then shows as used', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = options(server);
    const first = await meng.account.me();
    assert.deepEqual(first.principal, { kind: 'guest' });
    assert.deepEqual(first.funds.map(({ owner, used, resetsAt }) => [owner, used, resetsAt]), [['guest', 0, null]]);
    assert.ok((first.funds[0]?.limit ?? 0) > 0);
    assert.deepEqual(sent, ['POST /oauth/token', 'GET /v1/me']);
    await collect(meng.lookup(capture('ran')));
    const second = await meng.account.me();
    assert.ok((second.funds[0]?.used ?? 0) > 0, 'the quota lookup is not counted');
    assert.equal(sent.filter((line) => line === 'POST /oauth/token').length, 1, 'the guest token was asked for twice');
    server.close();
  });

  test('a signed-in device gets the account, its email and its daily fund, with the session token and no guest token', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = options(server, { offline: false }, 'linh');
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    sent.length = 0;
    const me = await meng.account.me();
    assert.deepEqual(me.principal, { kind: 'user', email: 'linh@example.test' });
    assert.deepEqual(me.funds.map(({ owner, used }) => [owner, used]), [['personal', 0]]);
    assert.ok((me.funds[0]?.resetsAt ?? 0) > Date.now(), 'a daily fund names when it opens again');
    assert.deepEqual(sent.filter((line) => line !== 'POST /oauth/token'), ['GET /v1/me']);
    server.close();
  });

  test('an expired session throws session_expired and sends nothing; a server that does not answer throws offline', HANG, async () => {
    const server = inProcessServer();
    const net = { offline: false };
    const { meng, sent, auth, opened } = options(server, net, 'quang');
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    net.offline = true;
    await assert.rejects(meng.account.me(), { code: 'offline' });
    net.offline = false;
    const { grant } = auth.held;
    assert.ok(grant !== null);
    await opened()?.session.expire(grant.user, grant.id);
    sent.length = 0;
    await assert.rejects(meng.account.me(), { code: 'session_expired' });
    assert.deepEqual(sent, []);
    server.close();
  });
});

describe('Meng.heldKey and Meng.group on the extension', () => {
  test('a guest is refused on the device, so no guest token is asked for; an account reads both with its session, and leaves a group', HANG, async () => {
    const server = inProcessServer({ env: { MENG_KMS_KEY: FAKE_KMS_KEY } });
    const { meng, sent } = options(server, { offline: false }, 'hoa');
    for (const ask of [meng.heldKey.status, meng.group.status, meng.group.leave]) await assert.rejects(ask(), { code: 'unauthenticated' });
    assert.deepEqual(sent, []);
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    sent.length = 0;
    const none = { led: null, joined: null, removed: null };
    assert.deepEqual(await meng.group.status(), none);
    assert.deepEqual(await meng.group.leave(), none);
    assert.equal((await meng.heldKey.status()).key, null);
    assert.deepEqual(sent, ['GET /v1/group', 'POST /v1/group/leave', 'GET /v1/held-key']);
    await assert.rejects(meng.heldKey.delete(), /not implemented/);
    server.close();
  });
});

describe('Meng.checkKey', () => {
  test('passes the vendor\'s verdict through, and a vendor the device has no adapter for is unreachable', HANG, async () => {
    const server = inProcessServer();
    const { meng } = options(server);
    assert.equal(await meng.checkKey('anthropic', 'good'), 'ok');
    assert.equal(await meng.checkKey('anthropic', 'bad'), 'key_rejected');
    assert.equal(await meng.checkKey('google', 'good'), 'unreachable');
    server.close();
  });
});
