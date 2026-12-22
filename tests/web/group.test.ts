import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MengLibrary } from '@meng/client';
import { createWebMeng } from '@meng/client/web';
import { GROUP_FEATURE, HELD_KEY } from '@meng/domain';
import { FAKE_KMS_KEY, PEER, openLane, signIn } from '../../apps/server/test/kit.ts';

test('the webapp starts a group, and another account joins it from the code, leaves, and reports it', async () => {
  const lane = openLane({ MENG_KMS_KEY: FAKE_KMS_KEY });
  const webFor = (access: string | null): MengLibrary => createWebMeng({
    baseUrl: 'https://meng.test',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (access !== null) request.headers.set('authorization', `Bearer ${access}`);
      return lane.app.fetch(request, PEER);
    },
  });
  const [ha, hoa] = [webFor((await signIn(lane, 'ha')).access), webFor((await signIn(lane, 'hoa')).access)];
  assert.ok((await ha.config()).api.features.includes(GROUP_FEATURE));
  await assert.rejects(ha.group.create({ name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50 }), { code: 'no_held_key' });
  await ha.heldKey.send({ provider: 'anthropic', model: 'claude-haiku-5-5', secret: `sk-ant-api03-${'x'.repeat(80)}Lm4q`, capMicroUsd: HELD_KEY.defaultCap, mine: true });
  const { led } = await ha.group.create({ name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50 });
  assert.ok(led !== null);

  const invite = await webFor(null).group.invite(led.invite.code);
  assert.deepEqual([invite.name, invite.lead, invite.perDay], ['Lớp 11A2', 'Chị Hà', 50]);
  assert.equal((await hoa.group.join({ code: led.invite.code, name: 'Hoà', leave: false })).joined?.uses, true);
  assert.equal((await hoa.group.use(false)).joined?.uses, false);
  const report = await hoa.group.report({ kind: 'bug', message: 'không phải lớp em', replyTo: null, details: [{ key: 'group', value: invite.id }], images: [] });
  assert.deepEqual(lane.store.read.report(report.id)?.details, [{ key: 'group', value: led.id }]);

  const [member] = (await ha.group.status()).led?.members ?? [];
  assert.ok(member !== undefined);
  assert.notEqual((await ha.group.remove(member.id)).led?.invite.code, led.invite.code);
  assert.deepEqual((await hoa.group.status()).removed, { name: 'Lớp 11A2', lead: 'Chị Hà' });
  assert.deepEqual(await hoa.group.leave(), { led: null, joined: null, removed: null });
  await assert.rejects(webFor(null).group.invite(led.invite.code), { code: 'invite_expired' });
  assert.equal((await ha.group.renew()).led?.members.length, 0);
  assert.equal((await ha.group.change({ paused: true })).led?.state, 'paused');
  assert.equal((await ha.group.delete()).led, null);
});
