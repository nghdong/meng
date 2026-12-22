import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebMeng } from '@meng/client/web';
import { HELD_KEY, HELD_KEY_FEATURE } from '@meng/domain';
import { FAKE_KMS_KEY, PEER, openLane, signIn } from '../../apps/server/test/kit.ts';

const SECRET = `sk-ant-api03-${'x'.repeat(80)}Lm4q`;

test('the webapp sends a key, changes it and deletes it, and reads the refusal of the server', async () => {
  const lane = openLane({ MENG_KMS_KEY: FAKE_KMS_KEY, MENG_BACKUP_DAYS: '14' });
  const { access } = await signIn(lane, 'alice');
  const { heldKey, config } = createWebMeng({
    baseUrl: 'https://meng.test',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('authorization', `Bearer ${access}`);
      return lane.app.fetch(request, PEER);
    },
  });
  assert.ok((await config()).api.features.includes(HELD_KEY_FEATURE));
  assert.equal((await heldKey.status()).key, null);
  const deposit = { provider: 'anthropic', model: 'claude-haiku-5-5', secret: SECRET, capMicroUsd: HELD_KEY.defaultCap, mine: true } as const;
  await assert.rejects(heldKey.send({ ...deposit, secret: SECRET.replace(/....$/, 'nope') }), { code: 'held_key_rejected' });
  assert.equal((await heldKey.send(deposit)).key?.hint, 'Lm4q');
  const changed = await heldKey.change({ paused: true, capMicroUsd: HELD_KEY.caps[0] });
  assert.deepEqual([changed.key?.state, changed.key?.pausedBy, changed.key?.capMicroUsd], ['paused', 'owner', HELD_KEY.caps[0]]);
  assert.equal((await heldKey.delete()).key, null);
});
