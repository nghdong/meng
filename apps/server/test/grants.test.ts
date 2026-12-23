import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BRIDGE_SECONDS, FAREWELL_SECONDS } from '../src/oauth-pages.ts';
import { googleIdp } from '../src/oauth.ts';
import { authorizationCode, capture, codeOf, guestToken, json, openLane, ORIGIN, REDIRECT, setCookie, signIn, webAuthorize, webCallback, webSignIn } from './kit.ts';

const DAY = 86_400_000;
const refresh = (lane: ReturnType<typeof openLane>, secret: string) => lane.send('POST', '/oauth/token', { body: { grant_type: 'refresh_token', refresh_token: secret } });

describe('token kinds', () => {
  test('sign-in through the fake Google gives an access token, a grant secret, and the grant id', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    assert.match(alice.secret, /^mgs_/);
    const me = await json(await lane.send('GET', '/v1/me', { token: alice.access }));
    assert.deepEqual(me.body.principal, { kind: 'user', email: 'alice@example.com' });
  });

  test('a grant secret is not a Bearer token, and an access or guest token is not a grant secret', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: alice.secret })), 'unauthenticated');
    assert.equal(await codeOf(refresh(lane, alice.access)), 'session_expired');
    assert.equal(await codeOf(refresh(lane, await guestToken(lane))), 'session_expired');
    assert.equal(await codeOf(refresh(lane, 'mgs_unknown')), 'session_expired');
  });

  test('a guest token reaches guest routes only', async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    assert.deepEqual((await json(await lane.send('GET', '/v1/me', { token }))).body.principal, { kind: 'guest' });
    assert.equal(await codeOf(lane.send('POST', '/v1/me/delete', { token, body: { confirm: 'delete' } })), 'unauthenticated');
    assert.equal(await codeOf(lane.send('POST', '/oauth/revoke', { token })), 'unauthenticated');
  });

  test('a token signed with another key, or an expired access token, is unauthenticated', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const rotated = openLane({ MENG_SIGNING_KEY: 'z'.repeat(40) });
    assert.equal(await codeOf(rotated.send('GET', '/v1/me', { token: await guestToken(lane) })), 'unauthenticated');
    lane.now += 15 * 60_000;
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: alice.access })), 'unauthenticated');
    const fresh = await json(await refresh(lane, alice.secret));
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: String(fresh.body.access_token) })), 'ok');
  });
});

describe('grants', () => {
  test('a revoked grant gives session_expired on the next exchange', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    assert.equal((await lane.send('POST', '/oauth/revoke', { token: alice.access })).status, 204);
    assert.equal(await codeOf(refresh(lane, alice.secret)), 'session_expired');
  });

  test('a grant used within 180 days stays alive past 180 days; one left idle for 180 days expires', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    for (let n = 0; n < 3; n++) {
      lane.now += 100 * DAY;
      assert.equal(await codeOf(refresh(lane, alice.secret)), 'ok');
    }
    lane.now += 180 * DAY + 1;
    assert.equal(await codeOf(refresh(lane, alice.secret)), 'session_expired');
  });

  test('deleting the account breaks its access token and its grant secret', async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    assert.equal((await lane.send('POST', '/v1/me/delete', { token: alice.access, body: { confirm: 'delete' } })).status, 204);
    const access = await lane.send('GET', '/v1/me', { token: alice.access });
    const secret = await refresh(lane, alice.secret);
    assert.deepEqual([access.status, secret.status], [401, 401]);
    assert.equal(await codeOf(lane.send('POST', '/v1/lookups', { token: alice.access, body: { capture: capture(), force: false } })), 'unauthenticated');
    const again = await signIn(lane, 'alice');
    assert.notEqual(again.user, alice.user);
  });
});

describe('authorization code', () => {
  test('PKCE: the code is single use and needs its verifier; the redirect must be an allowed extension', async () => {
    const lane = openLane();
    const start = (redirect: string, method = 'S256') => lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: redirect, code_challenge: 'c'.repeat(43), code_challenge_method: method })}`);
    assert.equal(await codeOf(start('https://evil.chromiumapp.org/cb')), 'invalid_request');
    assert.equal(await codeOf(start('https://meng.test/cb')), 'invalid_request');
    assert.equal(await codeOf(start(REDIRECT, 'plain')), 'invalid_request');
    const authorize = await start(REDIRECT);
    const state = new URL(authorize.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = new URL((await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, code: 'carol' })}`)).headers.get('location') ?? '');
    const code = back.searchParams.get('code');
    assert.equal(await codeOf(lane.send('POST', '/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: 'wrong'.repeat(9) } })), 'invalid_request');
    assert.equal(await codeOf(lane.send('POST', '/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: 'wrong'.repeat(9) } })), 'invalid_request');
    assert.equal(await codeOf(lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, code: 'carol' })}`)), 'invalid_request');
  });

  test('a sign-in keeps no long state, and past 10,000 waiting the oldest gives way to the new', { timeout: 30_000 }, async () => {
    const lane = openLane();
    const query = (state: string) => new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', state });
    assert.equal((await lane.send('GET', `/oauth/authorize?${query('s'.repeat(2000))}`)).status, 302);
    assert.equal(await codeOf(lane.send('GET', `/oauth/authorize?${query('s'.repeat(4096))}`)), 'invalid_request');
    assert.equal(await codeOf(lane.send('GET', `/oauth/agent/authorize?${query('s'.repeat(4096))}`)), 'invalid_request');

    const start = async (n: number) => {
      const response = await lane.send('GET', '/oauth/authorize?client=web', { peer: `10.0.${n >> 8}.${n & 255}` });
      return new URL(response.headers.get('location') ?? '').searchParams.get('state') ?? '';
    };
    const finish = async (state: string) => (await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, code: 'carol' })}`, { headers: { cookie: `__Host-meng-login=${state}` } })).status;
    const oldest = await start(0);
    const second = await start(1);
    for (let n = 2; n <= 10_000; n++) await start(n);
    assert.deepEqual([await finish(oldest), await finish(second), await finish(await start(10_001))], [422, 302, 302]);
  });

  test('an extension whose id the server does not allow goes back to itself with extension_not_allowed, and nothing else', async () => {
    const lane = openLane();
    const stranger = 'https://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org/';
    const authorize = await lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: stranger, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', state: 's9' })}`);
    assert.equal(authorize.status, 302);
    const back = new URL(authorize.headers.get('location') ?? '');
    assert.deepEqual([back.origin + back.pathname, [...back.searchParams.keys()].sort(), back.searchParams.get('error'), back.searchParams.get('state')], [stranger, ['error', 'state'], 'extension_not_allowed', 's9']);
    for (const other of ['https://evil.chromiumapp.org/', 'https://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org.evil.test/', 'http://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org/']) {
      assert.equal(await codeOf(lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: other, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' })}`)), 'invalid_request');
    }
  });

  test('with ui, the window shows Meng pages before and after Google, which move on by themselves', async () => {
    const lane = openLane();
    const authorize = await lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', state: 's2', ui: 'vi' })}`);
    assert.equal(authorize.status, 200);
    assert.match(authorize.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const bridge = await authorize.text();
    assert.match(bridge, /Bay sang Google\./);
    assert.doesNotMatch(bridge, /<script/);
    // Browsers drop the fraction of a refresh time, so each page names whole seconds, at least one.
    assert.ok(Number.isInteger(BRIDGE_SECONDS) && Number.isInteger(FAREWELL_SECONDS) && FAREWELL_SECONDS >= 1);
    assert.match(bridge, new RegExp(`content="${BRIDGE_SECONDS};url=`));
    assert.ok(bridge.includes(`animation:fill ${BRIDGE_SECONDS}s`) && bridge.includes('class="timer"'));
    const google = new URL((/http-equiv="refresh" content="[\d.]+;url=([^"]+)"/.exec(bridge)?.[1] ?? '').replaceAll('&#38;', '&'));
    assert.equal(google.origin, 'https://idp.test');
    const callback = await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state: google.searchParams.get('state') ?? '', code: 'erin' })}`);
    assert.equal(callback.status, 200);
    const farewell = await callback.text();
    assert.match(farewell, /Xong rồi\./);
    assert.match(farewell, new RegExp(`content="${FAREWELL_SECONDS};url=[^]*animation:fill ${FAREWELL_SECONDS}s`));
    const back = new URL((/http-equiv="refresh" content="[\d.]+;url=([^"]+)"/.exec(farewell)?.[1] ?? '').replaceAll('&#38;', '&'));
    assert.deepEqual([back.origin + back.pathname, back.searchParams.get('state'), back.searchParams.get('code') !== null], [REDIRECT, 's2', true]);
    const english = await lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', ui: 'en' })}`);
    assert.match(await english.text(), /Off to Google\./);
  });

  test('Google always shows its account chooser, so the user sees which account signs in', () => {
    const url = new URL(googleIdp({ kind: 'google', clientId: 'id', clientSecret: 'secret' }).authorizeUrl({ state: 's', redirectUri: 'https://meng.test/cb', loginHint: null }));
    assert.equal(url.searchParams.get('prompt'), 'select_account');
  });

  test('the client secret goes to Google and follows no redirect', async (t) => {
    const asked = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 400 }));
    await assert.rejects(googleIdp({ kind: 'google', clientId: 'id', clientSecret: 'secret' }).identify({ code: 'c', redirectUri: 'https://meng.test/cb' }));
    const [url, init] = asked.mock.calls[0]?.arguments as unknown as [string, RequestInit];
    assert.deepEqual([new URL(url).host, init.redirect], ['oauth2.googleapis.com', 'error']);
  });

  test('a code exchanged with its own verifier is refused the second time', async () => {
    const lane = openLane();
    const { code, verifier } = await authorizationCode(lane, 'dave');
    const exchange = () => lane.send('POST', '/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier } });
    assert.equal(await codeOf(exchange()), 'ok');
    assert.equal(await codeOf(exchange()), 'invalid_request');
  });

  test('a declined Google sign-in returns access_denied to the extension', async () => {
    const lane = openLane();
    const authorize = await lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', state: 's1' })}`);
    const state = new URL(authorize.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = new URL((await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, error: 'access_denied' })}`)).headers.get('location') ?? '');
    assert.deepEqual([back.origin + back.pathname, back.searchParams.get('error'), back.searchParams.get('state')], [REDIRECT, 'access_denied', 's1']);
  });
});

describe('web session', () => {
  const me = (lane: ReturnType<typeof openLane>, cookie: string) => codeOf(lane.send('GET', '/v1/me', { cookie }));
  const grantsOf = async (lane: ReturnType<typeof openLane>, options: { cookie?: string; token?: string }) =>
    (await json(await lane.send('GET', '/v1/grants', options))).body as unknown as Array<{ id: string; client: string; lastUsedAt: number; current: boolean }>;

  test('the callback sets the __Host- session cookie, clears the nonce cookie, and goes home; the cookie reads as a web session', async () => {
    const lane = openLane();
    const { state, nonce } = await webAuthorize(lane);
    const callback = await webCallback(lane, state, nonce, 'alice');
    assert.deepEqual([callback.status, callback.headers.get('location')], [302, `${ORIGIN}/`]);
    const [session, login] = callback.headers.getSetCookie();
    assert.match(session, /^__Host-meng=mgs_[A-Za-z0-9_-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=15552000$/);
    assert.equal(login, '__Host-meng-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    const secret = setCookie(callback, '__Host-meng') ?? '';
    assert.deepEqual((await json(await lane.send('GET', '/v1/me', { cookie: secret }))).body.principal, { kind: 'user', email: 'alice@example.com' });
    assert.deepEqual((await grantsOf(lane, { cookie: secret })).map(({ client, current }) => ({ client, current })), [{ client: 'web', current: true }]);
  });

  test('the web secret is not a Bearer token or a refresh token, and a cookie without a live web grant is session_expired', async () => {
    const lane = openLane();
    const secret = await webSignIn(lane, 'alice');
    const extension = await signIn(lane, 'alice');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { token: secret })), 'unauthenticated');
    assert.equal(await codeOf(refresh(lane, secret)), 'session_expired');
    assert.equal(await me(lane, 'mgs_unknown'), 'session_expired');
    assert.equal(await me(lane, extension.access), 'session_expired');
    assert.equal(await me(lane, extension.secret), 'session_expired');
    assert.equal(await codeOf(lane.send('GET', '/v1/me', { cookie: secret, token: 'not-a-token' })), 'unauthenticated');
    assert.equal(await me(lane, secret), 'ok');
  });

  test('revoking a web session, by POST /oauth/revoke with the cookie or DELETE /v1/grants from another session, works on the next request', async () => {
    const lane = openLane();
    const first = await webSignIn(lane, 'alice');
    const revoke = await lane.send('POST', '/oauth/revoke', { cookie: first, headers: { origin: ORIGIN } });
    assert.equal(revoke.status, 204);
    assert.deepEqual(revoke.headers.getSetCookie(), ['__Host-meng=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0']);
    assert.equal(await me(lane, first), 'session_expired');

    const second = await webSignIn(lane, 'alice');
    const extension = await signIn(lane, 'alice');
    const listed = await grantsOf(lane, { token: extension.access });
    assert.deepEqual(listed.map(({ client, current }) => [client, current]).sort(), [['extension', true], ['web', false]]);
    const web = listed.find(({ client }) => client === 'web')?.id ?? '';
    assert.equal(await me(lane, second), 'ok');
    assert.equal((await lane.send('DELETE', `/v1/grants/${web}`, { token: extension.access })).status, 204);
    assert.equal(await me(lane, second), 'session_expired');
    assert.equal((await lane.send('DELETE', `/v1/grants/${web}`, { token: extension.access })).status, 204);
    assert.deepEqual((await grantsOf(lane, { token: extension.access })).map(({ client }) => client), ['extension']);
  });

  test('DELETE /v1/grants/{id} of another account answers not_found and revokes nothing', async () => {
    const lane = openLane();
    const bob = await webSignIn(lane, 'bob');
    const bobGrant = (await grantsOf(lane, { cookie: bob }))[0].id;
    const alice = await signIn(lane, 'alice');
    assert.equal(await codeOf(lane.send('DELETE', `/v1/grants/${bobGrant}`, { token: alice.access })), 'not_found');
    assert.equal(await codeOf(lane.send('DELETE', '/v1/grants/no-such-grant', { token: alice.access })), 'not_found');
    assert.equal(await me(lane, bob), 'ok');
  });

  test('a web session used every day lives past 180 days, its lastUsedAt moves once per UTC day, and 180 idle days end it', async () => {
    const lane = openLane();
    const secret = await webSignIn(lane, 'alice');
    const used = async () => (await grantsOf(lane, { cookie: secret })).find(({ current }) => current)?.lastUsedAt;
    const start = lane.now;
    for (let day = 1; day <= 200; day++) {
      lane.now = start + day * DAY;
      assert.equal(await used(), lane.now, `day ${day}`);
    }
    const answer = await lane.send('GET', '/v1/me', { cookie: secret });
    assert.equal(setCookie(answer, '__Host-meng'), secret, 'every answer to the web session sets the cookie again, so the browser keeps it while it is used');
    const morning = lane.now;
    lane.now += 3_600_000;
    assert.equal(await codeOf(lane.send('POST', '/v1/changes', { cookie: secret, headers: { origin: ORIGIN }, body: { changes: [] } })), 'ok');
    assert.equal(await used(), morning);
    lane.now = morning + 180 * DAY + 1;
    assert.equal(await me(lane, secret), 'session_expired');
  });

  test('a non-GET request with the cookie needs Origin equal to publicUrl; a Bearer request does not', async () => {
    const lane = openLane();
    const secret = await webSignIn(lane, 'alice');
    const extension = await signIn(lane, 'alice');
    const change = (headers: Record<string, string>, auth: { cookie?: string; token?: string }) => codeOf(lane.send('POST', '/v1/changes', { ...auth, headers, body: { changes: [] } }));
    assert.equal(await change({}, { cookie: secret }), 'forbidden');
    assert.equal(await change({ origin: 'https://evil.test' }, { cookie: secret }), 'forbidden');
    assert.equal(await change({ origin: `${ORIGIN}:8443` }, { cookie: secret }), 'forbidden');
    assert.equal(await codeOf(lane.send('POST', '/oauth/revoke', { cookie: secret, headers: { origin: 'https://evil.test' } })), 'forbidden');
    assert.equal(await me(lane, secret), 'ok');
    assert.equal(await change({ origin: ORIGIN }, { cookie: secret }), 'ok');
    assert.equal(await change({ origin: 'https://evil.test', cookie: `__Host-meng=${secret}` }, { token: extension.access }), 'ok');
  });

  test('a callback whose state does not match the nonce cookie, or that has no nonce cookie, is refused, and that login is spent', async () => {
    const lane = openLane();
    const mine = await webAuthorize(lane);
    const theirs = await webAuthorize(lane);
    assert.equal(await codeOf(webCallback(lane, theirs.state, mine.nonce, 'mallory')), 'invalid_request');
    assert.equal(await codeOf(webCallback(lane, mine.state, null, 'alice')), 'invalid_request');
    assert.equal(await codeOf(webCallback(lane, mine.state, mine.nonce, 'alice')), 'invalid_request');
    const fresh = await webAuthorize(lane);
    assert.equal((await webCallback(lane, fresh.state, fresh.nonce, 'alice')).status, 302);
  });

  test('a declined Google sign-in on the web clears the nonce cookie and goes home without a session', async () => {
    const lane = openLane();
    const { state, nonce } = await webAuthorize(lane);
    const back = await webCallback(lane, state, nonce, null);
    assert.deepEqual([back.status, back.headers.get('location')], [302, `${ORIGIN}/`]);
    assert.deepEqual(back.headers.getSetCookie(), ['__Host-meng-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0']);
  });

  test('the authorize step sets a 10-minute __Host- nonce cookie that is also the state', async () => {
    const lane = openLane();
    const authorize = await lane.send('GET', '/oauth/authorize?client=web');
    const state = new URL(authorize.headers.get('location') ?? '').searchParams.get('state');
    assert.deepEqual(authorize.headers.getSetCookie(), [`__Host-meng-login=${state}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`]);
    lane.now += 10 * 60_000;
    assert.equal(await codeOf(webCallback(lane, state ?? '', state, 'alice')), 'invalid_request');
  });

  test('a web sign-in opened at another host moves to publicUrl once, before any cookie is set', async () => {
    const lane = openLane();
    const authorize = (query: string, host: string) => lane.send('GET', `/oauth/authorize?${query}`, { headers: { host } });
    for (const host of ['0.0.0.0:8787', '127.0.0.1:8787', 'evil.test']) {
      const moved = await authorize('client=web&login_hint=carol', host);
      assert.deepEqual([moved.status, moved.headers.get('location'), moved.headers.getSetCookie()], [302, `${ORIGIN}/oauth/authorize?client=web&login_hint=carol&moved=1`, []], host);
    }
    for (const [query, host] of [['client=web', 'meng.test'], ['client=web', 'MENG.test'], ['client=web&moved=1', 'proxy.internal']]) {
      const started = await authorize(query, host);
      assert.equal(new URL(started.headers.get('location') ?? '').host, 'idp.test', `${query} at ${host}`);
      assert.notEqual(setCookie(started, '__Host-meng-login'), null);
    }
  });

  test('an extension sign-in does not depend on the host it was opened at', async () => {
    const lane = openLane();
    const query = new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' });
    const started = await lane.send('GET', `/oauth/authorize?${query}`, { headers: { host: '127.0.0.1:8787' } });
    assert.equal(new URL(started.headers.get('location') ?? '').host, 'idp.test');
  });

  test('deleting the account breaks the cookie', async () => {
    const lane = openLane();
    const secret = await webSignIn(lane, 'alice');
    assert.equal((await lane.send('POST', '/v1/me/delete', { cookie: secret, headers: { origin: ORIGIN }, body: { confirm: 'delete' } })).status, 204);
    assert.equal(await me(lane, secret), 'session_expired');
  });
});
