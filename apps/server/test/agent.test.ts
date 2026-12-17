import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import type { Timestamp, UserId } from '@meng/domain';
import { lemmaKey } from '@meng/domain';
import type { Lane } from './kit.ts';
import { RATE_LIMITS } from '@meng/server';
import { T0, codeOf, dictionaryOf, json, lookupOf, openLane, ORIGIN, putEntities, setCookie, signIn, webSignIn } from './kit.ts';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = 'https://meng.test/mcp';
const form = (lane: Lane, path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  lane.send('POST', path, { raw: new URLSearchParams(fields).toString(), headers });

async function register(lane: Lane, redirectUris: string[] = [CLAUDE], name: string | undefined = 'Claude'): Promise<string> {
  const response = await lane.send('POST', '/oauth/agent/register', { body: { redirect_uris: redirectUris, client_name: name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'] } });
  const { status, body } = await json(response);
  assert.equal(status, 201, JSON.stringify(body));
  return String(body.client_id);
}

/** Goes through authorize, the fake Google and the consent page the way a browser would; `decision` is the button pressed. */
async function consentFor(lane: Lane, subject: string, options: { clientId: string; redirect?: string; scope?: string; status?: boolean; decision?: 'allow' | 'deny' }) {
  const verifier = `${'w'.repeat(43)}${subject}`;
  const redirect = options.redirect ?? CLAUDE;
  const query = new URLSearchParams({
    response_type: 'code', client_id: options.clientId, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state: 'st-1', resource: RESOURCE, ...(options.scope === undefined ? {} : { scope: options.scope }),
  });
  const authorize = await lane.send('GET', `/oauth/agent/authorize?${query}`, { headers: { 'accept-language': 'vi-VN,vi;q=0.9' } });
  assert.equal(authorize.status, 200, await authorize.clone().text());
  const google = /url=(https:\/\/idp\.test[^"]+)"/.exec(await authorize.text())?.[1].replaceAll('&#38;', '&') ?? '';
  const state = new URL(google).searchParams.get('state') ?? '';
  const login = setCookie(authorize, '__Host-meng-login') ?? '';
  const callback = await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, code: subject })}`, { headers: { cookie: `__Host-meng-login=${login}` } });
  assert.equal(callback.status, 200);
  const page = await callback.text();
  const consent = /name="consent" value="([^"]+)"/.exec(page)?.[1] ?? '';
  const cookie = setCookie(callback, '__Host-meng-consent') ?? '';
  return { page, consent, cookie, verifier, redirect };
}

async function connect(lane: Lane, subject: string, options: { clientId?: string; scope?: string; status?: boolean; redirect?: string } = {}) {
  const clientId = options.clientId ?? await register(lane);
  const asked = await consentFor(lane, subject, { ...options, clientId });
  const done = await form(lane, '/oauth/agent/consent', { consent: asked.consent, decision: 'allow', ...(options.status === false ? {} : { status: 'on' }) }, {
    origin: ORIGIN, cookie: `__Host-meng-consent=${asked.cookie}`,
  });
  assert.equal(done.status, 200);
  const back = new URL((/url=([^"]+)"/.exec(await done.text())?.[1] ?? '').replaceAll('&#38;', '&'));
  assert.equal(back.searchParams.get('state'), 'st-1');
  assert.equal(back.searchParams.get('iss'), 'https://meng.test');
  const token = await json(await form(lane, '/oauth/agent/token', {
    grant_type: 'authorization_code', code: back.searchParams.get('code') ?? '', code_verifier: asked.verifier, redirect_uri: asked.redirect, client_id: clientId,
  }));
  assert.equal(token.status, 200, JSON.stringify(token.body));
  return { clientId, access: String(token.body.access_token), refresh: String(token.body.refresh_token), scope: String(token.body.scope) };
}

let id = 0;
async function mcp(lane: Lane, token: string | undefined, method: string, params: Record<string, unknown> = {}) {
  return lane.send('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++id, method, params } });
}
async function tool(lane: Lane, token: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; value: Record<string, unknown> }> {
  const { status, body } = await json(await mcp(lane, token, 'tools/call', { name, arguments: args }));
  assert.equal(status, 200);
  const result = body.result as { isError: boolean; content: Array<{ type: string; text: string }> };
  return { isError: result.isError, value: JSON.parse(result.content[0].text) as Record<string, unknown> };
}
function seed(lane: Lane, user: string): void {
  putEntities(lane.store, user as UserId, [
    lookupOf('ambiguous', { meaning: 'mập mờ', page: { kind: 'web', url: 'https://news.example/private/doc?id=42', title: 'Election' } }),
    lookupOf('ambiguous', { meaning: 'không rõ ràng', page: { kind: 'pdf', fingerprint: 'f1', url: null, title: 'Book.pdf', pageIndex: 3 } }),
    lookupOf('mitigate', { meaning: 'giảm nhẹ' }),
    lookupOf('the dog ran home', { lemma: null }),
    dictionaryOf('ambiguous', 'mơ hồ'),
  ]);
  lane.store.write((tx) => {
    const vault = tx.vault(user as UserId);
    for (const lemma of ['ambiguous', 'mitigate']) vault.putWord({ lemma: lemmaKey(lemma), rev: vault.nextRev(T0 as Timestamp), status: 'learning' });
  });
}

describe('connecting an AI', () => {
  test('a body without a length is still cut at the cap while it arrives', async () => {
    const lane = openLane();
    const chunk = new Uint8Array(32 * 1024).fill(32);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        if (sent > 1000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const response = await lane.app.fetch(new Request('https://meng.test/oauth/agent/register', { method: 'POST', body, duplex: 'half' } as RequestInit), '198.51.100.7');
    assert.equal(response.status, 413);
    assert.ok(sent < 10, `stopped reading after ${sent} chunks`);
  });

  test('an AI spends its own rate bucket, not the one of the user\'s extension', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    const extension = await signIn(lane, 'alice');
    for (let n = 0; n < RATE_LIMITS.read.max; n++) await (await mcp(lane, ai.access, 'ping')).body?.cancel();
    assert.equal((await mcp(lane, ai.access, 'ping')).status, 429);
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: extension.access })), 'ok');
  });

  test('the metadata documents point the AI at this server', async () => {
    const lane = openLane();
    const resource = await json(await lane.send('GET', '/.well-known/oauth-protected-resource/mcp'));
    assert.equal(resource.body.resource, RESOURCE);
    assert.deepEqual(resource.body.authorization_servers, ['https://meng.test']);
    const server = await json(await lane.send('GET', '/.well-known/oauth-authorization-server'));
    assert.equal(server.body.issuer, 'https://meng.test');
    assert.equal(server.body.registration_endpoint, 'https://meng.test/oauth/agent/register');
    assert.deepEqual(server.body.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(server.body.token_endpoint_auth_methods_supported, ['none']);
  });

  test('a call without a token gets 401 and the address of the metadata', async () => {
    const lane = openLane();
    const response = await mcp(lane, undefined, 'initialize');
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate') ?? '', /resource_metadata="https:\/\/meng\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
    const extension = await signIn(lane, 'alice');
    assert.equal((await mcp(lane, extension.access, 'initialize')).status, 401, 'an extension token does not open /mcp');
  });

  test('the consent page names the AI, where it returns and the account, in the browser language', async () => {
    const lane = openLane();
    const { page } = await consentFor(lane, 'alice', { clientId: await register(lane) });
    assert.match(page, /claude\.ai muốn dùng sổ từ Meng của bạn/, 'the heading names the host, which a client cannot fake');
    assert.match(page, /tự giới thiệu là &#34;Claude&#34;/);
    assert.match(page, /alice@example\.com/);
    assert.match(page, /name="status"/);
  });

  test('connected, the AI lists words, reads a word with its sentences and lists lookups, and sees sites but never addresses', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    seed(lane, (await signIn(lane, 'alice')).user);
    const init = await json(await mcp(lane, ai.access, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }));
    assert.equal((init.body.result as { protocolVersion: string }).protocolVersion, '2025-06-18');
    const notified = await lane.send('POST', '/mcp', { token: ai.access, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    assert.equal(notified.status, 202);
    const tools = await json(await mcp(lane, ai.access, 'tools/list'));
    assert.deepEqual((tools.body.result as { tools: Array<{ name: string }> }).tools.map((one) => one.name), ['list_words', 'get_word', 'list_lookups', 'set_word_status']);

    const words = await tool(lane, ai.access, 'list_words', { sort: 'most_looked' });
    assert.equal(words.isError, false);
    assert.deepEqual((words.value.words as Array<{ word: string; sentences: number }>).map((one) => [one.word, one.sentences]), [['ambiguous', 1], ['mitigate', 1]]);
    const word = await tool(lane, ai.access, 'get_word', { word: 'Ambiguous' });
    const examples = word.value.examples as Array<{ meaning: string; page: { title: string; site: string } }>;
    assert.deepEqual(examples.map((one) => one.page), [{ title: 'Book.pdf', site: 'PDF' }, { title: 'Election', site: 'news.example' }]);
    assert.deepEqual(word.value.dictionary, [{ form: 'ambiguous', phonetic: null, translation: 'mơ hồ' }]);
    const lookups = await tool(lane, ai.access, 'list_lookups', { mode: 'passage' });
    assert.deepEqual((lookups.value.lookups as Array<{ text: string }>).map((one) => one.text), ['the dog ran home']);
    const all = JSON.stringify([words, word, await tool(lane, ai.access, 'list_lookups')]);
    assert.ok(!all.includes('/private/doc') && !all.includes('id=42'), 'no full page address reaches the AI');
    const missing = await tool(lane, ai.access, 'get_word', { word: 'serendipity' });
    assert.equal(missing.isError, true);
  });

  test('set_word_status changes the word through the vault, and only when the user allowed it', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    const reader = await connect(lane, 'alice', { status: false });
    assert.equal(ai.scope, 'vault.read vault.status');
    assert.equal(reader.scope, 'vault.read');
    const extension = await signIn(lane, 'alice');
    seed(lane, extension.user);
    const changed = await tool(lane, ai.access, 'set_word_status', { word: 'mitigate', status: 'known' });
    assert.deepEqual(changed, { isError: false, value: { word: 'mitigate', status: 'known' } });
    const detail = await json(await lane.send('GET', '/v1/words/mitigate', { token: extension.access }));
    assert.equal((detail.body.summary as { word: { status: string } }).word.status, 'known');
    const refused = await tool(lane, reader.access, 'set_word_status', { word: 'mitigate', status: 'learning' });
    assert.equal(refused.isError, true);
    assert.equal((await tool(lane, ai.access, 'set_word_status', { word: 'nowhere', status: 'known' })).isError, true);
    assert.equal((await tool(lane, ai.access, 'set_word_status', { word: 'mitigate', status: 'forgotten' })).isError, true);
  });

  test('an AI token does not open /v1, and the user sees and revokes the AI in the webapp at once', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: ai.access })), 'unauthenticated');
    const cookie = await webSignIn(lane, 'alice');
    const grants = await json(await lane.send('GET', '/v1/grants', { cookie }));
    const listed = (grants.body as unknown as Array<{ id: string; client: string; agent: unknown }>).find((one) => one.client === 'mcp');
    assert.deepEqual(listed?.agent, { name: 'Claude', host: 'claude.ai' });
    assert.equal((await lane.send('DELETE', `/v1/grants/${listed?.id}`, { cookie, headers: { origin: ORIGIN } })).status, 204);
    assert.equal((await mcp(lane, ai.access, 'tools/list')).status, 401, 'a revoked connection stops at the next call');
    const refreshed = await json(await form(lane, '/oauth/agent/token', { grant_type: 'refresh_token', refresh_token: ai.refresh, client_id: ai.clientId }));
    assert.equal(refreshed.body.error, 'invalid_grant');
  });

  test('a refresh token works once and only for its client', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    const other = await register(lane, [CLAUDE], 'Other');
    assert.equal((await json(await form(lane, '/oauth/agent/token', { grant_type: 'refresh_token', refresh_token: ai.refresh, client_id: other }))).body.error, 'invalid_grant');
    const next = await json(await form(lane, '/oauth/agent/token', { grant_type: 'refresh_token', refresh_token: ai.refresh, client_id: ai.clientId }));
    assert.equal(next.status, 200);
    assert.notEqual(next.body.refresh_token, ai.refresh);
    assert.equal((await mcp(lane, String(next.body.access_token), 'ping')).status, 200);
    const again = await json(await form(lane, '/oauth/agent/token', { grant_type: 'refresh_token', refresh_token: ai.refresh, client_id: ai.clientId }));
    assert.equal(again.body.error, 'invalid_grant');
    assert.equal((await json(await form(lane, '/oauth/agent/token', { grant_type: 'password', client_id: ai.clientId }))).body.error, 'unsupported_grant_type');
  });

  test('deny sends the AI back with access_denied and no code', async () => {
    const lane = openLane();
    const asked = await consentFor(lane, 'alice', { clientId: await register(lane) });
    const done = await form(lane, '/oauth/agent/consent', { consent: asked.consent, decision: 'deny' }, { origin: ORIGIN, cookie: `__Host-meng-consent=${asked.cookie}` });
    const back = new URL((/url=([^"]+)"/.exec(await done.text())?.[1] ?? '').replaceAll('&#38;', '&'));
    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('code'), null);
  });

  test('the consent form works only from this server, in the browser that signed in, once', async () => {
    const lane = openLane();
    const asked = await consentFor(lane, 'alice', { clientId: await register(lane) });
    const fields = { consent: asked.consent, decision: 'allow' };
    assert.equal(await codeOf(form(lane, '/oauth/agent/consent', fields, { origin: 'https://evil.example', cookie: `__Host-meng-consent=${asked.cookie}` })), 'forbidden');
    assert.equal(await codeOf(form(lane, '/oauth/agent/consent', fields, { origin: ORIGIN })), 'invalid_request');
    assert.equal((await form(lane, '/oauth/agent/consent', fields, { origin: ORIGIN, cookie: `__Host-meng-consent=${asked.cookie}` })).status, 200);
    assert.equal(await codeOf(form(lane, '/oauth/agent/consent', fields, { origin: ORIGIN, cookie: `__Host-meng-consent=${asked.cookie}` })), 'invalid_request');
  });

  test('registration and authorize refuse what they cannot trust', async () => {
    const lane = openLane();
    const register400 = async (uris: string[]) => (await lane.send('POST', '/oauth/agent/register', { body: { redirect_uris: uris } })).status;
    assert.equal(await register400(['http://evil.example/cb']), 400);
    assert.equal(await register400(['javascript:alert(1)']), 400);
    assert.equal(await register400([]), 400);
    const clientId = await register(lane);
    const tampered = clientId.replace(/^mcp_./, (head) => (head.endsWith('A') ? 'mcp_B' : 'mcp_A'));
    const authorize = (client: string, redirect: string) => lane.send('GET', `/oauth/agent/authorize?${new URLSearchParams({
      response_type: 'code', client_id: client, redirect_uri: redirect, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256',
    })}`);
    assert.equal(await codeOf(authorize(tampered, CLAUDE)), 'invalid_request');
    assert.equal(await codeOf(authorize(clientId, 'https://evil.example/cb')), 'invalid_request');
    const noPkce = await lane.send('GET', `/oauth/agent/authorize?${new URLSearchParams({ response_type: 'token', client_id: clientId, redirect_uri: CLAUDE })}`);
    assert.equal(noPkce.headers.get('location'), null, 'a fault is not redirected, so a registered address cannot turn this server into an open redirector');
    assert.equal((await json(noPkce)).body.error, 'invalid_request');
    const spoofed = await lane.send('POST', '/oauth/agent/register', { body: { redirect_uris: [CLAUDE], client_name: 'Cla\u202eude\u200b' } });
    assert.equal((await json(spoofed)).body.client_name, 'Claude', 'format characters such as a right-to-left override are dropped from the name');
  });

  test('a loopback client may come back on any port, and is shown as an app on this computer', async () => {
    const lane = openLane();
    const clientId = await register(lane, ['http://localhost/callback'], 'Claude Code');
    const ai = await connect(lane, 'alice', { clientId, redirect: 'http://localhost:43117/callback' });
    assert.equal((await mcp(lane, ai.access, 'ping')).status, 200);
    const { page } = await consentFor(lane, 'bob', { clientId, redirect: 'http://localhost:5000/callback' });
    assert.match(page, /Một ứng dụng trên máy này muốn dùng/);
  });

  test('an unknown method is a JSON-RPC error, and a lemma the AI typed in another case still matches', async () => {
    const lane = openLane();
    const ai = await connect(lane, 'alice');
    const unknown = await json(await mcp(lane, ai.access, 'resources/list'));
    assert.equal((unknown.body.error as { code: number }).code, -32601);
    seed(lane, (await signIn(lane, 'alice')).user);
    assert.equal((await tool(lane, ai.access, 'get_word', { word: 'MITIGATE' })).value.word, 'mitigate');
  });
});
