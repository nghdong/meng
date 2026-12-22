import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { KeyGroup } from '@meng/core/group';
import { changeGroup, createGroup, deleteGroup, groupInvite, groupStatus, joinGroup, leaveGroup, removeMember, renewInvite, resumeGroup, stopGroup, turnGroup } from '@meng/core/group';
import { changeHeldKey } from '@meng/core/held';
import type { GroupDraft, GroupStatus, Session, Timestamp } from '@meng/domain';
import { GROUP, HELD_KEY, cleanName, maskEmail } from '@meng/domain';
import type { Server } from './harness.ts';
import { DAY_MS, QUOTA, contentOf, entry, personal, project, used, userOf } from './harness.ts';
import { ANSWER, COST, CUT, DEAD, POOR, ask, deposit, heldServer, keyOf, spent } from './held-kit.ts';

const DRAFT: GroupDraft = { name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50 };
const groupOf = (server: Server, lead: Session): KeyGroup => server.store.read.ledGroup(userOf(lead)) ?? assert.fail('leads no group');
function create(server: Server, lead: Session, draft: Partial<GroupDraft> = {}): KeyGroup {
  deposit(server, lead);
  server.store.write((tx) => createGroup(tx, userOf(lead), { ...DRAFT, ...draft }, server.now));
  return groupOf(server, lead);
}
const join = (server: Server, user: Session, code: string, options: { name?: string; leave?: boolean } = {}): void =>
  server.store.write((tx) => joinGroup(tx, userOf(user), { code, name: options.name ?? 'Minh Anh', leave: options.leave ?? false }, server.now));
const statusOf = (server: Server, user: Session): GroupStatus =>
  groupStatus(server.store.read, server.store.read.account(userOf(user)) ?? assert.fail('no account'), false, server.now);
const quotaOf = (user: Session) => (user.principal.kind === 'user' ? user.principal.quota : assert.fail('a guest'));

describe('Test 46: a group on its lead\'s key', () => {
  test('a member\'s lookup goes on the lead\'s key: it costs neither Meng nor the member\'s quota, and the row names the group', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    const group = create(server, ha);
    join(server, minh, group.code);
    const { id, outcome } = await ask(server, minh);
    assert.deepEqual(server.asked, ['held Lm4q']);
    assert.ok(outcome.kind === 'answered');
    assert.equal(outcome.explained.receipt.payer, 'group_key');
    const row = entry(server, id);
    assert.deepEqual([row?.receipt.payer, row?.units, row?.receipt.costMicroUsd, row?.group], ['group_key', 0, COST, { id: group.id, lead: quotaOf(ha) }]);
    assert.deepEqual([used(server, personal(minh)), used(server, project())], [0, 0]);
    assert.deepEqual(spent(server, ha), { microUsd: COST, lookups: 1 });
    const { led } = statusOf(server, ha);
    assert.deepEqual([led?.usedToday, led?.members.map(({ name, usedToday }) => [name, usedToday])], [1, [['Minh Anh', 1]]]);
    assert.equal(contentOf(server, ha).entities.filter(({ type }) => type === 'lookup').length, 0, 'the lead\'s vault got the member\'s lookup');
  });

  test('a person\'s own key comes first, then the group\'s, then Meng\'s', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    join(server, minh, create(server, ha).code);
    deposit(server, minh, 'Own1');
    await ask(server, minh);
    server.says = DEAD;
    const { id } = await ask(server, minh);
    assert.deepEqual(server.asked, ['held Own1', 'held Own1', 'held Lm4q', 'pool']);
    assert.deepEqual([keyOf(server, minh).trouble, keyOf(server, ha).trouble], ['key_rejected', 'key_rejected']);
    assert.equal(entry(server, id)?.receipt.payer, 'personal_quota');
    assert.equal(entry(server, id)?.group, undefined);
  });

  test('a lead with no money sends the member on to the pool, and the member\'s next answer ends the rest of the key', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    join(server, minh, create(server, ha).code);
    server.says = POOR;
    await ask(server, minh);
    assert.deepEqual([statusOf(server, minh).joined?.state, statusOf(server, ha).led?.state, statusOf(server, minh).joined?.usedToday], ['resting', 'resting', 0]);
    await ask(server, minh);
    server.now = (server.now + HELD_KEY.restMs) as Timestamp;
    server.says = ANSWER;
    await ask(server, minh);
    assert.deepEqual(server.asked, ['held Lm4q', 'pool', 'pool', 'held Lm4q']);
    assert.equal(keyOf(server, ha).trouble, null);
  });

  test('a call that broke after it left counts for the member and the lead', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    join(server, minh, create(server, ha).code);
    server.says = CUT;
    await ask(server, minh);
    assert.deepEqual(server.asked, ['held Lm4q']);
    assert.equal(statusOf(server, minh).joined?.usedToday, 1);
    assert.equal(spent(server, ha).microUsd, HELD_KEY.holdMicroUsd);
  });

  test('past a member\'s day, or the whole group\'s, only the pool answers, until the next day', async () => {
    const server = heldServer();
    const [ha, minh, lan] = [server.signUp('ha'), server.signUp('minh'), server.signUp('lan')];
    const group = create(server, ha);
    join(server, minh, group.code);
    join(server, lan, group.code);
    const [day, minhs] = [{ owner: `n_${group.id}`, period: '2026-11-22' }, { owner: `n_${group.id}:${quotaOf(minh)}`, period: '2026-11-22' }] as const;
    const add = (key: typeof day | typeof minhs, amount: number) => server.store.write((tx) => tx.ledger.add(key, amount));
    add(minhs, group.perDay);
    await ask(server, minh);
    await ask(server, lan);
    assert.deepEqual(server.asked, ['pool', 'held Lm4q']);
    add(minhs, -group.perDay);
    add(day, group.size * group.perDay);
    await ask(server, minh);
    assert.equal(statusOf(server, lan).joined?.spentToday, true);
    server.now = (server.now + DAY_MS) as Timestamp;
    await ask(server, minh);
    assert.deepEqual(server.asked.slice(2), ['pool', 'held Lm4q']);
    add(day, -group.size * group.perDay);
  });

  test('the lead\'s monthly cap holds for the group too', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    join(server, minh, create(server, ha).code);
    deposit(server, ha, 'Lm4q', HELD_KEY.holdMicroUsd);
    await ask(server, minh);
    await ask(server, minh);
    await ask(server, ha);
    assert.deepEqual(server.asked, ['held Lm4q', 'pool', 'pool']);
    assert.equal(statusOf(server, minh).joined?.state, 'resting');
  });

  test('is not asked once the member turned it off, left or was removed, or while the group, the key or every key is paused', async () => {
    const server = heldServer({ quota: { ...QUOTA, personalPerDay: 1000 } });
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    const group = create(server, ha);
    join(server, minh, group.code);
    const write = (work: Parameters<Server['store']['write']>[0]) => { server.store.write(work as (tx: Parameters<typeof work>[0]) => void); };
    const off: Array<[string, () => void, () => void]> = [
      ['turned off', () => write((tx) => turnGroup(tx, userOf(minh), false)), () => write((tx) => turnGroup(tx, userOf(minh), true))],
      ['paused group', () => write((tx) => changeGroup(tx, userOf(ha), { paused: true })), () => write((tx) => changeGroup(tx, userOf(ha), { paused: false }))],
      ['paused by the operator', () => write((tx) => { stopGroup(tx, group.id); }), () => write((tx) => { resumeGroup(tx, group.id); })],
      ['paused key', () => write((tx) => changeHeldKey(tx, userOf(ha), { paused: true })), () => write((tx) => changeHeldKey(tx, userOf(ha), { paused: false }))],
      ['deleted key', () => write((tx) => tx.held.delete(userOf(ha))), () => deposit(server, ha)],
      ['left', () => write((tx) => leaveGroup(tx, userOf(minh))), () => join(server, minh, group.code)],
      ['removed', () => write((tx) => removeMember(tx, userOf(ha), statusOf(server, ha).led!.members[0]!.id, server.now)), () => join(server, minh, groupOf(server, ha).code)],
    ];
    for (const [name, stop, start] of off) {
      server.asked.length = 0;
      stop();
      await ask(server, minh);
      start();
      await ask(server, minh);
      assert.deepEqual(server.asked, ['pool', 'held Lm4q'], name);
    }
  });

  test('a member removed while their lookup runs still gets the answer, once', async () => {
    const server = heldServer();
    const [ha, minh] = [server.signUp('ha'), server.signUp('minh')];
    join(server, minh, create(server, ha).code);
    server.during = () => server.store.write((tx) => deleteGroup(tx, userOf(ha)));
    assert.equal((await ask(server, minh)).outcome.kind, 'answered');
    assert.deepEqual(server.asked, ['held Lm4q']);
  });
});

describe('Test 46: who may do what in a group', () => {
  test('a group needs a key, a name and one of the offered limits', () => {
    const server = heldServer();
    const ha = server.signUp('ha');
    const make = (draft: Partial<GroupDraft> = {}) => server.store.write((tx) => createGroup(tx, userOf(ha), { ...DRAFT, ...draft }, server.now));
    assert.throws(() => make(), { code: 'no_held_key' });
    deposit(server, ha);
    for (const draft of [{ name: ' \u200b ' }, { name: 'a'.repeat(GROUP.nameLength + 1) }, { lead: '' }, { size: 1000 }, { perDay: 5000 }]) assert.throws(() => make(draft), { code: 'invalid_request' });
    make({ name: '  Lớp\n11A2 \u202e' });
    assert.equal(groupOf(server, ha).name, 'Lớp 11A2');
    assert.throws(() => make(), { code: 'leads_group' });
  });

  test('one group per person: joined or led, and a switch is asked for', () => {
    const server = heldServer();
    const [ha, tu, minh] = [server.signUp('ha'), server.signUp('tu'), server.signUp('minh')];
    const [first, second] = [create(server, ha), create(server, tu, { name: 'Lớp 10A1' })];
    assert.throws(() => join(server, ha, second.code), { code: 'leads_group' });
    join(server, minh, first.code);
    const { joinedAt } = statusOf(server, minh).joined!;
    server.now = (server.now + 1000) as Timestamp;
    join(server, minh, first.code);
    assert.equal(statusOf(server, minh).joined?.joinedAt, joinedAt, 'joining twice changes nothing');
    deposit(server, minh);
    assert.throws(() => server.store.write((tx) => createGroup(tx, userOf(minh), DRAFT, server.now)), { code: 'in_other_group' });
    assert.throws(() => join(server, minh, second.code), { code: 'in_other_group' });
    join(server, minh, second.code, { leave: true });
    assert.deepEqual([statusOf(server, minh).joined?.name, statusOf(server, ha).led?.members.length], ['Lớp 10A1', 0]);
  });

  test('an invite ends after its days, when it is renewed, when the operator pauses the group, and at the last seat', () => {
    const server = heldServer();
    const ha = server.signUp('ha');
    const { code, id } = create(server, ha);
    const at = (now: number) => () => groupInvite(server.store.read, code, now as Timestamp);
    assert.deepEqual(at(server.now)(), { id, name: 'Lớp 11A2', lead: 'Chị Hà', size: 10, perDay: 50, full: false });
    assert.throws(at(server.now + GROUP.inviteMs), { code: 'invite_expired' });
    server.store.write((tx) => { stopGroup(tx, id); });
    assert.throws(at(server.now), { code: 'invite_expired' });
    server.store.write((tx) => changeGroup(tx, userOf(ha), { paused: false }));
    assert.equal(groupOf(server, ha).pausedBy, 'operator', 'the lead cannot undo what the operator did');
    server.store.write((tx) => { resumeGroup(tx, id); });
    for (let seat = 0; seat < 10; seat++) join(server, server.signUp(`m${seat}`), code);
    assert.equal(at(server.now)().full, true);
    assert.throws(() => join(server, server.signUp('late'), code), { code: 'group_full' });
    server.store.write((tx) => renewInvite(tx, userOf(ha), server.now));
    assert.throws(at(server.now), { code: 'invite_expired' });
    assert.equal(statusOf(server, ha).led?.members.length, 10, 'a new link keeps everyone in');
  });

  test('a lead whose group the operator stopped starts no other: not after deleting it, nor after deleting the account and coming back', () => {
    const server = heldServer();
    const [ha, tu] = [server.signUp('ha'), server.signUp('tu')];
    const { id } = create(server, ha);
    const own = create(server, tu, { name: 'Lớp 10A1' });
    server.store.write((tx) => { assert.equal(stopGroup(tx, id), true); });
    server.store.write((tx) => deleteGroup(tx, userOf(ha)));
    assert.throws(() => create(server, ha), { code: 'group_blocked' });

    server.store.write((tx) => tx.accounts.deleteUser(userOf(ha)));
    const back = server.signUp('ha');
    assert.notEqual(userOf(back), userOf(ha));
    assert.throws(() => create(server, back), { code: 'group_blocked' });
    assert.equal(groupOf(server, tu).pausedBy, null, 'another lead is not touched');
    join(server, back, own.code);
    server.store.write((tx) => leaveGroup(tx, userOf(back)));

    assert.deepEqual(server.store.read.blockedGone(null, 500), [id]);
    server.store.write((tx) => { assert.deepEqual([resumeGroup(tx, own.id), resumeGroup(tx, id), resumeGroup(tx, id)], [false, true, false]); });
    assert.deepEqual(server.store.read.blockedGone(null, 500), []);
    assert.equal(create(server, back).pausedBy, null);
  });

  test('a removed member is told so, cannot come back with the old link, and may put the note away', () => {
    const server = heldServer();
    const [ha, minh, tu] = [server.signUp('ha'), server.signUp('minh'), server.signUp('tu')];
    const { code } = create(server, ha);
    join(server, minh, code);
    const [{ id }] = statusOf(server, ha).led!.members;
    create(server, tu, { name: 'Lớp 10A1' });
    assert.throws(() => server.store.write((tx) => removeMember(tx, userOf(tu), id, server.now)), { code: 'not_found' }, 'another lead cannot remove them');
    server.store.write((tx) => removeMember(tx, userOf(ha), id, server.now));
    assert.deepEqual(statusOf(server, minh), { led: null, joined: null, removed: { name: 'Lớp 11A2', lead: 'Chị Hà' } });
    assert.throws(() => join(server, minh, code), { code: 'invite_expired' });
    assert.throws(() => server.store.write((tx) => turnGroup(tx, userOf(minh), true)), { code: 'not_found' });
    server.store.write((tx) => leaveGroup(tx, userOf(minh)));
    assert.equal(statusOf(server, minh).removed, null);
  });

  test('a group goes with its lead\'s account, and a member\'s row with theirs', () => {
    const server = heldServer();
    const [ha, minh, lan] = [server.signUp('ha'), server.signUp('minh'), server.signUp('lan')];
    const { code, id } = create(server, ha);
    join(server, minh, code);
    join(server, lan, code);
    server.store.write((tx) => tx.accounts.deleteUser(userOf(minh)));
    assert.equal(server.store.read.memberCount(id), 1);
    server.store.write((tx) => tx.accounts.deleteUser(userOf(ha)));
    assert.deepEqual(statusOf(server, lan), { led: null, joined: null, removed: null });
    assert.equal(server.store.read.group(id), null);
  });
});

test('a name keeps its letters and loses what a reader cannot see', () => {
  assert.equal(cleanName('  Nhóm\tẾch  🐸 '), 'Nhóm Ếch 🐸');
  assert.equal(cleanName('a\u202eb\u0000c\u200d'), 'abc');
  assert.equal(cleanName('e\u0323\u0302'), 'ệ');
  assert.equal(cleanName('a' + '\u0336'.repeat(30)), 'a\u0336\u0336');
  assert.equal(cleanName('\u2066 \u2069'), null);
});
test('a masked email keeps its first letters and its domain', () => {
  assert.deepEqual(['minhanh@gmail.com', 'abc@x.vn', 'a@x.vn', 'odd'].map(maskEmail), ['mi***@gmail.com', 'a***@x.vn', 'a***@x.vn', '***']);
});
