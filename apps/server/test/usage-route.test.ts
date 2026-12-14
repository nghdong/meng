import assert from 'node:assert/strict';
import { test } from 'node:test';
import { T0, codeOf, guestToken, json, openLane, signIn } from './kit.ts';

const DAY = new Date(T0).toISOString().slice(0, 10);
const report = (model: string, input: number) => ({ provider: 'anthropic', model, usage: { input, output: 12, cacheRead: 0, cacheWrite: 0 } });

test('POST /v1/usage adds a guest batch into the day counter through recordGuestUsage and answers 204, with no ledger row', { timeout: 10_000 }, async () => {
  const lane = openLane();
  const token = await guestToken(lane);
  const response = await lane.send('POST', '/v1/usage', { token, body: { entries: [report('claude-haiku-5-5', 40), report('claude-haiku-5-5', 60), report('made-up-model', 5)] } });
  assert.deepEqual([response.status, await response.text()], [204, '']);
  const rows = lane.store.read.usage(DAY).map(({ payer, model, lookups, usage }) => [payer, model, lookups, usage.input]).sort();
  assert.deepEqual(rows, [['byok', 'claude-haiku-5-5', 2, 100], ['byok', 'other', 1, 5]]);
  assert.equal(lane.calls, 0);
});

test('a batch the codec refuses records nothing', { timeout: 10_000 }, async () => {
  const lane = openLane();
  const token = await guestToken(lane);
  assert.equal(await codeOf(lane.send('POST', '/v1/usage', { token, body: { entries: [{ ...report('claude-haiku-5-5', 40), lookupId: 'x' }] } })), 'invalid_request');
  assert.equal(await codeOf(lane.send('POST', '/v1/usage', { body: { entries: [report('claude-haiku-5-5', 40)] } })), 'unauthenticated');
  assert.deepEqual(lane.store.read.usage(DAY), []);
});

test('POST /v1/usage takes guest tokens only: a user token gets 403 forbidden and adds nothing to the day counter', { timeout: 10_000 }, async () => {
  const lane = openLane();
  const { access } = await signIn(lane, 'alice');
  const { status, body } = await json(await lane.send('POST', '/v1/usage', { token: access, body: { entries: [report('claude-haiku-5-5', 40)] } }));
  assert.deepEqual([status, (body.error as { code?: string } | undefined)?.code], [403, 'forbidden']);
  assert.deepEqual(lane.store.read.usage(DAY), []);
  assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: access })), 'ok');
});
