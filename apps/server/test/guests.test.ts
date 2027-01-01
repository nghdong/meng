import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SAY_URL, newLookupId } from '@meng/domain';
import type { Timestamp } from '@meng/domain';
import { ProviderError } from '@meng/providers';
import type { Lane } from './kit.ts';
import { PEER, answer, capture, codeOf, events, guestToken, json, openLane, signIn } from './kit.ts';

const OTHER = '203.0.113.9';
const TOMORROW = Date.UTC(2026, 10, 23);
const PASSAGE = 'the dog ran all the way home';
const pool = (units: number, percent: number, extra: Record<string, string> = {}): Lane =>
  openLane({ MENG_GUEST_POOL_UNITS_PER_DAY: String(units), MENG_GUEST_NETWORK_PERCENT: String(percent), ...extra });
interface Ended { kind: string; error?: { code: string; retryAt?: number } }
async function look(lane: Lane, token: string, peer = PEER, text = 'ran'): Promise<Ended> {
  const { last } = await events(await lane.send('POST', '/v1/lookups', { token, peer, body: { capture: capture(text), force: false } }));
  return last.outcome as Ended;
}
const newcomer = async (lane: Lane, peer = PEER, text = 'ran') => {
  const { kind, error } = await look(lane, await guestToken(lane, peer), peer, text);
  return error?.code ?? kind;
};
const translate = async (lane: Lane, peer = PEER) => codeOf(lane.send('POST', '/v1/translations', {
  token: await guestToken(lane, peer), peer, body: { id: newLookupId(lane.now as Timestamp), text: 'You sound more confident.', before: '', after: '', title: 'How to speak' },
}));
/** How many words this network gets before it is refused, with a new token every 20 so that no other limit answers first. */
async function takeAll(lane: Lane, peer: string, most = Number.POSITIVE_INFINITY): Promise<number> {
  let token = '';
  for (let taken = 0; ; taken++) {
    if (taken === most) return taken;
    if (taken % 20 === 0) token = await guestToken(lane, peer);
    const { kind, error } = await look(lane, token, peer);
    if (kind !== 'answered') {
      assert.equal(error?.code, 'anonymous_limit_reached');
      return taken;
    }
  }
}

describe('Test 59: the free lookups of one network', () => {
  test('a new token brings no more of them, another network and an account are not held back, and the next day starts again', async () => {
    const lane = pool(30, 10);
    const first = await guestToken(lane);
    for (let n = 0; n < 3; n++) assert.equal((await look(lane, first)).kind, 'answered');
    const refused = await look(lane, await guestToken(lane));
    assert.deepEqual([refused.kind, refused.error?.code, refused.error?.retryAt], ['unanswered', 'anonymous_limit_reached', TOMORROW]);
    assert.equal(lane.calls, 3);
    assert.equal(await newcomer(lane, OTHER), 'answered');
    assert.equal((await look(lane, (await signIn(lane, 'alice')).access)).kind, 'answered');
    lane.now = TOMORROW;
    assert.equal(await newcomer(lane), 'answered');
  });

  test('the share shrinks as others use the pool, and a newcomer still has all 30 after ten networks took all they could', async () => {
    const lane = pool(2000, 20);
    const taken: number[] = [];
    for (let n = 1; n <= 10; n++) taken.push(await takeAll(lane, `192.0.2.${n}`));
    assert.deepEqual(taken.slice(0, 4), [400, 320, 256, 204]);
    assert.equal(await takeAll(lane, OTHER, 30), 30);
    assert.equal(await newcomer(lane, '192.0.2.1'), 'anonymous_limit_reached');
  });

  test('Vietnamese words to say in English take one unit of the share, a sentence three', async () => {
    const lane = pool(50, 10);
    const say = async (shape: 'phrase' | 'sentence', text: string) => {
      const asked = { ...capture(text), page: { kind: 'web', url: SAY_URL[shape], title: 'Meng' } };
      const { last } = await events(await lane.send('POST', '/v1/lookups', { token: await guestToken(lane), body: { capture: asked, force: false } }));
      const { kind, error } = last.outcome as Ended;
      return error?.code ?? kind;
    };
    assert.equal(await say('sentence', 'mai mình gặp nhau nhé'), 'answered');
    assert.equal(await say('sentence', 'mai mình gặp nhau nhé'), 'anonymous_limit_reached');
    assert.equal(await say('phrase', 'mình xin nghỉ phép'), 'answered');
    assert.equal(await say('phrase', 'mình xin nghỉ phép'), 'answered');
    assert.equal(await say('phrase', 'mình xin nghỉ phép'), 'anonymous_limit_reached');
  });

  test('a passage and a translation take three units each, and a word still fits where they do not', async () => {
    const lane = pool(50, 10);
    assert.equal(await newcomer(lane, PEER, PASSAGE), 'answered');
    assert.equal(await newcomer(lane, PEER, PASSAGE), 'anonymous_limit_reached');
    assert.equal(await translate(lane), 'anonymous_limit_reached');
    assert.equal(await newcomer(lane), 'answered');
    assert.equal(await newcomer(lane), 'answered');
    assert.equal(await newcomer(lane), 'anonymous_limit_reached');
  });

  test('only what went to the AI counts: not a guest out of units, not a call the AI never took', async () => {
    const lane = pool(30, 10, { MENG_GUEST_UNITS_LIFETIME: '1' });
    const spent = await guestToken(lane);
    assert.equal((await look(lane, spent)).kind, 'answered');
    for (let n = 0; n < 5; n++) assert.equal((await look(lane, spent)).error?.code, 'anonymous_limit_reached');
    lane.script = async function* () { throw new ProviderError('provider_unavailable', false, 'fake: no connection'); };
    for (let n = 0; n < 5; n++) assert.equal(await newcomer(lane), 'provider_unavailable');
    const roomy = pool(30, 10);
    roomy.script = lane.script;
    for (let n = 0; n < 5; n++) assert.equal(await translate(roomy), 'provider_unavailable');
    lane.script = answer;
    assert.equal(await newcomer(lane), 'answered');
    assert.equal(await newcomer(lane), 'answered');
    assert.equal(await newcomer(lane), 'anonymous_limit_reached');
  });

  test('units given back after midnight do not come off the new day', async () => {
    const lane = pool(30, 10);
    lane.now = TOMORROW - 1_000;
    let fail = (): void => {};
    const failed = new Promise<void>((resolve) => { fail = resolve; });
    let asked = 0;
    let allAsked = (): void => {};
    const waiting = new Promise<void>((resolve) => { allAsked = resolve; });
    lane.script = async function* () {
      if (++asked === 3) allAsked();
      await failed;
      throw new ProviderError('provider_unavailable', false, 'fake: no connection');
    };
    const late = [newcomer(lane), newcomer(lane), newcomer(lane)];
    await waiting;
    lane.now = TOMORROW;
    lane.script = answer;
    assert.equal(await takeAll(lane, PEER), 3);
    fail();
    assert.deepEqual(await Promise.all(late), ['provider_unavailable', 'provider_unavailable', 'provider_unavailable']);
    assert.equal(await takeAll(lane, PEER), 0);
  });

  test('lookups sent together never share the last unit', async () => {
    const lane = pool(10, 10);
    assert.deepEqual((await Promise.all([newcomer(lane), newcomer(lane), newcomer(lane)])).sort(), ['anonymous_limit_reached', 'anonymous_limit_reached', 'answered']);
  });

  test('IPv6: a /64 is one network, and a /48 takes one and a half shares', async () => {
    const lane = pool(20, 20);
    const ask = (peer: string) => newcomer(lane, peer);
    for (let n = 1; n <= 4; n++) assert.equal(await ask(`2001:db8:1:1::${n}`), 'answered');
    assert.equal(await ask('2001:db8:1:1::5'), 'anonymous_limit_reached');
    assert.deepEqual([await ask('2001:db8:1:2::1'), await ask('2001:db8:1:3::1'), await ask('2001:db8:1:4::1')], ['answered', 'answered', 'anonymous_limit_reached']);
    assert.equal(await ask('2001:db8:2:1::1'), 'answered');
  });

  test('at 100 percent nothing but the pool holds', async () => {
    assert.equal(await takeAll(pool(50, 100), PEER), 50);
  });

  test('the share is not in the public config', async () => {
    const lane = pool(1000, 87);
    assert.equal(lane.config.project?.guestNetworkPercent, 87);
    assert.doesNotMatch(JSON.stringify((await json(await lane.send('GET', '/v1/config'))).body), /87|etwork/);
  });
});
