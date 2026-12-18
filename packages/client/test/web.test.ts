import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { ChangeId, LemmaKey, ReportId } from '@meng/domain';
import { createWebMeng } from '@meng/client/web';

type Fetch = typeof globalThis.fetch;
type Sent = { url: string; init: RequestInit };
function fake(answer: (sent: Sent) => Promise<Response> | Response): { fetch: Fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const transport = (async (url: string, init: RequestInit) => {
    const one = { url, init };
    sent.push(one);
    return answer(one);
  }) as Fetch;
  return { fetch: transport, sent };
}
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const meng = (fetch: Fetch, navigate: (url: string) => void = () => {}) => createWebMeng({ baseUrl: 'http://localhost:8787/', build: 'b1', fetch, navigate });
const query = { cursor: null, limit: 50, sort: 'recent', search: 'run' } as const;

test('every request goes same-origin with the cookie and names the web build', async () => {
  const { fetch, sent } = fake(() => json(200, { items: [], next: null }));
  assert.deepEqual(await meng(fetch).words(query), { items: [], next: null });
  assert.equal(sent[0].url, 'http://localhost:8787/v1/words?limit=50&search=run&sort=recent');
  assert.equal(sent[0].init.method, 'GET');
  assert.equal(sent[0].init.credentials, 'same-origin');
  assert.deepEqual(sent[0].init.headers, { 'meng-client': 'web/b1' });
});

test('a word the vault does not have is null, and any other error is thrown as the MengError', async () => {
  const notFound = fake(() => json(404, { error: { code: 'not_found', message: 'no such word' } }));
  assert.equal(await meng(notFound.fetch).word('run' as LemmaKey), null);
  assert.equal(notFound.sent[0].url, 'http://localhost:8787/v1/words/run');
  const expired = fake(() => json(401, { error: { code: 'session_expired', message: 'gone' } }));
  await assert.rejects(meng(expired.fetch).word('run' as LemmaKey), { code: 'session_expired', message: 'gone' });
});

test('a network error, a body that is not Meng\'s, and the 10 s deadline are all offline', async () => {
  await assert.rejects(meng(fake(() => { throw new TypeError('failed to fetch'); }).fetch).account.me(), { code: 'offline' });
  await assert.rejects(meng(fake(() => new Response('<html>portal</html>', { status: 200 })).fetch).account.me(), { code: 'offline' });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const hangs = fake(({ init }) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const pending = meng(hangs.fetch).account.me();
    mock.timers.tick(9_999);
    assert.equal(hangs.sent[0].init.signal?.aborted, false);
    mock.timers.tick(1);
    await assert.rejects(pending, { code: 'offline' });
  } finally {
    mock.timers.reset();
  }
});

test('change posts the bodies with fresh ids and returns the verdicts and entities', async () => {
  const { fetch, sent } = fake(({ init }) => {
    const { changes } = JSON.parse(String(init.body)) as { changes: Array<{ id: ChangeId }> };
    return json(200, { results: changes.map(({ id }) => ({ id, status: 'applied' })), entities: [{ type: 'word', value: { lemma: 'run', rev: 7, status: 'known' } }] });
  });
  const { results, entities } = await meng(fetch).change([{ kind: 'word.status', lemma: 'run' as LemmaKey, status: 'known' }]);
  const body = JSON.parse(String(sent[0].init.body)) as { changes: Array<Record<string, unknown>> };
  assert.equal(sent[0].url, 'http://localhost:8787/v1/changes');
  assert.equal(sent[0].init.method, 'POST');
  assert.deepEqual(sent[0].init.headers, { 'meng-client': 'web/b1', 'content-type': 'application/json' });
  assert.match(String(body.changes[0].id), /^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  assert.equal(body.changes[0].kind, 'word.status');
  assert.deepEqual(results, [{ id: body.changes[0].id, status: 'applied' }]);
  assert.deepEqual(entities, [{ type: 'word', value: { lemma: 'run', rev: 7, status: 'known' } }]);
});

test('sign-in leaves for the web authorize route, and sign-out revokes the cookie session', async () => {
  const went: string[] = [];
  const { fetch, sent } = fake(() => new Response(null, { status: 204 }));
  const web = meng(fetch, (url) => went.push(url));
  void web.account.signIn();
  assert.deepEqual(went, ['http://localhost:8787/oauth/authorize?client=web']);
  assert.deepEqual(await web.account.signOut(), { status: 'signed_out' });
  assert.equal(sent[0].url, 'http://localhost:8787/oauth/revoke');
  assert.equal(sent[0].init.method, 'POST');
  await web.account.revokeGrant('g1' as never);
  assert.equal(sent[1].url, 'http://localhost:8787/v1/grants/g1');
  assert.equal(sent[1].init.method, 'DELETE');
});

test('an image of a report becomes a Blob of an image type only, so the tab that opens it cannot run it as a page', async () => {
  const data = Buffer.concat([Buffer.from('GIF89a'), Buffer.from('<script>alert(1)</script>')]);
  const gif = fake(() => json(200, { type: 'image/gif', name: 'a.gif', data: data.toString('base64') }));
  const blob = await meng(gif.fetch).admin.reportImage('M-7K2Q9X' as ReportId, 1);
  assert.equal(gif.sent[0].url, 'http://localhost:8787/v1/admin/reports/M-7K2Q9X/images/1');
  assert.deepEqual([blob.type, Buffer.from(await blob.arrayBuffer())], ['image/gif', data]);
  for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml']) {
    const other = fake(() => json(200, { type, name: 'a.html', data: data.toString('base64') }));
    assert.equal((await meng(other.fetch).admin.reportImage('M-7K2Q9X' as ReportId, 0)).type, 'application/octet-stream', type);
  }
});
