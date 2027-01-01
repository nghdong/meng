import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GroupStatus, HeldKeyView } from '@meng/domain';
import { translator } from '@meng/ui/i18n';
import type { PayerState } from '../src/background/payer.ts';
import { NO_PAYER, createPayer, payerStateOf } from '../src/background/payer.ts';
import { HELD, JOINED, LED, groupOf } from './payers-kit.ts';

const HOUR = 3_600_000;
/** An account whose server answers `held` and `group`, and a device that keeps what the payer note stores. */
function world(at: { held?: HeldKeyView | null; group?: GroupStatus; user?: string | null; features?: string[] } = {}) {
  const now = { held: at.held ?? null, group: at.group ?? groupOf({}), user: at.user === undefined ? 'u1' : at.user, clock: 1_000_000, down: false };
  let state: PayerState | null = null;
  let reads = 0;
  const payer = createPayer({
    user: async () => now.user, features: async () => at.features ?? ['held_key', 'groups'],
    held: async () => { reads++; if (now.down) throw { code: 'offline' }; return now.held; }, group: async () => { if (now.down) throw { code: 'offline' }; return now.group; },
    read: async () => payerStateOf(structuredClone(state)), write: async (next) => { state = next; }, translate: async () => translator('vi'), now: () => now.clock,
  });
  return { payer, now, reads: () => reads, state: () => state };
}

test('the tooltip names who paid, and says nothing to a person who only ever has Meng\'s lookups', async () => {
  const plain = world();
  assert.deepEqual(await plain.payer.paid('personal_quota'), NO_PAYER);
  assert.deepEqual(await world({ user: null }).payer.paid('anonymous_pool'), NO_PAYER, 'a guest');
  assert.deepEqual(await world().payer.paid('a_payer_of_a_newer_server'), NO_PAYER);
  assert.equal((await world({ held: HELD }).payer.paid('held_key')).who, 'Tra bằng AI cá nhân của bạn');
  assert.equal((await world({ user: null }).payer.paid('byok')).who, 'Tra bằng AI cá nhân của bạn');
  assert.equal((await world({ group: groupOf({ joined: JOINED }) }).payer.paid('group_key')).who, 'Tra bằng AI của nhóm Lớp 11A2');
  assert.equal((await world({ group: groupOf({ joined: { ...JOINED, uses: false } }) }).payer.paid('personal_quota')).who, 'Tra bằng lượt Meng');
});

test('the card says once that Meng changed the payer, with the reason, and nothing on the way back up', async () => {
  const { payer, now } = world({ group: groupOf({ joined: JOINED }) });
  assert.equal((await payer.paid('group_key')).notice, null);
  now.group = groupOf({ joined: { ...JOINED, usedToday: 100 } });
  assert.equal((await payer.paid('personal_quota')).notice, 'Nhóm đã hết lượt hôm nay, giờ dùng lượt Meng.');
  assert.equal((await payer.paid('personal_quota')).notice, null, 'only the first lookup after the change');
  now.group = groupOf({ joined: JOINED });
  assert.equal((await payer.paid('group_key')).notice, null);
  now.group = groupOf({ joined: { ...JOINED, state: 'paused' } });
  assert.equal((await payer.paid('personal_quota')).notice, 'Nhóm đang tạm dừng, giờ dùng lượt Meng.', 'a later change is told again');
});

test('two lookups at once say the change on one card only', async () => {
  const { payer, now } = world({ group: groupOf({ joined: JOINED }) });
  await payer.paid('group_key');
  now.group = groupOf({ joined: { ...JOINED, spentToday: true } });
  const said = await Promise.all([payer.paid('personal_quota'), payer.paid('personal_quota')]);
  assert.equal(said.filter((one) => one.notice !== null).length, 1);
});

test('an own AI that stops hands on to the group, and the line names the reason; what the person did themselves is not told', async () => {
  const both = world({ held: HELD, group: groupOf({ joined: JOINED }) });
  await both.payer.paid('held_key');
  both.now.held = { ...HELD, state: 'resting', trouble: 'no_credit' };
  assert.equal((await both.payer.paid('group_key')).notice, 'AI cá nhân đang nghỉ, giờ dùng AI của nhóm.');

  const after = async (held: HeldKeyView | null) => {
    const one = world({ held: HELD, group: groupOf({ led: LED }) });
    await one.payer.paid('held_key');
    one.now.held = held;
    return (await one.payer.paid('personal_quota')).notice;
  };
  assert.equal(await after({ ...HELD, state: 'capped' }), 'AI cá nhân đã chạm trần, giờ dùng lượt Meng.');
  assert.equal(await after({ ...HELD, state: 'paused', pausedBy: 'owner' }), null);
  assert.equal(await after(null), null, 'deleted on the web');
  assert.notEqual(await after({ ...HELD, state: 'paused', pausedBy: 'operator' }), null);
});

test('a person taken out of a group, who left it or who turned its AI off reads nothing about it on a card', async () => {
  for (const group of [groupOf({ removed: { name: 'Lớp 11A2', lead: 'Chị Hà' } }), groupOf({}), groupOf({ joined: { ...JOINED, uses: false } })]) {
    const one = world({ group: groupOf({ joined: JOINED }) });
    await one.payer.paid('group_key');
    one.now.group = group;
    assert.equal((await one.payer.paid('personal_quota')).notice, null);
  }
});

test('one lookup the vendor was too busy for says nothing, and the change is still told when it turns out to last', async () => {
  const { payer, now } = world({ group: groupOf({ joined: JOINED }) });
  await payer.paid('group_key');
  assert.equal((await payer.paid('personal_quota')).notice, null);
  now.down = true;
  assert.equal((await payer.paid('personal_quota')).notice, null, 'the server could not say why');
  now.down = false;
  now.group = groupOf({ joined: { ...JOINED, state: 'resting' } });
  assert.equal((await payer.paid('personal_quota')).notice, 'AI của nhóm đang nghỉ, giờ dùng lượt Meng.');
});

test('the server is asked how things stand once an hour at most, once a day for a person with neither, and never when it has neither feature', async () => {
  const some = world({ group: groupOf({ joined: JOINED }) });
  for (let n = 0; n < 5; n++) await some.payer.paid('group_key');
  assert.equal(some.reads(), 1);
  some.now.clock += HOUR;
  await some.payer.paid('group_key');
  assert.equal(some.reads(), 2);
  const none = world();
  await none.payer.paid('personal_quota');
  none.now.clock += 23 * HOUR;
  await none.payer.paid('personal_quota');
  assert.equal(none.reads(), 1);
  const old = world({ features: [] });
  await old.payer.paid('personal_quota');
  assert.equal(old.reads(), 0);
});

test('another account on this device starts anew, and signing out forgets', async () => {
  const { payer, now, state } = world({ group: groupOf({ joined: JOINED }) });
  await payer.paid('group_key');
  now.user = 'u2';
  now.group = groupOf({ joined: { ...JOINED, usedToday: 100 } });
  assert.equal((await payer.paid('personal_quota')).notice, null, 'the last payer was another person\'s');
  await payer.forget();
  assert.equal(state(), null);
  assert.equal(payerStateOf({ user: 3 }), null);
});

test('after the keys of this device failed, the button names the AI that would pay, and keeps its own words for Meng\'s lookups', async () => {
  const next = async (at: Parameters<typeof world>[0]) => (await world(at).payer.next()).next;
  assert.equal(await next({ held: HELD, group: groupOf({ joined: JOINED }) }), 'Tra bằng AI cá nhân gửi ở Meng');
  assert.equal(await next({ group: groupOf({ joined: JOINED }) }), 'Tra bằng AI của nhóm');
  assert.equal(await next({ group: groupOf({ joined: { ...JOINED, usedToday: 100 } }) }), null);
  assert.equal(await next({ held: { ...HELD, state: 'capped' } }), null);
  assert.equal(await next({}), null);
  assert.equal(await next({ user: null }), null);
});
