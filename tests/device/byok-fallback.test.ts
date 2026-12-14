import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClientLookupEvent } from '@meng/client';
import type { ByokChoice, DevicePrefs, PrefsDriver } from '@meng/client/extension';
import { createMeng } from '@meng/client/extension';
import type { ProviderId, TokenUsage } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { ProviderError, anthropicAdapter, googleAdapter } from '@meng/providers';
import { openIdbStore } from '@meng/store-idb';
import { capture } from '../../packages/store-idb/test/fixtures.ts';
import { GUEST_PREFS, collect, guestSecrets, newFactory } from './steps.ts';

const USAGE: TokenUsage = { input: 30, output: 10, cacheRead: 0, cacheWrite: 0 };
const ANSWER = 'Nghĩa: chạy\nTừ gốc: run\nGiải thích: quá khứ.\nDịch câu: Con chó chạy về nhà.';
type Script = () => AsyncIterable<ProviderEvent>;
const answers: Script = async function* () {
  yield { type: 'text', text: ANSWER };
  yield { type: 'end', usage: USAGE, stop: 'complete' };
};
const rejects: Script = async function* () { throw new ProviderError('key_rejected', false, 'bad key'); };
const busy: Script = async function* () { throw new ProviderError('provider_unavailable', false, 'HTTP 429'); };
const breaksMidway: Script = async function* () {
  yield { type: 'text', text: 'Nghĩa: ch' };
  throw new ProviderError('provider_unavailable', true, 'cut');
};

function lane(order: ProviderId[], scripts: Partial<Record<ProviderId, Script>>, keys: Partial<Record<ProviderId, string>>) {
  const calls: Array<{ provider: ProviderId; apiKey: string }> = [];
  const adapter = (base: ProviderAdapter, script: Script): ProviderAdapter => ({
    ...base,
    stream: (_request, { apiKey }) => {
      calls.push({ provider: base.id, apiKey });
      return script();
    },
  });
  const providers: Partial<Record<ProviderId, ProviderAdapter>> = {};
  if (scripts.anthropic !== undefined) providers.anthropic = adapter(anthropicAdapter, scripts.anthropic);
  if (scripts.google !== undefined) providers.google = adapter(googleAdapter, scripts.google);
  const byok: ByokChoice[] = order.map((provider) => ({ provider, model: null }));
  const prefs: DevicePrefs = { ...GUEST_PREFS, byok, reportUsage: false };
  const driver: PrefsDriver = {
    read: async () => prefs,
    byokKey: async (provider) => keys[provider] ?? null,
    config: { read: async () => null, write: async () => {} },
  };
  const meng = createMeng({ store: () => openIdbStore(newFactory()), auth: guestSecrets(), prefs: driver, dictionary: null, providers });
  return { meng, calls };
}
const fallbacks = (events: Array<ClientLookupEvent | { type: 'thrown' }>) => events.filter((event) => event.type === 'fallback');
const settledOf = (events: Array<ClientLookupEvent | { type: 'thrown' }>) => {
  const last = events.at(-1);
  assert.ok(last?.type === 'settled', `the lookup ended with ${JSON.stringify(last)}`);
  return last;
};
const KEYS = { anthropic: 'sk-ant-a', google: 'g-key' };

describe('BYOK with two keys, tried in the user order', () => {
  test('a key refused before any text hands the lookup to the next key, says so once, and the receipt names the provider that answered', async () => {
    const { meng, calls } = lane(['anthropic', 'google'], { anthropic: rejects, google: answers }, KEYS);
    const events = await collect(meng.lookup(capture('ran')));
    assert.deepEqual(fallbacks(events), [{ type: 'fallback', from: 'anthropic', to: 'google', code: 'key_rejected' }]);
    const settled = settledOf(events);
    assert.equal(settled.error, null);
    assert.deepEqual([settled.item.receipt?.payer, settled.item.receipt?.provider, settled.item.receipt?.model], ['byok', 'google', googleAdapter.defaultModel]);
    assert.deepEqual(calls, [{ provider: 'anthropic', apiKey: 'sk-ant-a' }, { provider: 'google', apiKey: 'g-key' }]);
  });

  test('the order is the user order: Gemini first means Anthropic is never called when Gemini answers', async () => {
    const { meng, calls } = lane(['google', 'anthropic'], { anthropic: answers, google: answers }, KEYS);
    const events = await collect(meng.lookup(capture('ran')));
    assert.deepEqual(fallbacks(events), []);
    assert.equal(settledOf(events).item.receipt?.provider, 'google');
    assert.deepEqual(calls.map((call) => call.provider), ['google']);
  });

  test('a key that fails after text arrived ends the lookup there, so an answer never mixes two providers', async () => {
    const { meng, calls } = lane(['anthropic', 'google'], { anthropic: breaksMidway, google: answers }, KEYS);
    const events = await collect(meng.lookup(capture('ran')));
    assert.deepEqual(fallbacks(events), [{ type: 'fallback', from: 'anthropic', to: null, code: 'provider_unavailable' }]);
    assert.equal(settledOf(events).error?.code, 'provider_unavailable');
    assert.deepEqual(calls.map((call) => call.provider), ['anthropic']);
  });

  test('when every key fails, the lookup ends with the last key error, after one note per handover and one that no key is left', async () => {
    const { meng, calls } = lane(['anthropic', 'google'], { anthropic: rejects, google: busy }, KEYS);
    const events = await collect(meng.lookup(capture('ran')));
    assert.deepEqual(fallbacks(events).map((event) => event.type === 'fallback' && [event.from, event.to]), [['anthropic', 'google'], ['google', null]]);
    assert.deepEqual(calls.map((call) => call.provider), ['anthropic', 'google'], 'the Meng quota is not used by itself');
    const settled = settledOf(events);
    assert.equal(settled.error?.code, 'provider_unavailable');
    assert.equal(settled.item.answer, null);
  });

  test('a provider in the order with no saved key is skipped without a note', async () => {
    const { meng, calls } = lane(['google', 'anthropic'], { anthropic: answers, google: answers }, { anthropic: 'sk-ant-a' });
    const events = await collect(meng.lookup(capture('ran')));
    assert.deepEqual(fallbacks(events), []);
    assert.equal(settledOf(events).item.receipt?.provider, 'anthropic');
    assert.deepEqual(calls.map((call) => call.provider), ['anthropic']);
  });

  test('an order with no usable key at all asks the user to fix the key, as before', async () => {
    const { meng, calls } = lane(['anthropic'], { anthropic: answers }, {});
    const events = await collect(meng.lookup(capture('ran')));
    assert.equal(settledOf(events).error?.code, 'key_rejected');
    assert.deepEqual(calls, []);
  });

  test('payer quota skips the saved keys: the popup asks for it after every key failed', async () => {
    const { meng, calls } = lane(['anthropic', 'google'], { anthropic: answers, google: answers }, KEYS);
    const events = await collect(meng.lookup(capture('ran'), { payer: 'quota' }));
    assert.deepEqual(calls, [], 'no key was used');
    assert.deepEqual(fallbacks(events), []);
    assert.ok(settledOf(events).item.receipt?.payer !== 'byok');
  });
});
