import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { GroupStatus } from '@meng/domain';
import { GROUP, HELD_KEY } from '@meng/domain';
import { run } from '@meng/server';
import type { Lane } from './kit.ts';
import { FAKE_KMS_KEY, ORIGIN, capture, codeOf, events, guestToken, json, openLane, signIn, webSignIn } from './kit.ts';

const ON = { MENG_KMS_KEY: FAKE_KMS_KEY };
const SECRET = `sk-ant-api03-${'x'.repeat(80)}Lm4q`;
const DRAFT = { name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50 };
const statusOf = async (response: Promise<Response>): Promise<GroupStatus> => {
  const { status, body } = await json(await response);
  assert.equal(status, 200, JSON.stringify(body));
  return body as unknown as GroupStatus;
};
async function lead(lane: Lane, subject = 'ha'): Promise<{ access: string; code: string }> {
  const { access } = await signIn(lane, subject);
  await lane.send('POST', '/v1/held-key', { token: access, body: { provider: 'anthropic', model: 'claude-haiku-5-5', secret: SECRET, capMicroUsd: HELD_KEY.defaultCap, mine: true } });
  const { led } = await statusOf(lane.send('POST', '/v1/group', { token: access, body: DRAFT }));
  return { access, code: led?.invite.code ?? assert.fail('no invite') };
}
const joined = (lane: Lane, token: string, code: string) => statusOf(lane.send('POST', '/v1/group/join', { token, body: { code, name: 'Minh Anh', leave: false } }));

describe('Test 46: groups over HTTP', () => {
  test('a server with no KMS key has no groups', async () => {
    const lane = openLane();
    const { access } = await signIn(lane, 'ha');
    assert.equal(await codeOf(lane.send('GET', '/v1/group', { token: access })), 'not_found');
    assert.equal(await codeOf(lane.send('GET', '/v1/invites/7KQ2M-9R4TX')), 'not_found');
  });

  test('from the invite to a lookup on the lead\'s key, and the lead sees a count, a name and a masked email', async () => {
    const lane = openLane(ON);
    const { access: ha, code } = await lead(lane);
    const invite = await json(await lane.send('GET', `/v1/invites/${code}`));
    assert.deepEqual({ ...invite.body, id: '' }, { id: '', name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50, full: false }, 'the public page shows two names and the seats');
    const { access: minh } = await signIn(lane, 'minhanh');
    assert.equal((await joined(lane, minh, code)).joined?.uses, true);
    const { names, done } = await events(await lane.send('POST', '/v1/lookups', { token: minh, body: { capture: capture(), force: false } })) as unknown as { names: string[]; done?: unknown };
    assert.equal(names.at(-1), 'done', String(done));
    assert.deepEqual(lane.apiKeys, [SECRET]);
    const text = await (await lane.send('GET', '/v1/group', { token: ha })).text();
    const { led } = JSON.parse(text) as GroupStatus;
    assert.deepEqual(led?.members.map(({ name, email, usedToday }) => [name, email, usedToday]), [['Minh Anh', 'mi***@example.com', 1]]);
    assert.ok(!text.includes('minhanh') && !text.includes(capture().text), 'the lead sees more than counts');
    const { joined: seen } = await statusOf(lane.send('GET', '/v1/group', { token: minh }));
    assert.ok(!JSON.stringify(seen).includes('@') && !JSON.stringify(seen).includes('Lm4q'), 'a member sees the lead\'s email or key');
  });

  test('a session revoked in the webapp opens no group route with what is left of its access token', async () => {
    const lane = openLane(ON);
    const { access } = await lead(lane);
    const thief = await signIn(lane, 'ha');
    assert.equal((await lane.send('DELETE', `/v1/grants/${thief.grant}`, { token: access })).status, 204);
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/v1/group'], ['POST', '/v1/group', DRAFT], ['DELETE', '/v1/group'], ['POST', '/v1/group/change', { paused: true }], ['POST', '/v1/group/invite'],
      ['POST', '/v1/group/remove', { member: 'm' }], ['POST', '/v1/group/join', { code: '22222-22222', name: 'Ha', leave: false }], ['POST', '/v1/group/leave'], ['POST', '/v1/group/use', { uses: false }],
    ];
    for (const [method, path, body] of routes) assert.equal(await codeOf(lane.send(method, path, { token: thief.access, body })), 'session_expired', `${method} ${path}`);
    assert.equal((await statusOf(lane.send('GET', '/v1/group', { token: access }))).led?.state, 'ready');
  });

  test('a guest has no group, the webapp needs its own origin, and an invite code is checked before it is looked up', async () => {
    const lane = openLane(ON);
    const { code } = await lead(lane);
    const body = { code, name: 'Minh Anh', leave: false };
    assert.equal(await codeOf(lane.send('POST', '/v1/group/join', { token: await guestToken(lane), body })), 'unauthenticated');
    const cookie = await webSignIn(lane, 'minh');
    assert.equal(await codeOf(lane.send('POST', '/v1/group/join', { cookie, body })), 'forbidden');
    assert.equal(await codeOf(lane.send('POST', '/v1/group/join', { cookie, body, headers: { origin: ORIGIN } })), 'ok');
    assert.equal(await codeOf(lane.send('GET', '/v1/invites/x')), 'invalid_request');
    assert.equal(await codeOf(lane.send('GET', '/v1/invites/22222-22222')), 'invite_expired');
  });

  test('the lead changes, renews, removes and deletes, and the member turns it off and leaves', async () => {
    const lane = openLane(ON);
    const { access: ha, code } = await lead(lane);
    const { access: minh } = await signIn(lane, 'minh');
    await joined(lane, minh, code);
    const as = (token: string, method: string, path: string, body?: unknown) => statusOf(lane.send(method, path, { token, body }));
    const changed = (await as(ha, 'POST', '/v1/group/change', { paused: true, size: 30, perDay: 200 })).led;
    assert.deepEqual([changed?.state, changed?.pausedBy, changed?.size, changed?.perDay], ['paused', 'owner', 30, 200]);
    assert.equal((await as(minh, 'POST', '/v1/group/use', { uses: false })).joined?.uses, false);
    const renewed = (await as(ha, 'POST', '/v1/group/invite')).led;
    assert.notEqual(renewed?.invite.code, code);
    assert.equal(renewed?.invite.until, lane.now + GROUP.inviteMs);
    assert.deepEqual((await as(ha, 'POST', '/v1/group/remove', { member: renewed?.members[0]?.id })).led?.members, []);
    assert.deepEqual((await as(minh, 'GET', '/v1/group')).removed, { name: 'Lớp 11A2', lead: 'Chị Hà' });
    assert.equal((await as(minh, 'POST', '/v1/group/leave')).removed, null);
    assert.equal((await as(ha, 'DELETE', '/v1/group')).led, null);
    assert.equal(await codeOf(lane.send('DELETE', '/v1/group', { token: ha })), 'not_found');
  });

  test('meng groups lists the groups and pauses one, and its lead cannot get around it until it is resumed', async () => {
    const lane = openLane(ON);
    const { access, code } = await lead(lane);
    const id = (await statusOf(lane.send('GET', '/v1/group', { token: access }))).led?.id ?? '';
    const lines: string[] = [];
    const log = mock.method(console, 'log', (line: string) => { lines.push(line); });
    const err = mock.method(console, 'error', () => {});
    const command = (...args: string[]) => run(['groups', ...args], { MENG_DB: lane.file });
    const codes = [await command('list'), await command('pause', id), await command('pause', 'nobody'), await command('pause'), await command()];
    assert.deepEqual(codes, [0, 0, 1, 2, 2]);
    assert.ok(lines[1]?.startsWith(`${id}\tLớp 11A2\tChị Hà\tha@example.com\t0\t10\t50\t-\t`), lines[1]);
    assert.equal((await statusOf(lane.send('POST', '/v1/group/change', { token: access, body: { paused: false } }))).led?.pausedBy, 'operator');
    assert.equal(await codeOf(lane.send('GET', `/v1/invites/${code}`)), 'invite_expired');

    const again = (token: string) => codeOf(lane.send('POST', '/v1/group', { token, body: DRAFT }));
    await lane.send('DELETE', '/v1/group', { token: access });
    assert.equal(await again(access), 'group_blocked');
    assert.equal((await lane.send('POST', '/v1/me/delete', { token: access, body: { confirm: 'delete' } })).status, 204);
    const { access: back } = await signIn(lane, 'ha');
    await lane.send('POST', '/v1/held-key', { token: back, body: { provider: 'anthropic', model: 'claude-haiku-5-5', secret: SECRET, capMicroUsd: HELD_KEY.defaultCap, mine: true } });
    assert.equal(await again(back), 'group_blocked');
    lines.length = 0;
    assert.equal(await command('list'), 0);
    assert.deepEqual(lines.slice(1), [`${id}\t(deleted)\t-\t-\t0\t-\t-\toperator\t-`]);
    assert.deepEqual([await command('resume', id), await command('resume', id)], [0, 1]);
    assert.equal(await again(back), 'ok');
    log.mock.restore();
    err.mock.restore();
  });
});
