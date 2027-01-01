import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ExplainPort } from '@meng/core';
import type { Timestamp } from '@meng/domain';
import { HELD_KEY } from '@meng/domain';
import type { ProviderEvent } from '@meng/providers';
import { ProviderError } from '@meng/providers';
import type { LookupOutage } from '@meng/server';
import { LookupAlarm, cloudLogTeller, parseConfig } from '@meng/server';
import type { Lane } from './kit.ts';
import { FAKE_KMS_KEY, T0, answer, capture, env, events, guestToken, openLane, signIn } from './kit.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LOG = 'projects/fake/logs/meng-alert';
const failing = (code: 'key_rejected' | 'provider_refused' | 'provider_unavailable', spent = false) =>
  async function* (): AsyncIterable<ProviderEvent> { throw new ProviderError(code, false, 'fake', spent); };
const refused = failing('key_rejected');
const down = failing('provider_unavailable');

function watched(extra: Record<string, string> = {}): { lane: Lane; told: LookupOutage[] } {
  const told: LookupOutage[] = [];
  return { lane: openLane({ MENG_PERSONAL_UNITS_PER_DAY: '1000', ...extra }, undefined, async (outage) => { told.push(outage); }), told };
}
/** One lookup after another, `apart` from each other. */
async function look(lane: Lane, token: string, times: number, apart = MINUTE): Promise<void> {
  for (let i = 0; i < times; i++) {
    await events(await lane.send('POST', '/v1/lookups', { token, body: { capture: capture(), force: true } }));
    lane.now += apart;
  }
}

describe('Test 57: the operator hears when lookups on Meng\'s own key stop working', () => {
  test('a key the vendor refuses, or one with no money, is told at the third failure in a row', async () => {
    for (const [script, problem] of [[refused, 'key_rejected'], [failing('provider_refused', true), 'no_credit']] as const) {
      const { lane, told } = watched();
      const token = await guestToken(lane);
      lane.script = script;
      await look(lane, token, 2, 1000);
      assert.deepEqual(told, []);
      await look(lane, token, 1, 1000);
      assert.deepEqual(told, [{ problem, failures: 3, since: T0 }]);
    }
  });

  test('a vendor that is down is told once it failed for five minutes, and an answer in between starts over', async () => {
    const { lane, told } = watched();
    const token = await guestToken(lane);
    lane.script = down;
    await look(lane, token, 5);
    lane.script = answer;
    await look(lane, token, 1);
    lane.script = down;
    await look(lane, token, 5);
    assert.deepEqual(told, []);
    await look(lane, token, 1);
    assert.deepEqual(told, [{ problem: 'provider_unavailable', failures: 6, since: T0 + 6 * MINUTE }]);
  });

  test('one outage is told once, then once a day, and a new one right after it waits for an hour', async () => {
    const { lane, told } = watched();
    const token = await guestToken(lane);
    lane.script = refused;
    await look(lane, token, 26, HOUR);
    assert.equal(told.length, 1);
    await look(lane, token, 1);
    assert.equal(told.length, 2);
    lane.script = answer;
    await look(lane, token, 1);
    lane.script = refused;
    const before = lane.now;
    await look(lane, token, 3);
    assert.equal(told.length, 2);
    lane.now += HOUR;
    await look(lane, token, 1);
    assert.deepEqual(told.at(-1), { problem: 'key_rejected', failures: 4, since: before });
  });

  test('no reminder comes while nobody looks up, since the vendor may be back', async () => {
    const told: LookupOutage[] = [];
    let now = T0;
    const alarm = new LookupAlarm({ clock: { now: () => now as Timestamp }, tell: async (outage) => { told.push(outage); }, hasKey: true });
    const fail = alarm.watch(async function* () { yield { type: 'failed', code: 'provider_unavailable', sent: false }; });
    const lookUp = async (): Promise<void> => {
      for await (const event of fail({ signal: new AbortController().signal } as Parameters<ExplainPort>[0])) assert.equal(event.type, 'failed');
    };
    for (let i = 0; i < 3; i++, now += 3 * MINUTE) await lookUp();
    for (let passed = 0; passed < 73 * HOUR; passed += 5 * MINUTE, now += 5 * MINUTE) await alarm.check();
    assert.equal(told.length, 1);
    await lookUp();
    assert.equal(told.length, 2);
  });

  test('a quota that ran out is not told', async () => {
    const { lane, told } = watched({ MENG_GUEST_UNITS_LIFETIME: '1' });
    const token = await guestToken(lane);
    await look(lane, token, 8, HOUR);
    assert.equal(lane.calls, 1);
    assert.deepEqual(told, []);
  });

  test('a held key that fails is not told, and says nothing for or against Meng\'s own', async () => {
    const { lane, told } = watched({ MENG_KMS_KEY: FAKE_KMS_KEY });
    const { access } = await signIn(lane, 'alice');
    const secret = `sk-ant-api03-${'x'.repeat(80)}Good`;
    assert.equal((await lane.send('POST', '/v1/held-key', { token: access, body: { provider: 'anthropic', model: 'claude-haiku-5-5', secret, capMicroUsd: HELD_KEY.defaultCap, mine: true } })).status, 200);
    lane.script = refused;
    lane.apiKeys = [];
    await look(lane, access, 1);
    assert.deepEqual(lane.apiKeys, [secret, 'test-key']);
    await look(lane, await guestToken(lane), 1);
    assert.deepEqual(told, []);
    lane.script = answer;
    lane.now += 2 * HELD_KEY.restMs;
    const again = (await signIn(lane, 'alice')).access;
    await look(lane, again, 1);
    assert.equal(lane.apiKeys.at(-1), secret);
    lane.script = refused;
    await look(lane, await guestToken(lane), 1);
    assert.equal(told.length, 1);
  });

  test('a sentence of the subtitles counts like a lookup', async () => {
    const { lane, told } = watched();
    const token = await guestToken(lane);
    lane.script = refused;
    for (let i = 0; i < 3; i++) await lane.send('POST', '/v1/translations', { token, body: { id: capture().id, text: 'So it works.', before: '', after: '', title: '' } });
    assert.equal(told.length, 1);
  });

  test('a caller who leaves is no failure, a deadline that passes is', async () => {
    const told: LookupOutage[] = [];
    let now = T0;
    const alarm = new LookupAlarm({ clock: { now: () => now as Timestamp }, tell: async (outage) => { told.push(outage); }, hasKey: true });
    const cut: ExplainPort = async function* ({ signal }) {
      if (!signal.aborted) await new Promise((resolve) => { signal.addEventListener('abort', resolve); });
      yield { type: 'failed', code: 'provider_unavailable', sent: true };
    };
    const run = async (signal: AbortSignal): Promise<void> => {
      for (let i = 0; i < 4; i++) {
        for await (const event of alarm.watch(cut)({ signal } as Parameters<ExplainPort>[0])) assert.equal(event.type, 'failed');
        now += 2 * MINUTE;
      }
    };
    await run(AbortSignal.any([AbortSignal.abort(), AbortSignal.timeout(MINUTE)]));
    assert.deepEqual(told, []);
    await run(AbortSignal.any([new AbortController().signal, AbortSignal.timeout(1)]));
    assert.equal(told.length, 1);
  });

  test('a server with no key says so at its start and once a day, and tries again when the message did not get through', async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const told: LookupOutage[] = [];
    let now = T0;
    let broken = true;
    const alarm = new LookupAlarm({
      clock: { now: () => now as Timestamp }, hasKey: false,
      tell: async (outage) => { if (broken) throw new Error('Cloud Logging answered 503'); told.push(outage); },
    });
    await alarm.check();
    assert.match(String(logged.mock.calls[0]?.arguments[0]), /no_key.*answered 503/);
    broken = false;
    for (let passed = 0; passed < 25 * HOUR; passed += 5 * MINUTE) {
      now += 5 * MINUTE;
      await alarm.check();
    }
    assert.deepEqual(told, [{ problem: 'no_key', failures: 0, since: T0 }, { problem: 'no_key', failures: 0, since: T0 }]);
  });
});

describe('cloudLogTeller', () => {
  const OUTAGE: LookupOutage = { problem: 'key_rejected', failures: 3, since: T0 as Timestamp };
  function cloud(status = 200): { transport: typeof fetch; asked: Array<{ url: string; init?: RequestInit }> } {
    const asked: Array<{ url: string; init?: RequestInit }> = [];
    return { asked, transport: (async (input: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(input), init });
      return asked.length === 1 ? Response.json({ access_token: 'vm-token', expires_in: 3600 }) : new Response('{}', { status });
    }) as typeof fetch };
  }

  test('writes one error to the log, as the VM, with nothing about any person', async () => {
    const { transport, asked } = cloud();
    await cloudLogTeller(LOG, transport)(OUTAGE);
    assert.equal(asked[1]?.url, 'https://logging.googleapis.com/v2/entries:write');
    assert.equal((asked[1].init?.headers as Record<string, string>).authorization, 'Bearer vm-token');
    assert.deepEqual(JSON.parse(String(asked[1].init?.body)), {
      logName: LOG, resource: { type: 'global' },
      entries: [{ severity: 'ERROR', jsonPayload: { problem: 'key_rejected', failures: 3, since: '2026-11-22T10:00:00.000Z' } }],
    });
  });
  test('a log that refuses is an error, so the alarm tries again', async () => {
    await assert.rejects(cloudLogTeller(LOG, cloud(403).transport)(OUTAGE), /answered 403/);
  });
  test('MENG_ALERT_LOG is off by default and must name a log', () => {
    assert.equal(parseConfig(env()).alertLog, null);
    assert.equal(parseConfig(env({ MENG_ALERT_LOG: LOG })).alertLog, LOG);
    assert.throws(() => parseConfig(env({ MENG_ALERT_LOG: 'meng-alert' })), /MENG_ALERT_LOG/);
  });
});
