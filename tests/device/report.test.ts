import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReportDraft } from '@meng/domain';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { TestServer } from './steps.ts';
import { QUOTA_PREFS, device, fakeDictionary, freeRun, inProcessAdapter, inProcessServer, newFactory } from './steps.ts';

const HANG = { timeout: 10_000 };
const DRAFT: ReportDraft = { kind: 'bug', message: 'Popup không hiện', replyTo: null, details: [{ key: 'meng', value: '0.2.1' }], images: [] };

function options(server: TestServer, net: { offline: boolean; missing?: boolean } = { offline: false }, as = 'mira') {
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (net.offline) throw new TypeError('fault: fetch failed');
    sent.push(`${request.method} ${pathname}`);
    if (net.missing === true && pathname.startsWith('/v1/reports')) {
      return new Response(JSON.stringify({ error: { code: 'not_found', message: 'no such route' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    return server.fetch(request);
  };
  const auth = fakeAuthDriver({ fetch, as });
  const one = device({
    factory: newFactory(), steps: freeRun(), prefs: () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), key: null,
    adapter: inProcessAdapter(), dictionary: fakeDictionary(), auth, fetch,
  });
  return { ...one, auth, sent };
}

describe('Meng.report on the extension', () => {
  test('a guest sends a report with a guest token and deletes it with the same token', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = options(server);
    const receipt = await meng.report(DRAFT);
    assert.match(receipt.id, /^M-[0-9A-Z]{6}$/);
    assert.deepEqual(sent, ['POST /oauth/token', 'POST /v1/reports']);
    await meng.withdrawReport(receipt.id);
    await assert.rejects(meng.withdrawReport(receipt.id), { code: 'not_found' });
    server.close();
  });

  test('a signed-in device sends with the session token and asks for no guest token', HANG, async () => {
    const server = inProcessServer();
    const { meng, sent } = options(server, { offline: false }, 'linh');
    assert.deepEqual(await meng.account.signIn(), { status: 'signed_in' });
    sent.length = 0;
    await meng.report({ ...DRAFT, replyTo: 'linh@example.test' });
    assert.deepEqual(sent, ['POST /v1/reports']);
    server.close();
  });

  test('no network gives offline, and a server without the route gives server_too_old', HANG, async () => {
    const server = inProcessServer();
    await assert.rejects(options(server, { offline: true }).meng.report(DRAFT), { code: 'offline' });
    await assert.rejects(options(server, { offline: false, missing: true }).meng.report(DRAFT), { code: 'server_too_old' });
    server.close();
  });
});
