import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, mock, test } from 'node:test';
import type { KeySealer } from '@meng/core/held';
import type { HeldKeyStatus, ProviderId, UserId } from '@meng/domain';
import { HELD_KEY } from '@meng/domain';
import { ProviderError } from '@meng/providers';
import { checkSealer, kmsSealer, parseConfig, run } from '@meng/server';
import type { Lane } from './kit.ts';
import { FAKE_KMS_KEY, ORIGIN, answer, capture, codeOf, env, events, fakeSealer, guestToken, json, openLane, signIn, webSignIn } from './kit.ts';

const ON = { MENG_KMS_KEY: FAKE_KMS_KEY, MENG_BACKUP_DAYS: '14' };
const secretEnding = (end: string): string => `sk-ant-api03-${'x'.repeat(80)}${end}`;
const SECRET = secretEnding('Lm4q');
const deposit = (secret = SECRET) => ({ provider: 'anthropic', model: 'claude-haiku-5-5', secret, capMicroUsd: HELD_KEY.defaultCap, mine: true });
const send = (lane: Lane, token: string, body: unknown = deposit(), peer?: string) => lane.send('POST', '/v1/held-key', { token, body, peer });
const statusOf = async (response: Response | Promise<Response>): Promise<HeldKeyStatus> => {
  const { status, body } = await json(await response);
  assert.equal(status, 200, JSON.stringify(body));
  return body as unknown as HeldKeyStatus;
};
const get = (lane: Lane, token: string) => statusOf(lane.send('GET', '/v1/held-key', { token }));
const features = async (lane: Lane) => ((await json(await lane.send('GET', '/v1/config'))).body.api as { features: string[] }).features;

describe('Test 45: keys held at Meng, over HTTP', () => {
  test('a server with no KMS key offers nothing', async () => {
    const lane = openLane();
    const { access } = await signIn(lane, 'alice');
    assert.deepEqual(await features(lane), ['reports', 'translations', 'say']);
    assert.equal(await codeOf(lane.send('GET', '/v1/held-key', { token: access })), 'not_found');
    assert.equal(await codeOf(send(lane, access)), 'not_found');
  });

  test('a key goes in, pays for lookups, and never comes out', async () => {
    const lane = openLane(ON);
    assert.deepEqual(await features(lane), ['reports', 'translations', 'say', 'held_key', 'groups']);
    const { access } = await signIn(lane, 'alice');
    const empty = await get(lane, access);
    assert.deepEqual(empty, { accepting: 'open', key: null, offers: [{ provider: 'anthropic', models: ['claude-haiku-5-5'] }], backupDays: 14 });
    const first = await send(lane, access);
    const text = await first.text();
    assert.ok(!text.includes(SECRET.slice(0, 40)), 'the answer holds the key');
    const { key } = JSON.parse(text) as HeldKeyStatus;
    assert.deepEqual([key?.hint, key?.state, key?.capMicroUsd, key?.lookups], ['Lm4q', 'ready', HELD_KEY.defaultCap, 0]);

    const lookup = await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    assert.equal(lookup.names.at(-1), 'done');
    assert.deepEqual(lane.apiKeys, [SECRET]);
    const after = await get(lane, access);
    assert.equal(after.key?.lookups, 1);
    assert.ok((after.key?.spentMicroUsd ?? 0) > 0);

    const files = ['', '-wal'].map((end) => { try { return readFileSync(lane.file + end).toString('latin1'); } catch { return ''; } }).join('');
    assert.ok(!files.includes(SECRET) && !files.includes(SECRET.slice(20)), 'the data file holds the key in the clear');
  });

  test('a guest cannot send one, and the webapp needs its own origin', async () => {
    const lane = openLane(ON);
    assert.equal(await codeOf(send(lane, await guestToken(lane))), 'unauthenticated');
    const cookie = await webSignIn(lane, 'alice');
    assert.equal(await codeOf(lane.send('POST', '/v1/held-key', { cookie, body: deposit() })), 'forbidden');
    assert.equal(await codeOf(lane.send('POST', '/v1/held-key', { cookie, body: deposit(), headers: { origin: ORIGIN } })), 'ok');
  });

  test('a session revoked in the webapp sends, changes and reads no key with what is left of its access token', async () => {
    const lane = openLane(ON);
    const thief = await signIn(lane, 'alice');
    const owner = await signIn(lane, 'alice');
    await statusOf(send(lane, owner.access));
    assert.equal((await lane.send('DELETE', `/v1/grants/${thief.grant}`, { token: owner.access })).status, 204);
    const tries = [
      send(lane, thief.access, deposit(secretEnding('Evil'))), lane.send('POST', '/v1/held-key/change', { token: thief.access, body: { paused: true } }),
      lane.send('DELETE', '/v1/held-key', { token: thief.access }), lane.send('GET', '/v1/held-key', { token: thief.access }),
    ];
    assert.deepEqual(await Promise.all(tries.map((one) => codeOf(one))), ['session_expired', 'session_expired', 'session_expired', 'session_expired']);
    const { key } = await get(lane, owner.access);
    assert.deepEqual([key?.hint, key?.state], ['Lm4q', 'ready']);
  });

  test('a session revoked while its request is still going sends no key either', async () => {
    const lane = openLane(ON);
    const owner = await signIn(lane, 'alice');
    const revoke = (grant: string) => lane.send('DELETE', `/v1/grants/${grant}`, { token: owner.access });

    for (const [path, whole] of [['/v1/held-key', deposit()], ['/v1/held-key/change', { paused: true }]] as const) {
      const slow = await signIn(lane, 'alice');
      const [head, tail] = [JSON.stringify(whole).slice(0, 8), JSON.stringify(whole).slice(8)].map((part) => new TextEncoder().encode(part));
      let finish = () => {};
      let reading = () => {};
      const started = new Promise<void>((resolve) => { reading = resolve; });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(head);
          finish = () => { controller.enqueue(tail); controller.close(); };
        },
        pull() { reading(); },
      }, { highWaterMark: 0 });
      const headers = { authorization: `Bearer ${slow.access}`, 'content-type': 'application/json' };
      const answered = lane.app.fetch(new Request(`https://meng.test${path}`, { method: 'POST', body, duplex: 'half', headers } as RequestInit), '203.0.113.1');
      await started;
      assert.equal((await revoke(slow.grant)).status, 204);
      finish();
      assert.equal(await codeOf(answered), 'session_expired', `${path}, revoked while the body was on its way`);
    }

    const late = await signIn(lane, 'alice');
    const seal = fakeSealer.seal;
    const sealing = mock.method(fakeSealer, 'seal', async (...args: Parameters<KeySealer['seal']>) => {
      assert.equal((await revoke(late.grant)).status, 204);
      return seal(...args);
    });
    const code = await codeOf(send(lane, late.access));
    sealing.mock.restore();
    assert.equal(code, 'session_expired', 'revoked while the key service worked');
    assert.equal((await get(lane, owner.access)).key, null);
  });

  test('refuses what is not an API key of a person, before any call to the vendor', async () => {
    const lane = openLane(ON);
    const bad: Array<[string, unknown, string]> = [
      ['an admin key', deposit(`sk-ant-admin01-${'x'.repeat(80)}`), 'invalid_request'],
      ['a token of a Claude subscription', deposit(`sk-ant-oat01-${'x'.repeat(80)}`), 'invalid_request'],
      ['an admin key of Claude Enterprise', deposit(`sk-ant-api01-${'x'.repeat(80)}`), 'invalid_request'],
      ['an admin key pasted with its name', deposit(`ANTHROPIC_API_KEY=sk-ant-admin01-${'x'.repeat(80)}`), 'invalid_request'],
      ['a text too short to be a key', deposit('sk-ant-usr-xxxx'), 'invalid_request'],
      ['a key with a line break', deposit(`${SECRET}\nx`), 'invalid_request'],
      ['another provider', { ...deposit(), provider: 'google' }, 'invalid_request'],
      ['a model Meng did not try', { ...deposit(), model: 'claude-opus-5-6' }, 'invalid_request'],
      ['a cap of its own', { ...deposit(), capMicroUsd: 1_000_000_000 }, 'invalid_request'],
      ['no word that it is theirs', { ...deposit(), mine: false }, 'invalid_request'],
      ['a key the vendor refuses', deposit(secretEnding('nope')), 'held_key_rejected'],
      ['a vendor that does not answer', deposit(secretEnding('away')), 'provider_unavailable'],
    ];
    for (const [index, [name, body, code]] of bad.entries()) {
      const { access } = await signIn(lane, `alice${index}`);
      const { body: answered } = await json(await send(lane, access, body, `198.51.100.${index}`));
      assert.equal((answered.error as { code: string }).code, code, name);
      assert.ok(!JSON.stringify(answered).includes('xxxx'), `${name}: the error repeats the key`);
      assert.equal((await get(lane, access)).key, null, name);
    }
  });

  test('takes any kind of key that the vendor takes, whatever it starts with, and asks the vendor before it keeps one', async () => {
    const lane = openLane(ON);
    for (const [index, prefix] of ['sk-ant-api03-', 'sk-ant-usr-', 'sk-ant-xyz01-', 'a-later-kind.'].entries()) {
      const { access } = await signIn(lane, `alice${index}`);
      assert.equal(await codeOf(send(lane, access, deposit(`${prefix}${'x'.repeat(48)}nope`), `198.51.100.${index}`)), 'held_key_rejected', prefix);
      assert.equal((await get(lane, access)).key, null, prefix);
      const { key } = await statusOf(send(lane, access, deposit(`${prefix}${'x'.repeat(48)}Lm4q`), `198.51.100.${index}`));
      assert.deepEqual([key?.hint, key?.state], ['Lm4q', 'ready'], prefix);
    }
  });

  test('trying keys is limited per account and per address', async () => {
    const lane = openLane(ON);
    const { access } = await signIn(lane, 'alice');
    for (let i = 0; i < 5; i++) assert.equal(await codeOf(send(lane, access, deposit(secretEnding('nope')), '203.0.113.1')), 'held_key_rejected');
    assert.equal(await codeOf(send(lane, access, deposit(), '203.0.113.2')), 'rate_limited');
    const codes: string[] = [];
    for (let who = 0; who < 5; who++) {
      const other = await signIn(lane, `other${who}`);
      for (let i = 0; i < 5; i++) codes.push(await codeOf(send(lane, other.access, deposit(secretEnding('nope')), '203.0.113.9')));
    }
    assert.deepEqual([codes.filter((code) => code === 'held_key_rejected').length, codes.filter((code) => code === 'rate_limited').length], [20, 5]);
  });

  test('its owner pauses it, changes its cap, and deletes it', async () => {
    const lane = openLane(ON);
    const { access } = await signIn(lane, 'alice');
    const change = (body: unknown) => lane.send('POST', '/v1/held-key/change', { token: access, body });
    assert.equal(await codeOf(change({ paused: true })), 'not_found');
    await statusOf(send(lane, access));
    assert.deepEqual([(await statusOf(change({ paused: true }))).key?.state, (await statusOf(change({ paused: false }))).key?.state], ['paused', 'ready']);
    assert.equal((await statusOf(change({ capMicroUsd: 5_000_000 }))).key?.capMicroUsd, 5_000_000);
    assert.equal(await codeOf(change({ capMicroUsd: 7 })), 'invalid_request');
    assert.equal((await statusOf(lane.send('DELETE', '/v1/held-key', { token: access }))).key, null);
    await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    assert.deepEqual(lane.apiKeys, ['test-key']);
  });

  test('the operator can stop new keys, stop every key, and set how many there are', async () => {
    const lane = openLane(ON);
    const alice = await signIn(lane, 'alice');
    await statusOf(send(lane, alice.access));
    const reopened = (extra: Record<string, string>) => openLane({ ...ON, ...extra, MENG_DB: lane.file });

    const closed = reopened({ MENG_HELD_KEYS: 'closed' });
    assert.equal(await codeOf(send(closed, (await signIn(closed, 'bob')).access)), 'held_keys_closed');
    assert.equal((await get(closed, alice.access)).key?.state, 'ready');

    const paused = reopened({ MENG_HELD_KEYS: 'paused' });
    const status = await get(paused, alice.access);
    assert.deepEqual([status.accepting, status.key?.state], ['closed', 'stopped']);
    await events(await paused.send('POST', '/v1/lookups', { token: alice.access, body: { capture: capture('went'), force: false } }));
    assert.deepEqual(paused.apiKeys, ['test-key']);

    const full = reopened({ MENG_HELD_KEYS_MAX: '1' });
    const bob = await signIn(full, 'bob');
    assert.equal((await get(full, bob.access)).accepting, 'full');
    assert.equal(await codeOf(send(full, bob.access)), 'held_keys_full');
    assert.equal(await codeOf(send(full, alice.access)), 'ok');
  });

  test('a key that does not open sends the lookup to the pool, rests nothing, and says so in the log without the key', async () => {
    const lane = openLane(ON);
    const { access, user } = await signIn(lane, 'alice');
    await statusOf(send(lane, access));
    const bob = await fakeSealer.seal(SECRET, { user: 'bob' as UserId, provider: 'anthropic' });
    lane.store.write((tx) => tx.held.put({ ...(tx.held.key(user as UserId) ?? assert.fail()), sealed: bob }));
    const log = mock.method(console, 'error', () => {});
    await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    const lines = log.mock.calls.map((call) => String(call.arguments[0]));
    log.mock.restore();
    assert.deepEqual(lane.apiKeys, ['test-key']);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^a held key did not open: /);
    assert.ok(!lines[0]?.includes('xxxx'));
    assert.equal((await get(lane, access)).key?.state, 'ready');
  });

  test('a held key with no money left hands the same lookup to the pool, and its owner sees why', async () => {
    const lane = openLane(ON);
    const { access } = await signIn(lane, 'alice');
    await statusOf(send(lane, access, deposit(secretEnding('poor'))));
    let calls = 0;
    lane.script = async function* () { calls++; yield* answer(); };
    const { last } = await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    assert.equal((last.outcome as { explained?: { receipt: { payer: string } } }).explained?.receipt.payer, 'personal_quota');
    assert.equal(calls, 1);
    const { key } = await get(lane, access);
    assert.deepEqual([key?.state, key?.trouble], ['resting', 'no_credit']);
  });

  test('a lookup that broke while streaming from the held key is not asked again', async () => {
    const lane = openLane(ON);
    const { access } = await signIn(lane, 'alice');
    await statusOf(send(lane, access));
    lane.script = async function* () { yield { type: 'text', text: 'Nghĩa: ch' }; throw new ProviderError('provider_unavailable', true, 'cut'); };
    const { last } = await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    assert.equal((last.outcome as { kind: string }).kind, 'unanswered');
    assert.deepEqual(lane.apiKeys, [SECRET]);
  });

  test('the admin page counts the keys and shows none', async () => {
    const lane = openLane({ ...ON, MENG_ADMIN_EMAILS: 'boss@example.com' });
    await statusOf(send(lane, (await signIn(lane, 'alice')).access));
    const answered = await lane.send('GET', '/v1/admin/overview?range=day', { cookie: await webSignIn(lane, 'boss') });
    const text = await answered.text();
    assert.deepEqual((JSON.parse(text) as { heldKeys: unknown }).heldKeys, { total: 1, paused: 0, resting: 0, groups: 0 });
    assert.ok(!text.includes('Lm4q'));
    const plain = openLane({ MENG_ADMIN_EMAILS: 'boss@example.com' });
    const { body } = await json(await plain.send('GET', '/v1/admin/overview?range=day', { cookie: await webSignIn(plain, 'boss') }));
    assert.equal(body.heldKeys, null);
  });

  test('the same key does not go in for a second account, whose own key still does', async () => {
    const lane = openLane(ON);
    const [alice, bob] = [(await signIn(lane, 'alice')).access, (await signIn(lane, 'bob')).access];
    await statusOf(send(lane, alice));
    assert.equal(await codeOf(send(lane, bob)), 'held_key_taken');
    assert.equal((await get(lane, bob)).key, null);
    assert.equal((await statusOf(send(lane, bob, deposit(secretEnding('Bob1'))))).key?.hint, 'Bob1');
    assert.equal((await statusOf(send(lane, alice))).key?.hint, 'Lm4q');
  });

  test('meng held-keys delete removes the key of one owner', async () => {
    const lane = openLane(ON);
    const [alice, bob] = [(await signIn(lane, 'alice')).access, (await signIn(lane, 'bob')).access];
    await statusOf(send(lane, alice));
    await statusOf(send(lane, bob, deposit(secretEnding('Bob1'))));
    const log = mock.method(console, 'log', () => {});
    const error = mock.method(console, 'error', () => {});
    const remove = (email: string) => run(['held-keys', 'delete', email], { MENG_DB: lane.file });
    const codes = [await remove('Alice@example.com'), await remove('alice@example.com'), await run(['held-keys', 'delete'], { MENG_DB: lane.file })];
    log.mock.restore();
    error.mock.restore();
    assert.deepEqual(codes, [0, 1, 2]);
    assert.deepEqual([(await get(lane, alice)).key, (await get(lane, bob)).key?.hint], [null, 'Bob1']);
  });

  test('meng held-keys lists the owners and pauses every key', async () => {
    const lane = openLane(ON);
    const { access } = await signIn(lane, 'alice');
    await statusOf(send(lane, access));
    const log = mock.method(console, 'log', () => {});
    const error = mock.method(console, 'error', () => {});
    const codes = [await run(['held-keys', 'owners'], { MENG_DB: lane.file }), await run(['held-keys', 'pause-all'], { MENG_DB: lane.file }), await run(['held-keys'], { MENG_DB: lane.file })];
    const lines = log.mock.calls.map((call) => String(call.arguments[0]));
    log.mock.restore();
    error.mock.restore();
    assert.deepEqual(codes, [0, 0, 2]);
    assert.ok(lines.some((line) => line.startsWith('alice@example.com\t…Lm4q\t-\t')), lines.join('\n'));
    assert.ok(lines.some((line) => line.startsWith('paused 1 held keys')));
    const { key } = await get(lane, access);
    assert.deepEqual([key?.state, key?.pausedBy], ['paused', 'operator']);
  });
});

describe('Test 45: the configuration of held keys', () => {
  test('is off without a KMS key, and refuses values it does not know', () => {
    assert.equal(parseConfig(env()).held, null);
    assert.deepEqual(parseConfig(env({ MENG_KMS_KEY: FAKE_KMS_KEY })).held, { kmsKey: FAKE_KMS_KEY, mode: 'open', max: 100, backupDays: null });
    assert.throws(() => parseConfig(env({ MENG_KMS_KEY: 'my-key' })), /MENG_KMS_KEY must be/);
    assert.throws(() => parseConfig(env({ ...ON, MENG_HELD_KEYS: 'of' })), /MENG_HELD_KEYS must be one of/);
  });
  test('a server told to hold keys but given no way to seal them does not start', async () => {
    const { createApp, memoryRateLimiter } = await import('@meng/server');
    const lane = openLane(ON);
    const clock = { now: () => lane.now as never };
    assert.throws(() => createApp({ config: lane.config, store: lane.store, providers: { anthropic: undefined }, clock, rateLimiter: memoryRateLimiter(clock), idp: { authorizeUrl: () => '', identify: async () => assert.fail() } }), /no way to seal/);
  });
});

describe('Test 45: sealing with Cloud KMS', () => {
  const OWNER = { user: 'u1' as UserId, provider: 'anthropic' as ProviderId };
  interface Asked { url: string; redirect: RequestRedirect | undefined; headers: Record<string, string>; body: Record<string, string> }
  function cloud(answers: { token?: () => Response; kms?: (asked: Asked) => Response } = {}): { sealer: KeySealer; asked: Asked[] } {
    const asked: Asked[] = [];
    const transport = (async (input: string | URL | Request, init?: RequestInit) => {
      const one: Asked = { url: String(input), redirect: init?.redirect, headers: init?.headers as Record<string, string>, body: init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, string> };
      asked.push(one);
      if (one.url.startsWith('http://metadata.google.internal/')) return answers.token?.() ?? Response.json({ access_token: 'vm-token', expires_in: 3600 });
      if (answers.kms !== undefined) return answers.kms(one);
      const { plaintext, ciphertext, additionalAuthenticatedData: aad } = one.body;
      return one.url.endsWith(':encrypt') ? Response.json({ ciphertext: Buffer.from(JSON.stringify([aad, plaintext])).toString('base64') })
        : ((): Response => { const [sealedFor, text] = JSON.parse(Buffer.from(ciphertext ?? '', 'base64').toString()) as [string, string]; return sealedFor === aad ? Response.json({ plaintext: text }) : new Response('{}', { status: 400 }); })();
    }) as typeof fetch;
    return { sealer: kmsSealer(FAKE_KMS_KEY, transport), asked };
  }

  test('sends the key only to KMS, as the VM, bound to its owner, and asks for one token', async () => {
    const { sealer, asked } = cloud();
    const sealed = await sealer.seal(SECRET, OWNER);
    assert.equal(await sealer.open(sealed, OWNER), SECRET);
    await assert.rejects(sealer.open(sealed, { ...OWNER, user: 'u2' as UserId }), /answered 400/);
    assert.deepEqual(asked.map((one) => one.url.replace(/^.*(computeMetadata|cryptoKeys)/, '$1')), [
      'computeMetadata/v1/instance/service-accounts/default/token', 'cryptoKeys/held-keys:encrypt', 'cryptoKeys/held-keys:decrypt', 'cryptoKeys/held-keys:decrypt',
    ]);
    assert.equal(asked[0]?.headers['metadata-flavor'], 'Google');
    assert.equal(asked[1]?.headers.authorization, 'Bearer vm-token');
  });
  test('the check at start says what is wrong with the KMS key, and nothing when it works', async () => {
    assert.equal(await checkSealer({ sealer: cloud().sealer, providers: {} }), null);
    assert.equal(await checkSealer({ sealer: cloud({ kms: () => new Response('', { status: 403 }) }).sealer, providers: {} }), 'Cloud KMS encrypt answered 403');
  });
  test('an error of KMS holds its status and nothing of its answer', async () => {
    const { sealer } = cloud({ kms: () => new Response(`no: ${SECRET}`, { status: 403 }) });
    await assert.rejects(sealer.seal(SECRET, OWNER), { message: 'Cloud KMS encrypt answered 403' });
  });
  test('an answer that is not JSON is not quoted either', async () => {
    const broken = () => new Response(`${SECRET} {`, { status: 200 });
    await assert.rejects(cloud({ kms: broken }).sealer.seal(SECRET, OWNER), { message: 'Cloud KMS encrypt answered something other than JSON' });
    await assert.rejects(cloud({ token: broken }).sealer.seal(SECRET, OWNER), { message: 'the metadata server answered something other than JSON' });
  });
  test('neither the VM\'s token nor a key follows a redirect', async () => {
    const { sealer, asked } = cloud();
    await sealer.open(await sealer.seal(SECRET, OWNER), OWNER);
    assert.deepEqual(asked.map((one) => one.redirect), ['error', 'error', 'error']);
  });
  test('a token KMS refuses is asked for again', async () => {
    let refuse = true;
    const { sealer, asked } = cloud({ kms: () => (refuse ? new Response('', { status: 401 }) : Response.json({ ciphertext: 'AAAA' })) });
    await assert.rejects(sealer.seal(SECRET, OWNER), /401/);
    refuse = false;
    await sealer.seal(SECRET, OWNER);
    assert.equal(asked.filter((one) => one.url.includes('computeMetadata')).length, 2);
  });
});
