import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newLookupId } from '@meng/domain';
import type { LookupId, Timestamp } from '@meng/domain';
import type { ProviderEvent } from '@meng/providers';
import { ProviderError } from '@meng/providers';
import type { Lane } from './kit.ts';
import { codeOf, guestToken, json, openLane, signIn } from './kit.ts';

const VIETNAMESE = 'Mọi người nói: "Nghe bạn tự tin hơn hẳn."';
async function* translated(): AsyncIterable<ProviderEvent> {
  yield { type: 'text', text: VIETNAMESE };
  yield { type: 'end', usage: { input: 300, output: 40, cacheRead: 0, cacheWrite: 0 }, stop: 'complete' };
}
const sentence = (lane: Lane, id: LookupId = newLookupId(lane.now as Timestamp)) =>
  ({ id, text: 'People say, "You sound more confident."', before: 'So it works.', after: '', title: 'How to speak' });
const translate = (lane: Lane, token?: string, body: unknown = sentence(lane), signal?: AbortSignal) => lane.send('POST', '/v1/translations', { token, body, signal });
const rowOf = (lane: Lane, id: LookupId) => lane.store.write((tx) => tx.ledger.entry(id));

describe('Test 54: translating a sentence of the subtitles, over HTTP', () => {
  test('a guest and a user each get a translation for three lookups, and the vault stays empty', async () => {
    const lane = openLane({ MENG_GUEST_UNITS_LIFETIME: '4' });
    lane.script = translated;
    const guest = await guestToken(lane);
    const answer = await translate(lane, guest);
    assert.match(answer.headers.get('content-type') ?? '', /json/);
    assert.deepEqual((await json(answer)).body, { translation: VIETNAMESE, payer: 'anonymous_pool' });
    assert.equal(await codeOf(translate(lane, guest)), 'anonymous_limit_reached');
    const { access } = await signIn(lane, 'alice');
    assert.deepEqual((await json(await translate(lane, access))).body, { translation: VIETNAMESE, payer: 'personal_quota' });
    const { body } = await json(await lane.send('GET', '/v1/lookups?hidden=include&limit=10', { token: access }));
    assert.deepEqual(body, { items: [], next: null });
    assert.equal(lane.calls, 2);
  });

  test('needs a token, an id that did not run and a server that is not stopping', async () => {
    const lane = openLane();
    lane.script = translated;
    assert.equal(await codeOf(translate(lane)), 'unauthenticated');
    const token = await guestToken(lane);
    const body = sentence(lane);
    assert.equal(await codeOf(translate(lane, token, body)), 'ok');
    assert.equal(await codeOf(translate(lane, token, body)), 'already_processed');
    await lane.app.drain(0);
    assert.equal(await codeOf(translate(lane, token)), 'shutting_down');
  });

  test('shares the 20 a minute of the lookups', async () => {
    const lane = openLane();
    lane.script = translated;
    const token = await guestToken(lane);
    for (let i = 0; i < 20; i++) assert.equal(await codeOf(translate(lane, token)), 'ok');
    assert.equal(await codeOf(translate(lane, token)), 'rate_limited');
  });

  test('an AI that cannot be reached is an error, and the same id may ask again', async () => {
    const lane = openLane();
    lane.script = async function* () { throw new ProviderError('provider_unavailable', true, 'fake: cut'); };
    const token = await guestToken(lane);
    const body = sentence(lane);
    assert.equal(await codeOf(translate(lane, token, body)), 'provider_unavailable');
    assert.equal(rowOf(lane, body.id), null);
    lane.script = translated;
    assert.equal(await codeOf(translate(lane, token, body)), 'ok');
  });

  test('an answer cut after its first words, blank ones too, keeps its units', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    for (const text of ['Mọi người', '\n\n']) {
      lane.script = async function* () {
        yield { type: 'text', text };
        throw new ProviderError('provider_unavailable', true, 'fake: cut');
      };
      const body = sentence(lane);
      assert.equal(await codeOf(translate(lane, token, body)), 'provider_unavailable');
      const row = rowOf(lane, body.id);
      assert.deepEqual([row?.outcome, row?.units], ['aborted', 3]);
    }
  });

  test('the drain waits for one that runs, and a reader who leaves cancels it', async () => {
    const lane = openLane();
    let asked = (): void => {};
    const called = new Promise<void>((resolve) => { asked = resolve; });
    lane.script = async function* (signal) {
      asked();
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      throw new Error('aborted');
    };
    const gone = new AbortController();
    const body = sentence(lane);
    const answer = translate(lane, await guestToken(lane), body, gone.signal);
    await called;
    const drained = lane.app.drain(5_000);
    gone.abort();
    await drained;
    const row = rowOf(lane, body.id);
    assert.deepEqual([row?.outcome, row?.units], ['aborted', 3]);
    await answer;
  });
});
