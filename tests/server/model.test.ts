import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Capture, LookupId, Timestamp } from '@meng/domain';
import { createApp, memoryRateLimiter, parseConfig } from '@meng/server';
import { openSqliteStore } from '@meng/store-sqlite';
import { fakeGoogle } from '../fakes/google.ts';
import { fakeProvider } from '../fakes/provider.ts';

const NOW = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
const capture: Capture = {
  id: '0190a0b0-0000-7000-8000-000000000001' as LookupId, text: 'ran',
  context: { sentence: 'The dog ran home.', paragraph: 'The dog ran home.', before: 'The dog ', after: ' home.' },
  page: { kind: 'web', url: 'https://example.com/a', title: 'A' }, anchor: null, capturedAt: NOW,
};

async function providerRequests(env: Record<string, string>): Promise<Array<{ model: string; effort: string }>> {
  const config = parseConfig({
    MENG_PUBLIC_URL: 'https://meng.test', MENG_DB: join(mkdtempSync(join(tmpdir(), 'meng-model-')), 'meng.sqlite'), MENG_SIGNING_KEY: 'k'.repeat(40),
    GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', MENG_TRUSTED_PROXY_HOPS: '0', MENG_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop',
    ANTHROPIC_API_KEY: 'test-key', MENG_PROJECT_UNITS_PER_MONTH: '100000', ...env,
  });
  const provider = fakeProvider({ delayMs: 0, log: () => {} });
  const clock = { now: () => NOW };
  const store = openSqliteStore(config.dbFile);
  const app = createApp({ config, store, providers: { anthropic: provider }, clock, rateLimiter: memoryRateLimiter(clock), idp: fakeGoogle() });
  const send = (path: string, body: unknown, token?: string) => app.fetch(new Request(`https://meng.test${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
  }), '198.51.100.7');
  const { access_token: token } = await (await send('/oauth/token', { grant_type: 'urn:meng:grant:guest' })).json() as { access_token: string };
  const stream = await (await send('/v1/lookups', { capture, force: false }, token)).text();
  assert.match(stream, /event: done/);
  store.close();
  return provider.requests;
}

describe('the model that reaches the provider (Constraint 13)', () => {
  test('with the default config, createApp sends Haiku 5.5 at low effort', async () => {
    assert.deepEqual(await providerRequests({}), [{ model: 'claude-haiku-5-5', effort: 'low' }]);
  });

  test('with MENG_MODEL set, createApp sends that model at low effort', async () => {
    assert.deepEqual(await providerRequests({ MENG_MODEL: 'claude-test-model' }), [{ model: 'claude-test-model', effort: 'low' }]);
  });
});
