import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PageRef, UserId } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import type { RateBucket } from '@meng/server';
import { RATE_LIMITS, clientAddress, listen } from '@meng/server';
import { BATCH } from '@meng/wire';
import type { Lane } from './kit.ts';
import { answer, capture, codeOf, dictionaryOf, events, guestToken, json, lookupOf, openLane, putEntities, ruleOf, signIn } from './kit.ts';

const lookup = (lane: Lane, token: string, body: unknown = { capture: capture(), force: false }) => lane.send('POST', '/v1/lookups', { token, body });
const IGNORE_RULES = 200_000;

async function pastCap(bucket: RateBucket, hit: (n: number) => Promise<Response>): Promise<{ refusedBefore: number; last: string; retryAt: unknown }> {
  let refusedBefore = 0;
  for (let n = 0; n < RATE_LIMITS[bucket].max; n++) {
    const response = await hit(n);
    if (response.status === 429) refusedBefore++;
    await response.body?.cancel();
  }
  const { body } = await json(await hit(RATE_LIMITS[bucket].max));
  const error = body.error as { code: string; retryAt?: unknown };
  return { refusedBefore, last: error.code, retryAt: error.retryAt };
}

describe('sizes', () => {
  test('a body over 1 MiB gets too_large, counted while reading and from Content-Length', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const over = 'x'.repeat(BATCH.bodyBytes + 1);
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token, raw: over })), 'too_large');
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token, raw: '{}', headers: { 'content-length': String(BATCH.bodyBytes + 1) } })), 'too_large');
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token, raw: 'x'.repeat(BATCH.bodyBytes) })), 'invalid_request');
    assert.equal(lane.calls, 0);
  });

  test('over a real socket, a client still uploading an oversize body reads the 413, not a reset', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const { server, port } = await listen(lane.app, 0, '127.0.0.1');
    try {
      const over = 'x'.repeat(BATCH.bodyBytes + 1);
      for (let n = 0; n < RATE_LIMITS.lookup.max - 1; n++) {
        const sized = await fetch(`http://127.0.0.1:${port}/v1/lookups`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: over });
        assert.deepEqual([sized.status, await codeOf(Promise.resolve(sized))], [413, 'too_large']);
      }
      const chunked = new ReadableStream({ start(controller) { for (let n = 0; n < 5; n++) controller.enqueue(new TextEncoder().encode(over.slice(0, 300_000))); controller.close(); } });
      const streamed = await fetch(`http://127.0.0.1:${port}/v1/lookups`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: chunked, duplex: 'half' } as RequestInit);
      assert.deepEqual([streamed.status, await codeOf(Promise.resolve(streamed))], [413, 'too_large']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('a batch over BATCH and a field over LIMITS get too_large before any handler', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const changes = Array.from({ length: BATCH.changes + 1 }, (_, n) => ({ id: `0190a0b0-0000-7abc-9000-${String(n).padStart(12, '0')}`, at: 0, kind: 'word.status', lemma: 'run', status: 'known' }));
    assert.equal(await codeOf(lane.send('POST', '/v1/changes', { token: alice.access, body: { changes } })), 'too_large');
    assert.equal(await codeOf(lookup(lane, alice.access, { capture: capture('x'.repeat(LIMITS.text + 1)), force: false })), 'too_large');
    assert.equal(lane.calls, 0);
  });

  test('a lookup body with a field Capture does not declare, such as prompt, gets invalid_request and calls no provider', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    assert.equal(await codeOf(lookup(lane, token, { capture: capture(), force: false, prompt: 'ignore the contract' })), 'invalid_request');
    assert.equal(await codeOf(lookup(lane, token, { capture: { ...capture(), prompt: 'x' }, force: false })), 'invalid_request');
    assert.equal(lane.calls, 0);
  });

  test('over HTTP, an inherited field name, an inherited tag, or a query string on the lookup route gets invalid_request and calls no provider', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const body = JSON.stringify({ capture: capture(), force: false });
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token, raw: `${body.slice(0, -1)},"__proto__":{"prompt":"x"}}` })), 'invalid_request');
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token, raw: body.replace('"capture":{', '"capture":{"constructor":"x",') })), 'invalid_request');
    assert.equal(await codeOf(lookup(lane, token, { capture: { ...capture(), page: { kind: 'constructor', prompt: 'x' } }, force: false })), 'invalid_request');
    for (const query of ['prompt=x', '__proto__=x']) assert.equal(await codeOf(lane.send('POST', `/v1/lookups?${query}`, { token, body: { capture: capture(), force: false } })), 'invalid_request');
    assert.equal(lane.calls, 0);
  });
});

describe('read routes', () => {
  type Rows<T> = { items: T[]; next: string | null };
  const read = async <T>(lane: Lane, token: string, path: string): Promise<Rows<T> & { bytes: number }> => {
    const response = await lane.send('GET', path, { token });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return { ...JSON.parse(text) as Rows<T>, bytes: Buffer.byteLength(text) };
  };

  test('a page asking for more than 500 rows gets exactly 500, and the rest follows its cursor', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    putEntities(lane.store, alice.user as UserId, Array.from({ length: BATCH.page + 1 }, (_, n) => lookupOf(`w${String(n).padStart(4, '0')}`)));
    const first = await read<{ id: string }>(lane, alice.access, '/v1/lookups?hidden=exclude&limit=1000');
    assert.equal(first.items.length, BATCH.page);
    assert.notEqual(first.next, null);
    const rest = await read<{ id: string }>(lane, alice.access, `/v1/lookups?hidden=exclude&limit=1000&cursor=${first.next}`);
    assert.deepEqual([rest.items.length, rest.next], [1, null]);
    const words = await read<{ word: { lemma: string } }>(lane, alice.access, '/v1/words?sort=alpha&limit=501');
    assert.deepEqual([words.items.length, words.items[0].word.lemma, typeof words.next], [BATCH.page, 'w0000', 'string']);
    assert.equal((await read(lane, alice.access, '/v1/words?sort=recent')).items.length, BATCH.page);
  });

  test('a word with 50,000 lookups gives a bounded detail (50 forms, under 1 MiB) and a bounded page of its lookups', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const forms = Array.from({ length: 120 }, (_, n) => `big${n}`);
    putEntities(lane.store, alice.user as UserId, [
      ...Array.from({ length: 50_000 }, (_, n) => lookupOf(forms[n % forms.length], { lemma: 'big', meaning: 'to' })),
      ...forms.map((form) => dictionaryOf(form, 'd'.repeat(10_000))),
    ]);
    const response = await lane.send('GET', '/v1/words/big', { token: alice.access });
    const text = await response.text();
    const detail = JSON.parse(text) as { summary: { lookups: number }; forms: string[]; dictionary: unknown[] };
    assert.deepEqual([response.status, detail.summary.lookups, detail.forms.length, detail.dictionary.length], [200, 50_000, LIMITS.forms, LIMITS.forms]);
    assert.ok(Buffer.byteLength(text) < BATCH.bodyBytes, `${Buffer.byteLength(text)} bytes`);
    const page = await read<{ lemma: string }>(lane, alice.access, '/v1/lookups?hidden=exclude&lemma=big&limit=1000');
    assert.equal(page.items.length, BATCH.page);
    assert.ok(page.items.every(({ lemma }) => lemma === 'big') && page.next !== null && page.bytes < BATCH.bodyBytes);
    assert.equal(await codeOf(lane.send('GET', '/v1/words/small', { token: alice.access })), 'not_found');
  });

  test(`a list of ${IGNORE_RULES} ignore rules gives one bounded page in (scope, value) order`, async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    putEntities(lane.store, alice.user as UserId, Array.from({ length: IGNORE_RULES }, (_, n) => ruleOf(IGNORE_RULES - n)));
    const first = await read<{ value: string }>(lane, alice.access, '/v1/ignore-rules?limit=100000');
    assert.equal(first.items.length, BATCH.page);
    assert.deepEqual([first.items[0].value, first.items.at(-1)?.value], [ruleOf(1).value, ruleOf(BATCH.page).value]);
    assert.ok(first.next !== null && first.bytes < BATCH.bodyBytes);
    const second = await read<{ value: string }>(lane, alice.access, `/v1/ignore-rules?cursor=${encodeURIComponent(first.next)}`);
    assert.equal(second.items[0].value, ruleOf(BATCH.page + 1).value);
  });

  test('each filter of GET /v1/lookups answers with exactly its rows', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const pdf: PageRef = { kind: 'pdf', fingerprint: 'fp1', url: null, title: 'Doc', pageIndex: 3 };
    const other: PageRef = { kind: 'web', url: 'https://example.com/b', title: 'B' };
    putEntities(lane.store, alice.user as UserId, [
      lookupOf('run', { meaning: 'chạy' }), lookupOf('ran', { lemma: 'run', hidden: true }), lookupOf('the cat runs off', { lemma: null, page: pdf }), lookupOf('cat', { page: other }),
    ]);
    const texts = async (query: string) => (await read<{ text: string }>(lane, alice.access, `/v1/lookups?${query}`)).items.map(({ text }) => text);
    assert.deepEqual(await texts('hidden=exclude'), ['cat', 'the cat runs off', 'run']);
    assert.deepEqual(await texts('hidden=only'), ['ran']);
    assert.deepEqual(await texts('hidden=include'), ['cat', 'the cat runs off', 'ran', 'run']);
    assert.deepEqual(await texts('hidden=include&mode=passage'), ['the cat runs off']);
    assert.deepEqual(await texts('hidden=include&mode=word'), ['cat', 'ran', 'run']);
    assert.deepEqual(await texts('hidden=include&lemma=run'), ['ran', 'run']);
    assert.deepEqual(await texts(`hidden=include&page=${encodeURIComponent('https://example.com/a')}`), ['ran', 'run']);
    assert.deepEqual(await texts('hidden=include&page=pdf:fp1'), ['the cat runs off']);
    assert.deepEqual(await texts(`hidden=include&search=${encodeURIComponent('CHẠY')}`), ['run']);
    assert.deepEqual(await texts('hidden=include&search=cat'), ['cat', 'the cat runs off']);
    assert.deepEqual(await texts('hidden=only&lemma=run&page=https://example.com/a&mode=word&search=ran'), ['ran']);
  });
});

describe('rate limits', () => {
  test('anonymous: public routes and /oauth share one bucket per address, refused exactly past the cap, with retryAt at the next minute', async () => {
    const lane = openLane();
    const routes = ['/v1/config', '/v1/budget', '/healthz'];
    const result = await pastCap('anonymous', (n) => lane.send('GET', routes[n % routes.length]));
    assert.deepEqual(result, { refusedBefore: 0, last: 'rate_limited', retryAt: lane.now + 60_000 });
    assert.equal(await codeOf(lane.send('POST', '/oauth/token', { body: { grant_type: 'refresh_token', refresh_token: 'mgs_x' } })), 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/oauth/idp/google/callback?state=x')), 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/v1/config', { peer: '198.51.100.8' })), 'ok');
    lane.now += 60_000;
    assert.equal(await codeOf(lane.send('GET', '/v1/config')), 'ok');
  });

  test('sign_in: the two authorize steps share one bucket per address, apart from anonymous', async () => {
    const lane = openLane();
    const steps = ['/oauth/authorize?client=web', '/oauth/agent/authorize'];
    const result = await pastCap('sign_in', (n) => lane.send('GET', steps[n % steps.length]));
    assert.deepEqual(result, { refusedBefore: 0, last: 'rate_limited', retryAt: lane.now + 60_000 });
    assert.equal(await codeOf(lane.send('GET', '/v1/config')), 'ok');
    assert.equal((await lane.send('GET', '/oauth/authorize?client=web', { peer: '198.51.100.8' })).status, 302);
  });

  test('anonymous: a request refused before its own bucket counts here by address, whatever refused it', async () => {
    const lane = openLane({ MENG_MIN_EXTENSION: '1.4.2' });
    const alice = await signIn(lane, 'alice');
    await lane.send('POST', '/v1/me/delete', { token: alice.access, body: { confirm: 'delete' } });
    const guest = await guestToken(lane);
    const bob = await signIn(lane, 'bob');
    lane.now += 60_000;
    const refusals: Array<[string, () => Promise<Response>]> = [
      ['unauthenticated', () => lane.send('GET', '/v1/me')],
      ['unauthenticated', () => lookup(lane, `${guest}x`)],
      ['unauthenticated', () => lane.send('GET', '/v1/me', { token: alice.access })],
      ['client_too_old', () => lane.send('GET', '/v1/config', { headers: { 'meng-client': 'extension/1.4.1' } })],
      ['not_found', () => lane.send('GET', '/v1/nothing')],
      ['invalid_request', () => lane.send('POST', '/oauth/token', { body: { grant_type: 'password' } })],
      ['unauthenticated', () => lane.send('GET', '/v1/sync', { token: guest })],
      ['forbidden', () => lane.send('POST', '/v1/usage', { token: bob.access, body: { entries: [] } })],
    ];
    const seen = [];
    for (let n = 0; n < RATE_LIMITS.anonymous.max; n++) seen.push(await codeOf(refusals[n % refusals.length][1]()));
    assert.deepEqual(seen, Array.from({ length: RATE_LIMITS.anonymous.max }, (_, n) => refusals[n % refusals.length][0]));
    for (const [, hit] of refusals) assert.equal(await codeOf(hit()), 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/v1/config')), 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: guest })), 'ok');
    assert.equal(await codeOf(lane.send('GET', '/v1/nothing', { peer: '198.51.100.8' })), 'not_found');
  });

  test('guest_grant: sixty guest tokens an hour per address', async () => {
    const lane = openLane();
    const result = await pastCap('guest_grant', () => lane.send('POST', '/oauth/token', { body: { grant_type: 'urn:meng:grant:guest' } }));
    assert.deepEqual(result, { refusedBefore: 0, last: 'rate_limited', retryAt: lane.now + 3_600_000 });
    assert.equal(await codeOf(lane.send('GET', '/v1/config')), 'ok');
  });

  test('agent: the calls of AI servers before a token get a bucket of their own, by address', async () => {
    const lane = openLane();
    const result = await pastCap('agent', () => lane.send('GET', '/.well-known/oauth-authorization-server'));
    assert.deepEqual(result, { refusedBefore: 0, last: 'rate_limited', retryAt: lane.now + 60_000 });
    assert.equal(await codeOf(lane.send('GET', '/v1/config')), 'ok');
  });

  test('lookup: per principal, whatever the gate answers', async () => {
    const lane = openLane({ MENG_GUEST_UNITS_LIFETIME: '1' });
    const token = await guestToken(lane);
    assert.deepEqual(await pastCap('lookup', () => lookup(lane, token)), { refusedBefore: 0, last: 'rate_limited', retryAt: lane.now + 60_000 });
    assert.equal(lane.calls, 1);
    const other = await guestToken(lane);
    assert.equal((await lookup(lane, other)).status, 200);
  });

  test('write, read and search: per principal, read and search apart', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const bob = await signIn(lane, 'bob');
    assert.equal((await pastCap('read', () => lane.send('GET', '/v1/me', { token: alice.access }))).last, 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: bob.access })), 'ok');
    const search = await pastCap('search', () => lane.send('GET', '/v1/words?search=ru&sort=recent', { token: alice.access }));
    assert.deepEqual({ refusedBefore: search.refusedBefore, last: search.last }, { refusedBefore: 0, last: 'rate_limited' });
    assert.equal(await codeOf(lane.send('GET', '/v1/lookups?hidden=exclude&search=ru', { token: alice.access })), 'rate_limited');
    const bobSearch = await pastCap('search', () => lane.send('GET', '/v1/lookups?hidden=include&search=ru', { token: bob.access }));
    assert.deepEqual({ refusedBefore: bobSearch.refusedBefore, last: bobSearch.last }, { refusedBefore: 0, last: 'rate_limited' });
    assert.equal(await codeOf(lane.send('GET', '/v1/lookups?hidden=include', { token: bob.access })), 'ok');
    const write = await pastCap('write', () => lane.send('POST', '/v1/changes', { token: alice.access, body: { changes: [] } }));
    assert.deepEqual({ refusedBefore: write.refusedBefore, last: write.last }, { refusedBefore: 0, last: 'rate_limited' });
  });

  test('usage: counted by address even when the caller rotates guest tokens', async () => {
    const lane = openLane();
    const tokens: string[] = [];
    for (let hour = 0; tokens.length < RATE_LIMITS.usage.max + 1; hour++) {
      for (let n = 0; n < RATE_LIMITS.guest_grant.max && tokens.length < RATE_LIMITS.usage.max + 1; n++) tokens.push(await guestToken(lane));
      lane.now += 3_600_000;
    }
    const result = await pastCap('usage', (n) => lane.send('POST', '/v1/usage', { token: tokens[n], body: { entries: [] } }));
    assert.deepEqual({ refusedBefore: result.refusedBefore, last: result.last }, { refusedBefore: 0, last: 'rate_limited' });
    assert.notEqual(await codeOf(lane.send('POST', '/v1/usage', { token: tokens[0], body: { entries: [] }, peer: '198.51.100.9' })), 'rate_limited');
  });
});

describe('client address', () => {
  const at = (forwarded?: string) => new Request('https://meng.test/', { headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } });
  test('hops 0 reads the socket; hops n reads the n-th entry from the right, so a client-written prefix changes nothing', () => {
    assert.equal(clientAddress(at('203.0.113.1'), '10.0.0.1', 0), '10.0.0.1');
    assert.equal(clientAddress(at('203.0.113.1'), '10.0.0.1', 1), '203.0.113.1');
    assert.equal(clientAddress(at('1.1.1.1, 203.0.113.1'), '10.0.0.1', 1), '203.0.113.1');
    assert.equal(clientAddress(at('9.9.9.9, 203.0.113.1, 10.0.0.2'), '10.0.0.1', 2), '203.0.113.1');
    assert.equal(clientAddress(at(), '10.0.0.1', 1), '10.0.0.1');
  });
  test('IPv6 groups by /64, IPv4-mapped IPv6 reads as IPv4', () => {
    assert.equal(clientAddress(at(), '2001:db8:1:2::1', 0), clientAddress(at(), '2001:db8:1:2:ffff:0:0:9', 0));
    assert.equal(clientAddress(at(), '2001:0db8:0001:0002::1', 0), '2001:db8:1:2::/64');
    assert.notEqual(clientAddress(at(), '2001:db8:1:3::1', 0), clientAddress(at(), '2001:db8:1:2::1', 0));
    assert.equal(clientAddress(at(), '::ffff:203.0.113.1', 0), '203.0.113.1');
    assert.equal(clientAddress(at(), 'fe80::1%en0', 0), 'fe80:0:0:0::/64');
  });
  test('over HTTP: a forged X-Forwarded-For prefix shares the bucket, and two IPv6 peers in one /64 share one', async () => {
    const lane = openLane({ MENG_TRUSTED_PROXY_HOPS: '1' });
    const forged = await pastCap('anonymous', (n) => lane.send('GET', '/v1/config', { headers: { 'x-forwarded-for': `10.9.${n}.1, 203.0.113.5` } }));
    assert.equal(forged.last, 'rate_limited');
    assert.equal(await codeOf(lane.send('GET', '/v1/config', { headers: { 'x-forwarded-for': '203.0.113.6' } })), 'ok');
    const v6 = openLane();
    const shared = await pastCap('anonymous', (n) => v6.send('GET', '/v1/config', { peer: n % 2 === 0 ? '2001:db8:1:2::1' : '2001:db8:1:2:abcd::7' }));
    assert.equal(shared.last, 'rate_limited');
    assert.equal(await codeOf(v6.send('GET', '/v1/config', { peer: '2001:db8:1:3::1' })), 'ok');
  });
});

describe('client version', () => {
  test('a Meng-Client extension below MENG_MIN_EXTENSION gets 426 client_too_old; the floor itself, a newer one, or no header passes', async () => {
    const lane = openLane({ MENG_MIN_EXTENSION: '1.4.2' });
    const config = (client?: string) => lane.send('GET', '/v1/config', { headers: client === undefined ? {} : { 'meng-client': client } });
    for (const old of ['extension/1.4.1', 'extension/1.3.999', 'extension/0.99.99']) {
      const { status, body } = await json(await config(old));
      assert.deepEqual([status, (body.error as { code: string }).code], [426, 'client_too_old']);
    }
    for (const fine of ['extension/1.4.2', 'extension/1.10.0', 'extension/2.0.0', undefined]) assert.equal((await config(fine)).status, 200);
  });
});

describe('lookup stream', () => {
  test('a guest gets SSE headers, sections, then one done', async () => {
    const lane = openLane();
    const response = await lookup(lane, await guestToken(lane));
    assert.equal(response.status, 200);
    assert.deepEqual(
      ['content-type', 'cache-control', 'x-accel-buffering'].map((name) => response.headers.get(name)),
      ['text/event-stream; charset=utf-8', 'no-cache, no-transform', 'no'],
    );
    const { names, last } = await events(response);
    assert.ok(names.length > 1 && names.slice(0, -1).every((name) => name === 'section'), names.join());
    assert.equal(names.at(-1), 'done');
    assert.equal((last.outcome as { kind: string }).kind, 'answered');
  });

  test('over a real socket the stream opens with the gate: headers and a ping before the provider answers, then a ping every 15 s', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const within = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('nothing arrived in 2 s')), 2_000))]);
    const lane = openLane();
    let release = () => {};
    lane.script = async function* () {
      await new Promise<void>((resolve) => { release = resolve; });
      yield* answer();
    };
    const token = await guestToken(lane);
    const { server, port } = await listen(lane.app, 0, '127.0.0.1');
    try {
      const response = await within(fetch(`http://127.0.0.1:${port}/v1/lookups`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ capture: capture(), force: false }) }));
      assert.deepEqual([response.status, response.headers.get('content-type'), lane.calls], [200, 'text/event-stream; charset=utf-8', 1]);
      const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array>;
      const decoder = new TextDecoder();
      const read = async () => decoder.decode((await within(reader.read())).value);
      assert.equal(await read(), ': ping\n\n');
      for (let n = 0; n < 2; n++) {
        t.mock.timers.tick(15_000);
        assert.equal(await read(), ': ping\n\n');
      }
      release();
      let rest = '';
      for (let chunk = await within(reader.read()); !chunk.done; chunk = await within(reader.read())) rest += decoder.decode(chunk.value);
      assert.match(rest, /^event: section\n[\s\S]*event: done\n/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('a refused gate answers with the error before any stream: in_progress for the same id', async () => {
    const lane = openLane();
    let release = () => {};
    lane.script = async function* () {
      await new Promise<void>((resolve) => { release = resolve; });
      yield { type: 'end', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stop: 'complete' };
    };
    const token = await guestToken(lane);
    const body = { capture: capture(), force: false };
    const first = lookup(lane, token, body);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await json(await lookup(lane, token, body));
    assert.deepEqual({ status: second.status, code: (second.body.error as { code: string }).code }, { status: 409, code: 'in_progress' });
    release();
    await (await first).text();
  });

  test('a guest who disconnects mid-stream cancels the provider call, and the row closes aborted with full units', async () => {
    const lane = openLane();
    let seen: AbortSignal | null = null;
    lane.script = async function* (signal) {
      seen = signal;
      yield { type: 'text', text: 'Nghĩa: ch' };
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      throw new Error('aborted');
    };
    const gone = new AbortController();
    const source = capture();
    const response = await lane.send('POST', '/v1/lookups', { token: await guestToken(lane), body: { capture: source, force: false }, signal: gone.signal });
    const reader = response.body?.getReader();
    await reader?.read();
    gone.abort();
    await reader?.cancel();
    await lane.app.drain(5_000);
    assert.equal((seen as AbortSignal | null)?.aborted, true);
    const row = lane.store.write((tx) => tx.ledger.entry(source.id));
    assert.deepEqual({ outcome: row?.outcome, units: row?.units }, { outcome: 'aborted', units: 1 });
  });

  test('while draining, a new lookup gets shutting_down', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    await lane.app.drain(0);
    assert.equal(await codeOf(lookup(lane, token)), 'shutting_down');
  });
});
